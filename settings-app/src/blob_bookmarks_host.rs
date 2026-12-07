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
        return Err("Bookmark syncing requires an Anytype API key. Add one in Advanced settings.".into());
    }
    let key = crate::read_saved_api_key_at(install)?;
    let ip = crate::normalize_api_ip(data.pointer("/apiConnection/ip").and_then(Value::as_str))?;
    let port = data.pointer("/apiConnection/port").and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0).unwrap_or(31009);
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

fn spaces(api: &ApiAccess) -> Result<Vec<Value>, String> {
    let spaces = crate::api::paged(&api.key, &api.ip, api.port, "GET", "/v2/spaces?ids=full", None)?;
    let mut output = Vec::new();
    for space in spaces {
        let Some(id) = full_string(&space, "id") else { continue; };
        let name = full_string(&space, "name").unwrap_or_else(|| "Untitled space".into());
        let Ok(types) = crate::api::paged(&api.key, &api.ip, api.port, "GET", &format!("/v2/spaces/{id}/types"), None) else { continue; };
        if !types.iter().any(|row| row.get("key").and_then(Value::as_str) == Some("bookmark")) { continue; }
        let search = crate::api::request(&api.key, &api.ip, api.port, "POST", &format!("/v2/spaces/{id}/search?ids=full&limit=1"), Some(&json!({"type":"bookmark","fields":["source"]}))).ok();
        let has_bookmarks = search.and_then(|result| result.get("data").and_then(Value::as_array).map(|rows| !rows.is_empty())).unwrap_or(false);
        output.push(json!({"id":id,"name":name,"hasBookmarks":has_bookmarks}));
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
    for key in ["source", "url"] {
        let Some(raw) = crate::api::object_property(row, key, "") else { continue; };
        if let Some(value) = crate::api::property_value(raw).ok().flatten()
            .and_then(|value| value.as_str().map(str::to_string))
            .and_then(|value| sync::normalize_url(&value)) {
            return Some(value);
        }
    }
    None
}

fn match_url(url: &str) -> Option<String> {
    sync::normalize_url(url).map(|url| url.trim_end_matches('/').to_string())
}

fn anytype_bookmarks(api: &ApiAccess, space_id: &str) -> Result<Vec<sync::BookmarkRecord>, String> {
    let rows = crate::api::paged(&api.key, &api.ip, api.port, "POST", &format!("/v2/spaces/{space_id}/search?ids=full"), Some(&json!({"type":"bookmark","fields":["source","url","name"]})))?;
    let mut records = Vec::new();
    for row in rows {
        if row.get("type").and_then(Value::as_str).is_some_and(|kind| kind != "bookmark") { continue; }
        let (Some(id), Some(url)) = (full_string(&row, "id"), object_url(&row)) else { continue; };
        let Some(normalized_url) = match_url(&url) else { continue; };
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

fn failed(settings_root: &Path, mut state: sync::SyncState, warning: String, settings: &Value) -> Result<Value, String> {
    sync::record_warning(&mut state, warning);
    let _ = sync::save_state(settings_root, &state);
    Ok(json!({"ok":true,"enabled":settings["enabled"] == true,"bookmarkSync":settings.get("bookmarks").cloned().unwrap_or_else(|| json!({})),"browserChanges":[],"warnings":warnings(&state)}))
}

pub fn sync_bookmarks_at(settings_root: &Path, install: &Path, request: &Value) -> Result<Value, String> {
    let settings = crate::blob_pages::read_settings(settings_root)?;
    let bookmarks = settings.get("bookmarks").cloned().unwrap_or_else(|| json!({}));
    if settings["enabled"] != true || bookmarks.get("enabled") != Some(&Value::Bool(true)) {
        return Ok(json!({"ok":true,"enabled":settings["enabled"] == true,"bookmarkSync":bookmarks,"browserChanges":[],"warnings":[]}));
    }
    let direction = bookmarks.get("direction").and_then(Value::as_str).unwrap_or(sync::DIRECTION_ANYTYPE_TO_BROWSER);
    let mut state = sync::load_state(settings_root);
    sync::clear_pending(&mut state);
    state.warnings.clear();
    if request.get("browserPermission").and_then(Value::as_bool) != Some(true) {
        return failed(settings_root, state, "Bookmark syncing requires browser bookmark permission in the Blob-Pages extension.".into(), &settings);
    }
    let browser = match sync::browser_records(request.get("browserBookmarks").unwrap_or(&Value::Null)) {
        Ok(browser) => browser,
        Err(error) => return failed(settings_root, state, format!("Bookmark syncing received an invalid browser bookmark snapshot. {error}"), &settings),
    };
    let api = match api_access(install) {
        Ok(api) => api,
        Err(error) => return failed(settings_root, state, error, &settings),
    };
    let spaces = match spaces(&api) {
        Ok(spaces) => spaces,
        Err(error) => return failed(settings_root, state, format!("Bookmark syncing could not inspect Anytype spaces. {error}"), &settings),
    };
    let space_id = match choose_space(settings_root, &settings, &spaces) {
        Ok(space) => space,
        Err(error) => return failed(settings_root, state, error, &settings),
    };
    if sync::writes_anytype(direction) && !write_permitted(&api, &space_id) {
        return failed(settings_root, state, "Bookmark syncing to Anytype requires an Anytype API key with write permission for the selected space.".into(), &settings);
    }
    let anytype = match anytype_bookmarks(&api, &space_id) {
        Ok(records) => records,
        Err(error) => return failed(settings_root, state, format!("Bookmark syncing could not read Anytype bookmarks. {error}"), &settings),
    };
    let mut plan = sync::plan_sync(state, &browser, &anytype, direction);
    for create in &plan.anytype_creates {
        let body = json!({"type":"bookmark","name":create.title,"properties":{"source":create.url}});
        match crate::api::request(&api.key, &api.ip, api.port, "POST", &format!("/v2/spaces/{space_id}/objects"), Some(&body)) {
            Ok(result) => sync::update_anytype_success(&mut plan.state, &create.key, result.get("id").and_then(Value::as_str).map(str::to_string), &create.title, &create.url),
            Err(error) => sync::record_warning(&mut plan.state, format!("Bookmark syncing could not create an Anytype bookmark. {error}")),
        }
    }
    for update in &plan.anytype_updates {
        let Some(object_id) = update.object_id.as_deref() else { continue; };
        let body = json!({"ops":[{"op":"set_properties","set":{"name":update.title,"source":update.url}}]});
        match crate::api::request(&api.key, &api.ip, api.port, "PATCH", &format!("/v2/spaces/{space_id}/objects/{object_id}"), Some(&body)) {
            Ok(_) => sync::update_anytype_success(&mut plan.state, &update.key, Some(object_id.into()), &update.title, &update.url),
            Err(error) => sync::record_warning(&mut plan.state, format!("Bookmark syncing could not update an Anytype bookmark. {error}")),
        }
    }
    sync::save_state(settings_root, &plan.state)?;
    Ok(json!({"ok":true,"enabled":true,"bookmarkSync":bookmarks,"spaceId":space_id,"apiPermission":api.permission,"browserChanges":plan.browser_mutations.iter().map(mutation_json).collect::<Vec<_>>(),"warnings":warnings(&plan.state)}))
}

pub fn complete_bookmarks_at(settings_root: &Path, request: &Value) -> Result<Value, String> {
    let mut state = sync::load_state(settings_root);
    sync::complete_browser_mutations(&mut state, request.get("results").unwrap_or(&Value::Null));
    sync::save_state(settings_root, &state)?;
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
