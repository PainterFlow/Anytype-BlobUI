use crate::blob_bookmarks as sync;
use serde_json::{json, Value};
use std::path::Path;

struct ApiAccess {
    key: String,
    ip: String,
    port: u16,
    permission: String,
    key_status: String,
    grant: Value,
}

fn api_access(install: &Path) -> Result<ApiAccess, String> {
    let data = crate::load_settings_data(install)?;
    if data.pointer("/apiConnection/enabled").and_then(Value::as_bool) == Some(false) {
        return Err("Bookmark syncing requires the Anytype API connection to be enabled in Advanced settings.".into());
    }
    if !crate::api_credential_path(install)?.is_file() {
        return Err("Bookmark syncing requires an Anytype API key. Create one in Anytype Settings → Local API, then save it in BlobUI Advanced Settings → API Key.".into());
    }
    let key = crate::read_saved_api_key_at(install)?;
    let ip = crate::normalize_api_ip(data.pointer("/apiConnection/ip").and_then(Value::as_str))?;
    let port = data.pointer("/apiConnection/port").and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0).unwrap_or(31009);
    api_access_for_key(key, ip, port)
}

fn api_access_for_key(key: String, ip: String, port: u16) -> Result<ApiAccess, String> {
    let whoami = crate::api::request(&key, &ip, port, "GET", "/v2/auth/whoami?ids=full&spaces=true", None)?;
    let permission = if whoami.get("key_status").and_then(Value::as_str) == Some("legacy") {
        "readwrite".to_string()
    } else {
        whoami.pointer("/grant/permission").and_then(Value::as_str).unwrap_or("read").to_string()
    };
    Ok(ApiAccess {
        key,
        ip,
        port,
        permission,
        key_status: whoami.get("key_status").and_then(Value::as_str).unwrap_or("").to_string(),
        grant: whoami.get("grant").cloned().unwrap_or_else(|| json!({})),
    })
}

fn write_permitted(api: &ApiAccess, space_id: &str) -> bool {
    if api.key_status == "legacy" { return true; }
    if api.grant.get("restricted") == Some(&Value::Bool(true)) {
        return api.grant.get("spaces").and_then(Value::as_array).into_iter().flatten()
            .find(|space| space.get("id").and_then(Value::as_str) == Some(space_id))
            .and_then(|space| space.get("permission")).and_then(Value::as_str) == Some("readwrite");
    }
    api.permission == "readwrite"
}

fn full_string(row: &Value, key: &str) -> Option<String> {
    row.get(key).and_then(Value::as_str).map(str::to_string).filter(|value| !value.is_empty())
}

fn bookmark_type_key(types: &[Value]) -> Option<String> {
    types.iter().find(|row| {
        row.get("key").and_then(Value::as_str).is_some_and(|key| key.eq_ignore_ascii_case("bookmark"))
            || row.get("name").and_then(Value::as_str).is_some_and(|name| name.eq_ignore_ascii_case("bookmark"))
    })
    .and_then(|row| row.get("key").and_then(Value::as_str).map(str::to_string))
    .or_else(|| types.iter().any(|row| row.get("name").and_then(Value::as_str).is_some_and(|name| name.eq_ignore_ascii_case("bookmark"))).then(|| "bookmark".to_string()))
}

fn spaces(api: &ApiAccess) -> Result<Vec<Value>, String> {
    let spaces = crate::api::paged(&api.key, &api.ip, api.port, "GET", "/v2/spaces?ids=full", None)?;
    let mut output = Vec::new();
    for space in spaces {
        let Some(id) = full_string(&space, "id") else { continue; };
        let name = full_string(&space, "name").unwrap_or_else(|| "Untitled space".into());
        let escaped_space = crate::api::encode_segment(&id);
        let Ok(types) = crate::api::paged(&api.key, &api.ip, api.port, "GET", &format!("/v2/spaces/{escaped_space}/types"), None) else { continue; };
        let Some(type_key) = bookmark_type_key(&types) else { continue; };
        let search = crate::api::request(&api.key, &api.ip, api.port, "POST", &format!("/v2/spaces/{escaped_space}/search?ids=full&limit=1"), Some(&json!({"type":type_key,"fields":["source","name"]}))).ok();
        let has_bookmarks = search.and_then(|result| result.get("data").and_then(Value::as_array).map(|rows| !rows.is_empty())).unwrap_or(false);
        output.push(json!({"id":id,"name":name,"hasBookmarks":has_bookmarks,"typeKey":type_key}));
    }
    Ok(output)
}

fn choose_space(settings_root: &Path, settings: &Value, spaces: &[Value]) -> Result<String, String> {
    let configured = settings.pointer("/bookmarks/spaceId").and_then(Value::as_str).unwrap_or("").trim();
    if !configured.is_empty() {
        if spaces.iter().any(|space| space.get("id").and_then(Value::as_str) == Some(configured)) { return Ok(configured.into()); }
        return Err("The selected bookmark sync space does not have the Anytype bookmark type or is not available to the API key.".into());
    }
    let chosen = spaces.iter().find(|space| space.get("hasBookmarks") == Some(&Value::Bool(true))).or_else(|| spaces.first())
        .and_then(|space| space.get("id")).and_then(Value::as_str)
        .ok_or("No Anytype space with the default bookmark object type is available to the API key.")?;
    let mut updated = settings.clone();
    updated["bookmarks"]["spaceId"] = json!(chosen);
    updated["revision"] = json!(format!("bookmark-space-{}", std::process::id()));
    let _ = crate::blob_pages::write_settings_public(settings_root, &updated);
    Ok(chosen.into())
}

fn object_url(row: &Value) -> Option<String> {
    let raw = crate::api::object_property(row, "source", "Source")?;
    crate::api::property_value(raw).ok().flatten()
        .and_then(|value| value.as_str().map(str::to_string))
        .and_then(|value| sync::normalize_url(&value))
}

fn is_archived(value: &Value) -> bool {
    ["/archived", "/is_archived", "/isArchived", "/object/archived", "/document/archived",
        "/properties/archived", "/properties/is_archived", "/properties/isArchived"]
        .iter().any(|path| value.pointer(path).and_then(Value::as_bool) == Some(true))
}

fn missing_anytype_bookmark(api: &ApiAccess, space: &str, id: &str) -> bool {
    let id = crate::api::encode_segment(id);
    let path = format!("/v2/spaces/{space}/objects/{id}?ids=full");
    match crate::api::request(&api.key, &api.ip, api.port, "GET", &path, None) {
        Ok(value) => is_archived(&value),
        Err(error) => {
            let detail = error.strip_prefix(&format!("GET {path}: ")).unwrap_or("");
            detail.starts_with("This port did not provide the requested Anytype API v2 resource (HTTP 404).")
                || detail.starts_with("Anytype returned HTTP 410 ")
        }
    }
}

fn bookmark_search_body(type_key: &str) -> Value {
    json!({"type":type_key,"fields":["source","name"]})
}

fn anytype_bookmarks(api: &ApiAccess, space_id: &str, type_key: &str) -> Result<Vec<sync::BookmarkRecord>, String> {
    let escaped_space = crate::api::encode_segment(space_id);
    let rows = crate::api::paged(&api.key, &api.ip, api.port, "POST", &format!("/v2/spaces/{escaped_space}/search?ids=full"), Some(&bookmark_search_body(type_key)))?;
    let mut records = Vec::new();
    for row in rows {
        if is_archived(&row) { continue; }
        let (Some(id), Some(url)) = (full_string(&row, "id"), object_url(&row)) else { continue; };
        let Some(normalized_url) = sync::match_url(&url) else { continue; };
        let title = full_string(&row, "name").filter(|name| !name.trim().is_empty()).unwrap_or_else(|| url.clone());
        records.push(sync::BookmarkRecord { id, title, url, normalized_url });
    }
    Ok(records)
}

fn mutation_json(mutation: &sync::BrowserMutation) -> Value {
    json!({"key":mutation.key,"operation":mutation.operation,"browserId":mutation.browser_id,"title":mutation.title,"url":mutation.url})
}

fn warnings(state: &sync::SyncState) -> Vec<Value> {
    state.warnings.iter().map(|warning| json!({"error":warning.get("message").cloned().unwrap_or(Value::Null),"level":"warning","at":warning.get("at").cloned().unwrap_or(Value::Null)})).collect()
}

fn failed(settings_root: &Path, profile: &str, space: &str, mut state: sync::SyncState, warning: String, settings: &Value) -> Result<Value, String> {
    sync::record_warning(&mut state, warning);
    let _ = sync::save_state(settings_root, profile, space, &state);
    Ok(json!({"ok":true,"enabled":settings["enabled"] == true,"bookmarkSync":settings.get("bookmarks").cloned().unwrap_or_else(|| json!({})),"browserChanges":[],"warnings":warnings(&state)}))
}

pub fn sync_bookmarks_at(settings_root: &Path, install: &Path, request: &Value) -> Result<Value, String> {
    sync_bookmarks_with_access(settings_root, request, || api_access(install))
}

fn sync_bookmarks_with_access(
    settings_root: &Path, request: &Value, read_access: impl FnOnce() -> Result<ApiAccess, String>,
) -> Result<Value, String> {
    let _lock = sync::lock_sync(settings_root)?;
    let settings = crate::blob_pages::read_settings(settings_root)?;
    let bookmarks = settings.get("bookmarks").cloned().unwrap_or_else(|| json!({}));
    if settings["enabled"] != true || bookmarks.get("enabled") != Some(&Value::Bool(true)) {
        return Ok(json!({"ok":true,"enabled":settings["enabled"] == true,"bookmarkSync":bookmarks,"browserChanges":[],"warnings":[]}));
    }
    let direction = bookmarks.get("direction").and_then(Value::as_str).unwrap_or(sync::DIRECTION_ANYTYPE_TO_BROWSER);
    let profile = sync::profile_id(request).ok_or("Reload Blob-Pages to enable profile-safe bookmark syncing.")?;
    let batch = sync::batch_id(request).ok_or("Bookmark sync batch ID is missing.")?;
    let configured_space = bookmarks.get("spaceId").and_then(Value::as_str).unwrap_or("");
    let mut state = sync::load_state(settings_root, profile, configured_space);
    sync::clear_pending(&mut state);
    state.warnings.clear();
    if request.get("browserPermission").and_then(Value::as_bool) != Some(true) {
        return failed(settings_root, profile, configured_space, state, "Bookmark syncing requires browser bookmark permission. Reload or reinstall the Blob-Pages extension and approve bookmark access if the browser asks.".into(), &settings);
    }
    let browser = match sync::browser_records(request.get("browserBookmarks").unwrap_or(&Value::Null)) {
        Ok(browser) => browser,
        Err(error) => return failed(settings_root, profile, configured_space, state, format!("Bookmark syncing received an invalid browser bookmark snapshot. {error}"), &settings),
    };
    let api = match read_access() {
        Ok(api) => api,
        Err(error) => return failed(settings_root, profile, configured_space, state, error, &settings),
    };
    let spaces = match spaces(&api) {
        Ok(spaces) => spaces,
        Err(error) => return failed(settings_root, profile, configured_space, state, format!("Bookmark syncing could not inspect Anytype spaces. {error}"), &settings),
    };
    let space_id = match choose_space(settings_root, &settings, &spaces) {
        Ok(space) => space,
        Err(error) => return failed(settings_root, profile, configured_space, state, error, &settings),
    };
    if space_id != configured_space {
        state = sync::load_state(settings_root, profile, &space_id);
        sync::clear_pending(&mut state);
        state.warnings.clear();
    }
    if sync::writes_anytype(direction) && !write_permitted(&api, &space_id) {
        return failed(settings_root, profile, &space_id, state, "Bookmark syncing to Anytype requires an Anytype API key with write permission for the selected space. Create a replacement key in Anytype Settings → Local API, allow the bookmark space and choose Read-write, then save it in BlobUI Advanced Settings → API Key.".into(), &settings);
    }
    let type_key = spaces.iter()
        .find(|space| space.get("id").and_then(Value::as_str) == Some(space_id.as_str()))
        .and_then(|space| space.get("typeKey")).and_then(Value::as_str).unwrap_or("bookmark").to_string();
    let anytype = match anytype_bookmarks(&api, &space_id, &type_key) {
        Ok(records) => records,
        Err(error) => return failed(settings_root, profile, &space_id, state, format!("Bookmark syncing could not read Anytype bookmarks. {error}"), &settings),
    };
    let escaped_space = crate::api::encode_segment(&space_id);
    let mut confirmed = sync::ConfirmedDeletions::default();
    // Older extensions lack a trustworthy full-tree presence list and cannot request deletion.
    if let Some(raw) = request.get("browserPresentIds").and_then(Value::as_array).filter(|ids| ids.len() <= 20_000) {
        let present: std::collections::HashSet<_> = raw.iter().filter_map(Value::as_str).collect();
        if raw.iter().all(|id| id.as_str().is_some_and(|id| !id.is_empty() && id.len() <= 512))
            && browser.iter().all(|record| present.contains(record.id.as_str())) {
            let anytype_ids: std::collections::HashSet<_> = anytype.iter().map(|record| record.id.as_str()).collect();
            for entry in &state.entries {
                if let (Some(browser_id), Some(anytype_id)) = (&entry.browser_id, &entry.anytype_id) {
                    let browser_missing = !present.contains(browser_id.as_str());
                    let anytype_missing = !anytype_ids.contains(anytype_id.as_str());
                    if browser_missing { confirmed.browser.insert(browser_id.clone()); }
                    if anytype_missing && missing_anytype_bookmark(&api, &escaped_space, anytype_id) {
                        confirmed.anytype.insert(anytype_id.clone());
                    }
                }
            }
        }
    }
    let mut plan = sync::plan_sync_with_deletions(state, &browser, &anytype, direction, &confirmed);
    let mut unlinked = sync::UnlinkedBookmarks {
        browser: browser.iter().map(|record| record.id.clone()).collect(),
        anytype: anytype.iter().map(|record| record.id.clone()).collect(),
    };
    for (_, object_id) in &plan.anytype_deletes {
        let escaped_object = crate::api::encode_segment(object_id);
        match crate::api::request(&api.key, &api.ip, api.port, "DELETE", &format!("/v2/spaces/{escaped_space}/objects/{escaped_object}"), None) {
            Ok(_) => {
                unlinked.anytype.remove(object_id);
                plan.state.entries.retain(|entry| entry.anytype_id.as_ref() != Some(object_id));
            },
            Err(error) => sync::record_warning(&mut plan.state, format!(
                "Bookmark syncing could not trash a paired Anytype bookmark. Anytype permits deletion only for objects created by this API key. {error}")),
        }
    }
    for create in &plan.anytype_creates {
        let body = json!({"type":type_key,"name":create.title,"properties":{"source":create.url}});
        match crate::api::request(&api.key, &api.ip, api.port, "POST", &format!("/v2/spaces/{escaped_space}/objects"), Some(&body)) {
            Ok(result) => sync::update_anytype_success(&mut plan.state, &create.key, result.get("id").and_then(Value::as_str).map(str::to_string), &create.title, &create.url),
            Err(error) => sync::record_warning(&mut plan.state, format!("Bookmark syncing could not create an Anytype bookmark. {error}")),
        }
    }
    for update in &plan.anytype_updates {
        let Some(object_id) = update.object_id.as_deref() else { continue; };
        let body = json!({"ops":[{"op":"set_properties","set":{"name":update.title,"source":update.url}}]});
        let escaped_object = crate::api::encode_segment(object_id);
        match crate::api::request(&api.key, &api.ip, api.port, "PATCH", &format!("/v2/spaces/{escaped_space}/objects/{escaped_object}"), Some(&body)) {
            Ok(_) => sync::update_anytype_success(&mut plan.state, &update.key, Some(object_id.into()), &update.title, &update.url),
            Err(error) => sync::record_warning(&mut plan.state, format!("Bookmark syncing could not update an Anytype bookmark. {error}")),
        }
    }
    plan.state.pending_batch = (!plan.browser_mutations.is_empty()).then(|| batch.to_string());
    if plan.state.warnings.is_empty() {
        unlinked.remove_linked(&plan.state.entries);
        if plan.state.pending_batch.is_some() {
            plan.state.pending_unlinked = Some(unlinked);
        } else {
            sync::record_unlinked(&mut plan.state, unlinked, batch);
        }
    }
    let linked_browser_ids: Vec<_> = if plan.browser_mutations.iter().any(|mutation| mutation.operation == "create") {
        plan.state.entries.iter().filter_map(|entry| entry.browser_id.as_deref()).collect()
    } else {
        Vec::new()
    };
    sync::save_state(settings_root, profile, &space_id, &plan.state)?;
    Ok(json!({"ok":true,"enabled":true,"bookmarkSync":bookmarks,"spaceId":space_id,"apiPermission":api.permission,
        "browserChanges":plan.browser_mutations.iter().map(mutation_json).collect::<Vec<_>>(),
        "linkedBrowserIds":linked_browser_ids,"warnings":warnings(&plan.state)}))
}

pub fn complete_bookmarks_at(settings_root: &Path, request: &Value) -> Result<Value, String> {
    let _lock = sync::lock_sync(settings_root)?;
    let profile = sync::profile_id(request).ok_or("Bookmark profile ID is missing.")?;
    let batch = sync::batch_id(request).ok_or("Bookmark sync batch ID is missing.")?;
    let space = request.get("spaceId").and_then(Value::as_str)
        .filter(|value| !value.is_empty() && value.len() <= 512).ok_or("Bookmark space ID is missing.")?;
    let mut state = sync::load_state(settings_root, profile, space);
    if state.pending_batch.as_deref() != Some(batch) {
        return Ok(json!({"ok":true,"ignored":true}));
    }
    let results = request.get("results").unwrap_or(&Value::Null);
    let completed = results.as_array().is_some_and(|results| state.pending_browser.iter().all(|mutation| {
        results.iter().any(|result| result["key"].as_str() == Some(mutation.key.as_str()) && result["ok"] == true)
    }));
    sync::complete_browser_mutations(&mut state, results);
    if let Some(mut unlinked) = state.pending_unlinked.take() {
        if completed && state.warnings.is_empty() {
            unlinked.remove_linked(&state.entries);
            sync::record_unlinked(&mut state, unlinked, batch);
        }
    }
    state.pending_batch = None;
    sync::save_state(settings_root, profile, space, &state)?;
    Ok(json!({"ok":true,"warnings":warnings(&state)}))
}

pub fn discover_spaces_at(settings_root: &Path, install: &Path) -> Result<Value, String> {
    let settings = crate::blob_pages::read_settings(settings_root)?;
    let api = match api_access(install) {
        Ok(api) => api,
        Err(error) => return Ok(json!({"spaces":[],"permission":null,"writeAccess":false,"errors":[{"error":error,"level":"warning"}],"settings":settings.get("bookmarks").cloned().unwrap_or_else(|| json!({}))})),
    };
    let spaces = match spaces(&api) {
        Ok(spaces) => spaces,
        Err(error) => return Ok(json!({"spaces":[],"permission":api.permission,"writeAccess":api.permission == "readwrite","errors":[{"error":error,"level":"warning"}],"settings":settings.get("bookmarks").cloned().unwrap_or_else(|| json!({}))})),
    };
    let mut settings = settings;
    if settings.pointer("/bookmarks/spaceId").and_then(Value::as_str).unwrap_or("").is_empty() {
        if let Some(chosen) = spaces.iter().find(|space| space.get("hasBookmarks") == Some(&Value::Bool(true))).or_else(|| spaces.first()).and_then(|space| space.get("id")).and_then(Value::as_str) {
            settings["bookmarks"]["spaceId"] = json!(chosen);
            let _ = crate::blob_pages::write_settings_public(settings_root, &settings);
        }
    }
    Ok(json!({"spaces":spaces,"permission":api.permission,"writeAccess":api.permission == "readwrite","errors":[],"settings":settings.get("bookmarks").cloned().unwrap_or_else(|| json!({}))}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completion_cannot_cross_profiles_spaces_or_batches() {
        let root = std::env::current_dir().unwrap().join("../.test-run")
            .join(format!("bookmark-isolation-{}", std::process::id()));
        let a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        let batch = "cccccccccccccccccccccccccccccccc";
        let state = sync::SyncState { pending_batch: Some(batch.to_string()), ..Default::default() };
        sync::save_state(&root, a, "one", &state).unwrap();
        sync::save_state(&root, b, "one", &state).unwrap();
        for (profile, space, id) in [(b, "two", batch), (a, "one", b), (a, "two", batch)] {
            let result = complete_bookmarks_at(&root, &json!({
                "bookmarkProfileId":profile, "bookmarkSyncId":id, "spaceId":space, "results":[]
            })).unwrap();
            assert_eq!(result["ignored"], true);
        }
        complete_bookmarks_at(&root, &json!({
            "bookmarkProfileId":b, "bookmarkSyncId":batch, "spaceId":"one", "results":[]
        })).unwrap();
        assert_eq!(sync::load_state(&root, a, "one").pending_batch.as_deref(), Some(batch));
        assert_eq!(sync::load_state(&root, b, "one").pending_batch, None);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn bookmark_type_resolves_the_system_bookmark_type_by_key_or_display_name() {
        assert_eq!(bookmark_type_key(&[json!({"key":"bookmark","name":"Bookmark"})]).as_deref(), Some("bookmark"));
        assert_eq!(bookmark_type_key(&[json!({"key":"Bookmark","name":"Bookmark"})]).as_deref(), Some("Bookmark"));
        assert_eq!(bookmark_type_key(&[json!({"name":"Bookmark"})]).as_deref(), Some("bookmark"));
        assert_eq!(bookmark_type_key(&[json!({"key":"page","name":"Page"})]), None);
    }

    #[test]
    fn bookmark_search_requests_only_valid_source_and_name_fields() {
        let body = bookmark_search_body("Bookmark");
        assert_eq!(body["type"], "Bookmark");
        assert_eq!(body["fields"], json!(["source","name"]));
        assert!(!body["fields"].as_array().unwrap().iter().any(|field| field == "url"));
    }

    #[test]
    fn bookmark_source_reads_primitive_and_link_typed_property_values() {
        let primitive = json!({"properties":{"source":"https://example.com/"}});
        assert_eq!(object_url(&primitive).as_deref(), Some("https://example.com/"));
        let typed = json!({"properties":{"source":{"format":"url","url":"https://typed.example/"}}});
        assert_eq!(object_url(&typed).as_deref(), Some("https://typed.example/"));
        let display_name = json!({"properties":{"Source":"https://display.example/"}});
        assert_eq!(object_url(&display_name).as_deref(), Some("https://display.example/"));
    }

    fn read_request(stream: &mut std::net::TcpStream) -> Vec<u8> {
        use std::io::Read;
        let mut request = Vec::new();
        let mut chunk = [0u8; 4096];
        let (header_end, content_length) = loop {
            let count = stream.read(&mut chunk).unwrap();
            assert_ne!(count, 0, "client closed before sending request headers");
            request.extend_from_slice(&chunk[..count]);
            if let Some(end) = request.windows(4).position(|window| window == b"\r\n\r\n") {
                let header = String::from_utf8_lossy(&request[..end]);
                let content_length = header.lines()
                    .filter_map(|line| line.split_once(':'))
                    .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                    .and_then(|(_, value)| value.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                break (end + 4, content_length);
            }
        };
        while request.len() < header_end + content_length {
            let count = stream.read(&mut chunk).unwrap();
            assert_ne!(count, 0, "client closed before sending request body");
            request.extend_from_slice(&chunk[..count]);
        }
        request
    }

    #[test]
    fn sync_reads_source_and_patches_bookmark_edits_with_valid_v2_bodies() {
        use std::io::Write;
        use std::net::TcpListener;
        use std::sync::{Arc, Mutex};
        use std::sync::atomic::{AtomicBool, Ordering};

        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let requests = Arc::new(Mutex::new(Vec::<String>::new()));
        let server_requests = Arc::clone(&requests);
        let scenario = Arc::new(std::sync::atomic::AtomicU8::new(0));
        let server_scenario = Arc::clone(&scenario);
        let stop = Arc::new(AtomicBool::new(false));
        let server_stop = Arc::clone(&stop);
        let server = std::thread::spawn(move || {
            loop {
                let (mut stream, _) = match listener.accept() {
                    Ok(connection) => connection,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if server_stop.load(Ordering::Relaxed) { break; }
                        std::thread::sleep(std::time::Duration::from_millis(5));
                        continue;
                    }
                    Err(error) => panic!("bookmark test server accept failed: {error}"),
                };
                let request = read_request(&mut stream);
                let text = String::from_utf8_lossy(&request).to_string();
                server_requests.lock().unwrap().push(text.clone());
                let path = text.split_whitespace().nth(1).unwrap_or("");
                let scenario = server_scenario.load(Ordering::Relaxed);
                let mut status = "200 OK";
                let response = if path.starts_with("/v2/auth/whoami") {
                    json!({"key_status":"scoped","grant":{"permission":"readwrite","restricted":false,"spaces":[]}})
                } else if path.starts_with("/v2/spaces?") {
                    json!({"data":[{"id":"space","name":"Space"}],"has_more":false})
                } else if path.starts_with("/v2/spaces/space/types") {
                    json!({"data":[{"key":"bookmark","name":"Bookmark"}],"has_more":false})
                } else if path.starts_with("/v2/spaces/space/search") && path.ends_with("limit=1") {
                    json!({"data":[],"has_more":false})
                } else if path.starts_with("/v2/spaces/space/search") {
                    json!({"data":[{"id":"a1","name":"Old","type":"Bookmark","archived":scenario >= 3,
                        "properties":{"source":"https://old.example/"}}],"has_more":false})
                } else if text.starts_with("GET /v2/spaces/space/objects/a1?") && scenario == 3 {
                    status = "403 Forbidden";
                    json!({"code":"scope_denied"})
                } else if text.starts_with("GET /v2/spaces/space/objects/a1?") && scenario == 4 {
                    json!({"archived":true})
                } else if text.starts_with("DELETE /v2/spaces/space/objects/a1 ") && scenario == 1 {
                    status = "403 Forbidden";
                    json!({"code":"not_owned"})
                } else if path.starts_with("/v2/spaces/space/objects/a1") {
                    json!({"etag":"next"})
                } else {
                    panic!("unexpected bookmark sync API request: {path}");
                };
                let body = serde_json::to_vec(&response).unwrap();
                write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
                stream.write_all(&body).unwrap();
            }
        });

        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
            .join(".test-run").join(format!("bookmark-host-{port}-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        // Keep OS credential storage out of this HTTP fixture. The fake key is
        // still authenticated by the mock v2 server through the production path.
        let run_sync = |request: &Value| {
            sync_bookmarks_with_access(&root, request, || api_access_for_key("test-key".into(), "127.0.0.1".into(), port))
        };
        let settings_directory = root.join("Settings/blob-pages");
        std::fs::create_dir_all(&settings_directory).unwrap();
        std::fs::write(settings_directory.join("settings.json"), serde_json::to_vec(&json!({
            "formatVersion":4,
            "enabled":true,
            "bookmarks":{"enabled":true,"direction":"both","spaceId":"space"}
        })).unwrap()).unwrap();
        let mut state = sync::SyncState::default();
        state.entries.push(sync::SyncEntry {
            key: "pair".into(),
            browser_id: Some("b1".into()),
            anytype_id: Some("a1".into()),
            browser: Some(sync::BookmarkCopy { title: "Old".into(), url: "https://old.example/".into() }),
            anytype: Some(sync::BookmarkCopy { title: "Old".into(), url: "https://old.example/".into() }),
        });
        sync::save_state(&root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "space", &state).unwrap();

        let response = run_sync(&json!({
            "browserPermission":true,
            "bookmarkProfileId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "bookmarkSyncId":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "browserBookmarks":[{"id":"b1","title":"Edited in browser","url":"https://new.example/"}]
        })).unwrap();

        assert_eq!(response["warnings"], json!([]));
        assert_eq!(response["browserChanges"], json!([]));

        let captured = requests.lock().unwrap().clone();
        let search = captured.iter().find(|request| request.contains("/search?ids=full&limit=100")).expect("main bookmark search");
        let search_body: Value = serde_json::from_str(search.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(search_body["type"], "bookmark");
        assert_eq!(search_body["fields"], json!(["source","name"]));
        let patch = captured.iter().find(|request| request.starts_with("PATCH /v2/spaces/space/objects/a1"))
            .unwrap_or_else(|| panic!("bookmark edit PATCH missing; captured {} requests: {}", captured.len(), captured.iter().map(|request| request.lines().next().unwrap_or("")).collect::<Vec<_>>().join(" | ")));
        let patch_body: Value = serde_json::from_str(patch.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(patch_body, json!({"ops":[{"op":"set_properties","set":{"name":"Edited in browser","source":"https://new.example/"}}]}));
        let saved = sync::load_state(&root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "space");
        assert_eq!(saved.entries[0].anytype.as_ref().unwrap().title, "Edited in browser");
        assert_eq!(saved.entries[0].anytype.as_ref().unwrap().url, "https://new.example/");
        assert_eq!(saved.unlinked_log.len(), 1);
        assert_eq!(saved.unlinked_log[0]["browser"], 0);
        assert_eq!(saved.unlinked_log[0]["anytype"], 0);

        let extra_copy = run_sync(&json!({
            "browserPermission":true,
            "bookmarkProfileId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "bookmarkSyncId":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
            "browserBookmarks":[
                {"id":"b2","title":"Other folder","url":"https://old.example/?utm_source=folder#part"},
                {"id":"b1","title":"Old","url":"https://old.example/"}
            ]
        })).unwrap();
        assert_eq!(extra_copy["warnings"], json!([]));
        assert_eq!(extra_copy["browserChanges"], json!([]));
        let with_unlinked = sync::load_state(&root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "space");
        assert_eq!(with_unlinked.entries.len(), 1);
        assert_eq!(with_unlinked.unlinked_log[1]["browser"], 1);
        assert_eq!(with_unlinked.unlinked_log[1]["anytype"], 0);
        assert!(!requests.lock().unwrap().iter().any(|request| request.starts_with("POST /v2/spaces/space/objects ")));

        let delete_request = json!({
            "browserPermission":true, "browserPresentIds":["folder"], "browserBookmarks":[],
            "bookmarkProfileId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bookmarkSyncId":"cccccccccccccccccccccccccccccccc"
        });
        scenario.store(1, Ordering::Relaxed);
        let refused = run_sync(&delete_request).unwrap();
        assert!(refused["warnings"][0]["error"].as_str().unwrap().contains("HTTP 403"));
        assert!(refused["browserChanges"].as_array().unwrap().is_empty());
        assert_eq!(sync::load_state(&root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "space").entries.len(), 1);
        scenario.store(2, Ordering::Relaxed);
        let deleted = run_sync(&delete_request).unwrap();
        assert_eq!(deleted["warnings"], json!([]));
        assert!(sync::load_state(&root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "space").entries.is_empty());
        sync::save_state(&root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "space", &saved).unwrap();
        let browser_present = json!({
            "browserPermission":true, "browserPresentIds":["folder","b1"],
            "browserBookmarks":[{"id":"b1","title":"Edited in browser","url":"https://new.example/"}],
            "bookmarkProfileId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bookmarkSyncId":"dddddddddddddddddddddddddddddddd"
        });
        scenario.store(3, Ordering::Relaxed);
        let inaccessible = run_sync(&browser_present).unwrap();
        assert_eq!(inaccessible["browserChanges"], json!([]));
        scenario.store(4, Ordering::Relaxed);
        let archived = run_sync(&browser_present).unwrap();
        assert_eq!(archived["browserChanges"][0]["operation"], "delete");
        assert_eq!(archived["browserChanges"][0]["browserId"], "b1");
        assert!(sync::load_state(&root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "space").pending_unlinked.is_some());
        complete_bookmarks_at(&root, &json!({
            "bookmarkProfileId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bookmarkSyncId":"dddddddddddddddddddddddddddddddd",
            "spaceId":"space", "results":[{"key":archived["browserChanges"][0]["key"],"ok":true,"browserId":"b1"}]
        })).unwrap();
        let completed = sync::load_state(&root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "space");
        assert!(completed.pending_unlinked.is_none());
        assert_eq!(completed.unlinked_log.last().unwrap()["browser"], 0);
        stop.store(true, Ordering::Relaxed);
        server.join().unwrap();
        assert_eq!(requests.lock().unwrap().iter().filter(|request| request.starts_with("DELETE /v2/spaces/space/objects/a1 ")).count(), 2);
        let _ = std::fs::remove_dir_all(root);
    }
}
