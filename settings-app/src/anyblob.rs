//! Anyblob's trust boundary. Only saved settings authorize reads.
use blobui_mcp::{Operation, Request, Response};
#[cfg(any(windows, unix))]
use blobui_mcp::transport::Bridge;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
#[cfg(any(windows, unix, test))]
use std::sync::atomic::AtomicBool;

static PROMPT: Mutex<()> = Mutex::new(());
#[cfg(any(windows, unix))]
static NEXT: AtomicU64 = AtomicU64::new(1);
static REVISION: AtomicU64 = AtomicU64::new(0);
// Per-chat guide state. Activity is measured independently of guide reads and
// is limited to chat turns the MCP transport can attribute to this chat.
#[derive(Default)]
struct GuideChatState {
    last_activity_unix_ms: Option<u64>,
    unlocked_spaces: BTreeSet<String>,
}
impl GuideChatState {
    fn observe_activity(&mut self, at_unix_ms: u64) {
        if self.last_activity_unix_ms.is_some_and(|last| {
            at_unix_ms.saturating_sub(last) >= GUIDE_INACTIVITY_WINDOW_MS
        }) {
            self.unlocked_spaces.clear();
        }
        if self.last_activity_unix_ms.is_none_or(|last| at_unix_ms > last) {
            self.last_activity_unix_ms = Some(at_unix_ms);
        }
    }
}
static GUIDE_CHATS: Mutex<BTreeMap<String, GuideChatState>> = Mutex::new(BTreeMap::new());
const GUIDE_STATE_LIMIT: usize = 4096;
const GUIDE_INACTIVITY_WINDOW_MS: u64 = 24 * 60 * 60 * 1000;
const GUIDE_IDENTITY_ERROR: &str = "The MCP host did not supply chat identity. Anyblob cannot enforce the AGENTS.md page restriction per chat in this host.";
pub fn invalidate() {
    REVISION.fetch_add(1, Ordering::AcqRel);
    if let Ok(mut chats) = GUIDE_CHATS.lock() {
        chats.clear();
    }
}
fn unlock_guide(thread_id: &str, space: &str) -> Result<(), String> {
    let mut chats = GUIDE_CHATS
        .lock()
        .map_err(|_| "The Anyblob guide state is unavailable.")?;
    let already_unlocked = chats
        .get(thread_id)
        .is_some_and(|chat| chat.unlocked_spaces.contains(space));
    if !already_unlocked
        && chats
            .values()
            .map(|chat| chat.unlocked_spaces.len())
            .sum::<usize>()
            >= GUIDE_STATE_LIMIT
    {
        chats.clear();
    }
    chats
        .entry(thread_id.into())
        .or_default()
        .unlocked_spaces
        .insert(space.into());
    Ok(())
}
struct GuideAccess {
    space_was_unlocked: bool,
    space_unlocked: bool,
}
fn inspect_guide_access(
    thread_id: &str,
    at_unix_ms: u64,
    space: Option<&str>,
) -> Result<GuideAccess, String> {
    let mut chats = GUIDE_CHATS
        .lock()
        .map_err(|_| "The Anyblob guide state is unavailable.")?;
    if !chats.contains_key(thread_id) && chats.len() >= GUIDE_STATE_LIMIT {
        chats.clear();
    }
    let chat = chats.entry(thread_id.into()).or_default();
    let space_was_unlocked = space.is_some_and(|space| chat.unlocked_spaces.contains(space));
    chat.observe_activity(at_unix_ms);
    let space_unlocked = space.is_some_and(|space| chat.unlocked_spaces.contains(space));
    Ok(GuideAccess {
        space_was_unlocked,
        space_unlocked,
    })
}
fn unix_time_ms() -> Result<u64, String> {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "The system clock is before the Unix epoch.")?
        .as_millis();
    u64::try_from(millis).map_err(|_| "The system clock is outside Anyblob's supported range.".into())
}
fn observable_activity_unix_ms(turn_started_at_unix_ms: Option<i64>) -> Result<u64, String> {
    let now = unix_time_ms()?;
    match turn_started_at_unix_ms {
        Some(ms) if ms > 0 => Ok((ms as u64).min(now)),
        Some(_) => Err("The MCP host supplied invalid chat activity metadata.".into()),
        None => Ok(now),
    }
}
fn install() -> Result<PathBuf, String> {
    crate::resolve_install_directory(&crate::app_data_directory())
}
pub(crate) fn bridge_path() -> Result<PathBuf, String> {
    let install = install()?;
    #[cfg(test)]
    {
        return Ok(install.join("blob/anyblob.json"));
    }
    #[cfg(not(test))]
    {
        let _ = crate::settings_data_path(&install)?;
        Ok(crate::settings_root_for_install(&install)?.join("Settings/anyblob/settings.json"))
    }
}
pub(crate) fn state() -> Result<Value, String> {
    let path = bridge_path()?;
    if !path.exists() {
        return Ok(json!({"enabled":false}));
    }
    crate::reject_reparse_component(&path)?;
    crate::read_json_file(&path)
}
fn digest(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}
fn authenticate(state: &Value, token: &str) -> Result<(), String> {
    if state["enabled"] != true {
        return Err("Anyblob is disabled. Enable it in BlobUI Integrations > Anyblob.".into());
    }
    if crate::HEADLESS_MODE.load(std::sync::atomic::Ordering::Acquire) {
        return Ok(());
    }
    let expected = state["verifier"].as_str().unwrap_or("");
    let actual = digest(token);
    // Fixed-size digest comparison without an early mismatch exit.
    let mismatch = expected
        .bytes()
        .zip(actual.bytes())
        .fold(0u8, |a, (b, c)| a | (b ^ c));
    if token.len() != 64 || expected.len() != 64 || mismatch != 0 {
        return Err("Anyblob credential rejected. Disable and enable Anyblob in BlobUI.".into());
    }
    Ok(())
}
// The save guard serializes migration, toggles and permission saves.
fn configure_at(
    path: &std::path::Path,
    credential: &std::path::Path,
    enabled: bool,
) -> Result<(), String> {
    use crate::storage as store;
    blobui_mcp::credential::reject_links(credential)?;
    crate::reject_reparse_component(path)?;
    let before = store::snapshot(path, false)?;
    let secret_before = store::snapshot(credential, true)?;
    let mut bytes = [0u8; 32];
    if enabled {
        getrandom::fill(&mut bytes)
            .map_err(|_| "Windows could not generate an Anyblob credential.")?;
    }
    let token = bytes.iter().map(|v| format!("{v:02x}")).collect::<String>();
    bytes.fill(0);
    let encrypted = if enabled {
        Some(blobui_mcp::credential::encrypt(&token)?)
    } else {
        None
    };
    let mut state = if path.is_file() {
        crate::read_json_file(path)?
    } else {
        json!({})
    };
    let fields = state
        .as_object_mut()
        .ok_or("Anyblob settings must contain an object.")?;
    fields.insert("enabled".into(), json!(enabled));
    fields.remove("remoteAccess");
    fields.insert(
        "verifier".into(),
        json!(if enabled {
            digest(&token)
        } else {
            String::new()
        }),
    );
    let state = serde_json::to_vec(&state).map_err(|_| "Could not encode Anyblob settings.")?;
    let state_temp = store::prepare_temp(path, &state, None, false)?;
    let secret_temp = match encrypted
        .as_ref()
        .map(|data| store::prepare_temp(credential, data, None, true))
        .transpose()
    {
        Ok(p) => p,
        Err(e) => {
            let _ = std::fs::remove_file(&state_temp);
            return Err(e);
        }
    };
    let result = (|| {
        if let Some(temp) = &secret_temp {
            store::replace_credential(temp, credential)
                .map_err(|_| "Could not save the Anyblob credential.")?;
        } else if credential.exists() {
            std::fs::remove_file(credential)
                .map_err(|_| "Could not remove the Anyblob credential.")?;
        }
        store::replace_credential(&state_temp, path)
            .map_err(|e| format!("Could not save Anyblob state: {e}"))?;
        Ok::<_, String>(())
    })();
    let _ = std::fs::remove_file(state_temp);
    if let Some(p) = secret_temp {
        let _ = std::fs::remove_file(p);
    }
    if let Err(error) = result {
        let rollback = [store::restore(&before), store::restore(&secret_before)];
        invalidate();
        if rollback.iter().any(Result::is_err) {
            return Err(format!(
                "{error} Could not fully restore the previous Anyblob configuration."
            ));
        }
        return Err(error);
    }
    invalidate();
    Ok(())
}
fn migrate() -> Result<bool, String> {
    let _guard = crate::wait_save_guard("Wait for the current save before changing Anyblob.")?;
    let path = bridge_path()?;
    let enabled = migrate_at(&path, &blobui_mcp::credential::path()?)?;
    remove_legacy_tunnel_secret(&path)?;
    Ok(enabled)
}

fn remove_legacy_tunnel_secret(settings_path: &std::path::Path) -> Result<(), String> {
    let settings = settings_path.parent().and_then(std::path::Path::parent)
        .ok_or("The Anyblob Settings folder is unavailable.")?;
    let secret = settings.join("DO-NOT-SHARE/secure-mcp-tunnel.dpapi");
    match std::fs::symlink_metadata(&secret) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() && !crate::is_windows_reparse_point(&metadata) => {
            std::fs::remove_file(&secret).map_err(|_| "Could not remove the saved tunnel credential.".to_string())
        }
        Ok(_) => Err("The saved tunnel credential is not a regular file.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("Could not inspect the saved tunnel credential.".into()),
    }
}
fn migrate_at(path: &std::path::Path, credential: &std::path::Path) -> Result<bool, String> {
    let mut value = if path.exists() {
        crate::read_json_file(path)?
    } else {
        json!({"enabled":false})
    };
    let enabled = value["enabled"] == true;
    if enabled
        && blobui_mcp::credential::read_at(credential)
            .ok()
            .is_none_or(|token| authenticate(&value, &token).is_err())
    {
        configure_at(path, credential, true)?;
        value = crate::read_json_file(path)?;
    } else if !enabled && credential.exists() {
        configure_at(path, credential, false)?;
        value = crate::read_json_file(path)?;
    }
    if let Some(fields) = value.as_object_mut() {
        let mut changed = fields.remove("remoteAccess").is_some();
        for name in ["secureMcpTunnelId", "secureMcpTunnelEnabled"] {
            changed |= fields.remove(name).is_some();
        }
        if changed {
            let bytes = serde_json::to_vec(&value)
                .map_err(|_| "Could not encode Anyblob settings during migration.")?;
            crate::storage::write_atomic(path, &bytes)?;
            invalidate();
        }
    }
    Ok(enabled)
}
#[tauri::command]
pub fn anyblob_status() -> Result<Value, String> {
    let current = match crate::acquire_save_guard(
        "Wait for the current save before changing Anyblob.",
    ) {
        Ok(_guard) => {
            let enabled = migrate_at(&bridge_path()?, &blobui_mcp::credential::path()?)?;
            let mut current = state()?;
            if let Some(fields) = current.as_object_mut() {
                fields.insert("enabled".into(), json!(enabled));
            }
            current
        }
        Err(error) if error == "Wait for the current save before changing Anyblob." => state()?,
        Err(error) => return Err(error),
    };
    let enabled = current["enabled"] == true;
    Ok(json!({"enabled":enabled,"agentsGuide":current["agentsGuide"]==true}))
}
#[tauri::command]
pub async fn configure_anyblob(enabled: bool) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = crate::wait_save_guard("Wait for the current save before changing Anyblob.")?;
        configure_at(&bridge_path()?, &blobui_mcp::credential::path()?, enabled)?;
        Ok(json!({"enabled":enabled}))
    })
    .await
    .map_err(|_| "The Anyblob task stopped unexpectedly.")?
}
pub(crate) fn set_agents_guide_at(path: &std::path::Path, enabled: bool) -> Result<(), String> {
    crate::reject_reparse_component(path)?;
    let mut state = if path.is_file() {
        crate::read_json_file(path)?
    } else {
        json!({})
    };
    state
        .as_object_mut()
        .ok_or("Anyblob settings must contain a JSON object.")?
        .insert("agentsGuide".into(), json!(enabled));
    crate::storage::write_atomic(
        path,
        &serde_json::to_vec(&state).map_err(|_| "Could not encode Anyblob settings.")?,
    )?;
    invalidate();
    Ok(())
}
#[tauri::command]
pub async fn configure_anyblob_agents_guide(agents_guide: bool) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = crate::wait_save_guard("Wait for the current save before changing Anyblob.")?;
        set_agents_guide_at(&bridge_path()?, agents_guide)?;
        Ok(json!({"agentsGuide":agents_guide}))
    })
    .await
    .map_err(|_| "The Anyblob task stopped unexpectedly.")?
}

fn saved() -> Result<crate::codex::Configuration, String> {
    let data = crate::load_settings_data(&install()?)?;
    Ok(crate::settings_from_data(&data).codex_integration)
}

pub(crate) fn readable(config: &crate::codex::Configuration, space: &str) -> bool {
    config.spaces.get(space).is_some_and(|p| p.permits("read"))
}
fn allowed(config: &crate::codex::Configuration, op: &Operation) -> Result<(), String> {
    if let Some(space) = op.space().filter(|space| !readable(config, space)) {
        Err(format!(
            "Access denied for space '{space}' by saved BlobUI permissions. Save Read Only, Read-Write, or Create-Delete access for that exact space id. The id is case-sensitive and includes every dot suffix."
        ))
    } else {
        Ok(())
    }
}
// When the AGENTS.md page setting is on, each readable space stays locked for
// each chat until read_guide has returned its 'agents guide' objects (or
// confirmed none exist). A 24-hour inactivity gap in that chat relocks them.
// list_spaces is exempt, and spaces without read permission keep their normal
// access errors instead. search_mentions is exempt too: it returns identity
// metadata only, and host composers call it on their own. Because those
// composer calls are not necessarily chat turns, mention searches extend the
// inactivity window only when the host supplied canonical turn activity.
fn guide_gate(
    config: &crate::codex::Configuration,
    op: &Operation,
    thread_id: Option<&str>,
    activity_unix_ms: u64,
    canonical_activity: bool,
) -> Result<(), String> {
    if matches!(op, Operation::SearchMentions { .. }) && !canonical_activity {
        return Ok(());
    }
    if matches!(
        op,
        Operation::ListSpaces {} | Operation::SearchMentions { .. }
    ) {
        if let Some(thread_id) = thread_id.filter(|id| blobui_mcp::valid_thread_id(id)) {
            inspect_guide_access(thread_id, activity_unix_ms, None)?;
        }
        return Ok(());
    }
    let thread_id = thread_id
        .filter(|id| blobui_mcp::valid_thread_id(id))
        .ok_or(GUIDE_IDENTITY_ERROR)?;
    let access = inspect_guide_access(thread_id, activity_unix_ms, op.space())?;
    if matches!(op, Operation::ReadGuide { .. }) {
        return Ok(());
    }
    let pending = |space: &str| readable(config, space) && !access.space_unlocked;
    let space = op.space().filter(|space| pending(space)).map(str::to_owned);
    match space {
        Some(space) if access.space_was_unlocked => Err(format!(
            "The 'agents guide' objects for space '{space}' must be read again after 24 hours without observable chat activity in this chat. Call read_guide for that space before using other Anyblob tools in it."
        )),
        Some(space) => Err(format!(
            "The 'agents guide' objects for space '{space}' must be read first in this chat. Call read_guide for that space before using other Anyblob tools in it."
        )),
        None => Ok(()),
    }
}
fn guide_object(row: &Value) -> bool {
    let name = row["name"]
        .as_str()
        .or_else(|| row.pointer("/properties/name").and_then(Value::as_str))
        .unwrap_or_default();
    let normalized: String = name
        .chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect();
    if normalized != "agentsguide" {
        return false;
    }
    if row["id"].as_str().is_none_or(|id| id.is_empty()) {
        return false;
    }
    // Collections and queries cannot be guides.
    let kind = row["type"]
        .as_str()
        .or_else(|| row.pointer("/type/key").and_then(Value::as_str))
        .or_else(|| row.pointer("/type/name").and_then(Value::as_str))
        .unwrap_or_default();
    if ["collection", "query", "set"].contains(&kind.to_ascii_lowercase().as_str()) {
        return false;
    }
    !row["layout"]
        .as_str()
        .is_some_and(|layout| ["collection", "set"].contains(&layout.to_ascii_lowercase().as_str()))
}
fn enc(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}
fn identity(row: &Value) -> Result<Value, String> {
    let id = row["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Anytype returned an object without an ID.")?;
    let name = row["name"]
        .as_str()
        .or_else(|| row.pointer("/properties/name").and_then(Value::as_str))
        .ok_or("Anytype returned an invalid object name.")?;
    Ok(json!({"id":id,"name":name,"type":row["type"]}))
}
// This function alone constructs API operations. It never accepts a URL, path or body.
fn execute(
    client: &crate::kanban_api::Client,
    config: &crate::codex::Configuration,
    op: &Operation,
    thread_id: Option<&str>,
    check: &impl Fn() -> Result<(), String>,
) -> Result<Value, String> {
    allowed(config, op)?;
    op.validate()?;
    check()?;
    let unavailable = |error: String| {
        if error == "Full-text search exceeds the safe 1000-result snapshot limit. Narrow the search and retry." {
            return error;
        }
        "Anytype API v2 could not complete this read. Check the saved API connection, object ID and Anytype availability.".to_string()
    };
    match op {
        Operation::Blobui { .. } => {
            Err("BlobUI configuration requires the authorized publication path.".into())
        }
        Operation::Content { .. } => {
            Err("Content operations require the authorized mutation path.".into())
        }
        Operation::SearchMentions { .. } => {
            Err("Metadata searches require the authenticated global search path.".into())
        }
        Operation::ListSpaces {} => {
            let rows = client
                .pages("GET", "/v2/spaces?ids=full", None)
                .map_err(unavailable)?;
            let rows=rows.iter().filter(|v|v["id"].as_str().is_some_and(|id|readable(config,id))).map(|v|{
                Ok(json!({"id":v["id"].as_str().ok_or("Invalid space ID.")?,"name":v["name"].as_str().ok_or("Invalid space name.")?}))
            }).collect::<Result<Vec<Value>,String>>()?;
            Ok(json!({"spaces":rows}))
        }
        Operation::ReadGuide { space_id } => {
            let thread_id = thread_id
                .filter(|id| blobui_mcp::valid_thread_id(id))
                .ok_or(GUIDE_IDENTITY_ERROR)?;
            let targets: Vec<String> = match space_id {
                Some(space) => vec![space.clone()],
                None => config
                    .spaces
                    .iter()
                    .filter(|(_, permission)| permission.permits("read"))
                    .map(|(id, _)| id.clone())
                    .collect(),
            };
            if targets.is_empty() {
                return Err("No space is readable through saved BlobUI permissions.".into());
            }
            let mut spaces = Vec::with_capacity(targets.len());
            for space in &targets {
                check()?;
                let rows = client
                    .pages(
                        "POST",
                        &format!("/v2/spaces/{}/search?ids=full", enc(space)),
                        Some(&json!({})),
                    )
                    .map_err(unavailable)?;
                let mut guides = Vec::new();
                for row in rows {
                    if !guide_object(&row) {
                        continue;
                    }
                    let id = row["id"].as_str().unwrap_or_default();
                    blobui_mcp::Operation::ReadObject {
                        space_id: space.clone(),
                        object_id: id.into(),
                    }
                    .validate()?;
                    check()?;
                    let document = client
                        .request(
                            "GET",
                            &format!(
                                "/v2/spaces/{}/objects/{}?ids=full&format=md",
                                enc(space),
                                enc(id)
                            ),
                            None,
                        )
                        .map_err(unavailable)?;
                    if document["id"] != json!(id) {
                        return Err("Anytype returned Markdown for a different object.".into());
                    }
                    let markdown = document["markdown"]
                        .as_str()
                        .ok_or("Anytype did not return Markdown content.")?;
                    guides.push(
                        json!({"id":id,"name":row["name"],"type":row["type"],"markdown":markdown}),
                    );
                }
                unlock_guide(thread_id, space)?;
                spaces.push(json!({"space_id":space,"guides":guides}));
            }
            if let Some(space) = space_id {
                if spaces[0]["guides"].as_array().is_some_and(|guides| guides.is_empty()) {
                    return Err(format!(
                        "No 'agents guide' objects were found in space '{space}'. Its Anyblob tools are unlocked anyway."
                    ));
                }
                return Ok(spaces.pop().unwrap());
            }
            Ok(json!({"spaces":spaces}))
        }
        Operation::SearchObjects {
            space_id,
            query,
            limit,
            offset,
        } => {
            let response = client
                .request(
                    "POST",
                    &format!(
                        "/v2/spaces/{}/search?ids=full&limit={limit}&offset={offset}",
                        enc(space_id)
                    ),
                    Some(&json!({"query":query})),
                )
                .map_err(unavailable)?;
            let rows = response["data"]
                .as_array()
                .ok_or("Anytype returned invalid search results.")?;
            if rows.len() > *limit as usize {
                return Err("Anytype returned too many search results.".into());
            }
            let more = response["has_more"]
                .as_bool()
                .ok_or("Anytype omitted search pagination.")?;
            let total = response["total"]
                .as_u64()
                .ok_or("Anytype omitted search total.")?;
            Ok(
                json!({"space_id":space_id,"objects":rows.iter().map(identity).collect::<Result<Vec<_>,_>>()?,"limit":limit,"offset":offset,"has_more":more,"total":total}),
            )
        }
        Operation::ReadObject {
            space_id,
            object_id,
        } => {
            let path = format!(
                "/v2/spaces/{}/objects/{}?ids=full",
                enc(space_id),
                enc(object_id)
            );
            let document = client
                .content_request("GET", &path, None, None, None, None)
                .map_err(unavailable)?;
            if document.get("_http_error").is_some() {
                return Err(unavailable(document.to_string()));
            }
            let etag = document["etag"]
                .as_str()
                .filter(|etag| !etag.is_empty())
                .ok_or("Anytype did not return an object ETag. Re-read the object before patching.")?;
            let mut result = identity(&document)?;
            if document["id"] != *object_id || !document["properties"].is_object() {
                return Err("Anytype returned an invalid object document.".into());
            }
            check()?;
            let markdown = client
                .request("GET", &format!("{path}&format=md"), None)
                .map_err(unavailable)?;
            let content = markdown["markdown"]
                .as_str()
                .ok_or("Anytype did not return Markdown content.")?;
            if markdown["id"] != *object_id {
                return Err("Anytype returned Markdown for a different object.".into());
            }
            result["space_id"] = json!(space_id);
            result["etag"] = json!(etag);
            result["properties"] = document["properties"].clone();
            result["markdown"] = json!(content);
            // Keep file blocks as references. No content endpoint is ever requested.
            result["attachments"] = json!(document["blocks"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|b| ["file", "image", "video", "audio", "pdf"]
                    .contains(&b["type"].as_str().unwrap_or("")))
                .cloned()
                .collect::<Vec<_>>());
            Ok(result)
        }
    }
}
#[cfg(test)]
fn approve_with(
    check: impl Fn() -> Result<(), String>,
    timeout: Duration,
    mut decision: impl FnMut() -> Option<bool>,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        check()?;
        match decision() {
            Some(true) => return Ok(()),
            Some(false) => return Err("Read denied in BlobUI.".into()),
            None => {}
        };
        if Instant::now() >= deadline {
            return Err("BlobUI approval timed out. Retry and approve within two minutes.".into());
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}
fn guarded_read(
    client: &crate::kanban_api::Client,
    config: &crate::codex::Configuration,
    op: &Operation,
    thread_id: Option<&str>,
    check: &impl Fn() -> Result<(), String>,
) -> Result<Value, String> {
    let result = execute(client, config, op, thread_id, check)?;
    check()?;
    Ok(result)
}
#[cfg(any(windows, unix))]
fn pipe_prompt(
    pipe: &impl Bridge,
    operation_id: &str,
    op: &Operation,
    check: &dyn Fn() -> Result<(), String>,
) -> Result<(), String> {
    use blobui_mcp::approval::{Frame, VERSION};
    let deadline = Instant::now() + Duration::from_secs(120);
    let _prompt = acquire_prompt(check, deadline)?;
    check()?;
    let approval_id = format!("approval-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let cancel = AtomicBool::new(false);
    let frame = Frame::ApprovalRequest {
        version: VERSION,
        operation_id: operation_id.into(),
        approval_id: approval_id.clone(),
        message: blobui_mcp::approval::describe(op),
    };
    pipe.send(
        &serde_json::to_vec(&frame).map_err(|_| "Invalid approval")?,
        &cancel,
        deadline,
    )
    .map_err(|e| e.to_string())?;
    let frame: Frame =
        serde_json::from_slice(&pipe.receive(&cancel, deadline).map_err(|e| e.to_string())?)
            .map_err(|_| "Invalid approval decision")?;
    check()?;
    if Instant::now() >= deadline {
        return Err("Anyblob approval timed out.".into());
    }
    match frame {
        Frame::ApprovalDecision {
            version,
            operation_id: id,
            approval_id: aid,
            accepted: true,
        } if version == VERSION && id == operation_id && aid == approval_id => Ok(()),
        _ => Err("Anyblob approval denied or invalid.".into()),
    }
}
fn acquire_prompt(
    check: &dyn Fn() -> Result<(), String>,
    deadline: Instant,
) -> Result<std::sync::MutexGuard<'static, ()>, String> {
    loop {
        check()?;
        if Instant::now() >= deadline {
            return Err("Approval queue timed out. Retry the read.".into());
        }
        if let Ok(lock) = PROMPT.try_lock() {
            return Ok(lock);
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}
fn dispatch_with(
    request: Request,
    connected: impl Fn() -> bool,
    load_state: impl Fn() -> Result<Value, String>,
    load_config: impl Fn() -> Result<crate::codex::Configuration, String>,
    connect: impl Fn() -> Result<crate::kanban_api::Client, String>,
    approve: impl Fn(&Operation, &dyn Fn() -> Result<(), String>) -> Result<(), String>,
) -> Result<Value, String> {
    request.request.validate()?;
    let initial = load_state()?;
    authenticate(&initial, &request.token)?;
    let config = load_config()?;
    if initial["agentsGuide"] == true {
        let activity_unix_ms = observable_activity_unix_ms(request.turn_started_at_unix_ms)?;
        guide_gate(
            &config,
            &request.request,
            request.thread_id.as_deref(),
            activity_unix_ms,
            request.turn_started_at_unix_ms.is_some(),
        )?;
    } else if let Operation::ReadGuide { .. } = &request.request {
        return Err(
            "The AGENTS.md page setting is disabled. Enable it in BlobUI Integrations > Anyblob > Advanced Settings.".into(),
        );
    }
    if let Operation::SearchMentions { query } = &request.request {
        let revision = REVISION.load(Ordering::Acquire);
        let check = || {
            if !connected() {
                return Err("MCP request cancelled or disconnected.".into());
            }
            let current = load_state()?;
            authenticate(&current, &request.token)?;
            // Permission saves also change which spaces may suggest, so the full
            // configuration snapshot is compared, not only the mention filters.
            if revision != REVISION.load(Ordering::Acquire)
                || current != initial
                || load_config()? != config
            {
                return Err(
                    "Anyblob mention filters or integration changed. Retry the search.".into(),
                );
            }
            Ok(())
        };
        check()?;
        let result = crate::anyblob_mentions::search(
            &connect()?,
            &config.object_mentions,
            &config.spaces,
            query,
            &check,
        )?;
        check()?;
        return Ok(result);
    }
    let revision = REVISION.load(Ordering::Acquire);
    let check = || {
        if !connected() {
            return Err("MCP request cancelled or disconnected.".into());
        }
        let current = load_state()?;
        authenticate(&current, &request.token)?;
        let current_config = load_config()?;
        if revision != REVISION.load(Ordering::Acquire)
            || current != initial
            || current_config != config
        {
            return Err("BlobUI permissions or integration changed. Retry the request.".into());
        }
        Ok(())
    };
    check()?;
    if let Operation::Content { content } = &request.request {
        if content.tool == "list_creation_targets"
            || (content.tool == "create_object" && content.arguments.get("destination").is_some())
        {
            let client = connect()?;
            return crate::anyblob_creation::dispatch_global(
                &client,
                &config,
                content,
                &check,
                &approve,
            );
        }
    }
    if let Operation::Blobui { blobui } = &request.request {
        let client = connect()?;
        return crate::anyblob_blobui::execute_at(
            &install()?,
            &client,
            &config,
            blobui,
            &check,
            &approve,
        );
    }
    if let Operation::Content { content } = &request.request {
        let client = connect()?;
        crate::anyblob_content::permission(&config, content, false)?;
        if content.arguments["create_missing_options"] == true {
            let mut wide = content.clone();
            wide.tool = "create_property".into();
            crate::anyblob_content::permission(&config, &wide, false)?;
        }
        let mut prepared = crate::anyblob_content::prepare(&client, content, &config, &check)?;
        let inspected_files = std::cell::Cell::new(prepared.files);
        let inspect_check = || -> Result<(), String> {
            check()?;
            crate::anyblob_content::permission(&config, content, inspected_files.get())?;
            Ok(())
        };
        crate::anyblob_content::inspect(
            &client,
            &mut prepared,
            &config,
            &inspect_check,
        )?;
        inspected_files.set(prepared.files);
        let permission = crate::anyblob_content::permission(&config, content, prepared.files)?;
        let needs_confirmation = content.requires_confirmation(&permission.approval);
        let validation = crate::anyblob_content::preflight(
            &client,
            &mut prepared,
            &config,
            &check,
        )?;
        if needs_confirmation {
            approve(&prepared.approval_prompt(&client, &check)?, &check)?;
        }
        if needs_confirmation {
            crate::anyblob_content::inspect(
                &client,
                &mut prepared,
                &config,
                &inspect_check,
            )?;
            inspected_files.set(prepared.files);
            if content.mutates() && content.arguments["dry_run"] != true {
                crate::anyblob_content::preflight(
                    &client,
                    &mut prepared,
                    &config,
                    &check,
                )?;
            }
        }
        if blobui_mcp::sources::needs_display_context(&request.request) && !needs_confirmation {
            let _ = prepared.approval_prompt(&client, &inspect_check)?;
        }
        let files = prepared.files;
        let before_dispatch = || {
            check()?;
            crate::anyblob_content::permission(&config, content, files)?;
            if content.arguments["create_missing_options"] == true {
                let mut wide = content.clone();
                wide.tool = "create_property".into();
                crate::anyblob_content::permission(&config, &wide, false)?;
            }
            Ok(())
        };
        if let Some(result) = validation {
            before_dispatch()?;
            return Ok(result);
        }
        // Every preflight and commit rechecks saved space permissions.
        let mut result = crate::anyblob_content::execute_validated(
            &client,
            &mut prepared,
            &check,
            &before_dispatch,
            &config,
        )?;
        if !content.mutates() {
            check()?;
            crate::anyblob_content::permission(&config, content, false)?;
        }
        if blobui_mcp::sources::needs_display_context(&request.request) {
            result["_anyblob_source"] = json!({"name":prepared.source_context["name"],"space":prepared.source_context["space"]});
        }
        return Ok(result);
    }
    allowed(&config, &request.request)?;
    check()?;
    let client = connect()?;
    let mut result = guarded_read(
        &client,
        &config,
        &request.request,
        request.thread_id.as_deref(),
        &check,
    )?;
    if let Operation::ReadObject { space_id, object_id } = &request.request {
        result["_anyblob_source"] = crate::anyblob_content::display_context(
            &client,
            space_id,
            Some(object_id),
            &check,
        )?;
    }
    check()?;
    Ok(result)
}
#[cfg(any(windows, unix))]
fn dispatch(
    pipe: &impl Bridge,
    request: Request,
    connected: impl Fn() -> bool,
) -> Result<Value, String> {
    let operation_id = request.id.clone();
    dispatch_with(
        request,
        connected,
        state,
        saved,
        || {
            crate::kanban_api::Client::connect().map_err(|_| {
                "Configure the saved Anytype API v2 connection in BlobUI Advanced Settings.".into()
            })
        },
        |op, check| pipe_prompt(pipe, &operation_id, op, check),
    )
}

#[cfg(all(feature = "headless-cli", not(windows)))]
pub(crate) fn dispatch_headless(
    request: Request,
    cancel: &std::sync::atomic::AtomicBool,
    approval: std::sync::Arc<blobui_mcp::server::Approval>,
) -> Result<Response, String> {
    let deadline = || Instant::now() + Duration::from_secs(120);
    let result = dispatch_with(
        request,
        || !cancel.load(std::sync::atomic::Ordering::Acquire),
        state,
        saved,
        crate::kanban_api::Client::connect,
        move |operation, check| {
            let end = deadline();
            let _guard = acquire_prompt(check, end)?;
            check()?;
            let remaining = end.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("Approval queue timed out. Retry the request.".into());
            }
            let accepted = approval(&blobui_mcp::approval::describe(operation), remaining)?;
            check()?;
            if accepted {
                Ok(())
            } else {
                Err("The operation was not approved.".into())
            }
        },
    );
    Ok(match result {
        Ok(value) => Response {
            result: Some(value),
            error: None,
        },
        Err(error) => Response {
            result: None,
            error: Some(error),
        },
    })
}
#[cfg(any(windows, unix, test))]
fn publication_event(operation: &Operation, result: &Result<Value, String>) -> Option<Value> {
    let Operation::Blobui { blobui } = operation else {
        return None;
    };
    let value = result.as_ref().ok()?;
    if !blobui.mutates()
        || blobui.arguments["dry_run"] == true
        || value["outcome"] != "confirmed"
        || value["publication_status"] != "published"
    {
        return None;
    }
    Some(
        json!({"sections": if blobui.calendar() { vec!["calendarRules"] } else { vec!["formulas"] },
        "revision":value["revision"], "publishedAt":value["published_at"]}),
    )
}

pub fn start(_app: tauri::AppHandle) {
    if migrate().is_err() {
        eprintln!("Anyblob credential setup needs attention in Settings.");
    }
    #[cfg(windows)]
    std::thread::spawn(move || {
        use blobui_mcp::transport::{Pipe, CALL_TIMEOUT};
        let active = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        loop {
            let mut listener = match Pipe::listen(active.load(Ordering::Acquire) == 0) {
                Ok(p) => p,
                Err(error) => {
                    eprintln!("Anyblob bridge could not start: {error}");
                    std::thread::sleep(Duration::from_secs(1));
                    continue;
                }
            };
            loop {
                match listener.accept() {
                    Ok(false) => std::thread::sleep(Duration::from_millis(30)),
                    Err(error) => {
                        eprintln!("Anyblob bridge accept failed: {error}");
                        break;
                    }
                    Ok(true) => {
                        let next = match Pipe::listen(false) {
                            Ok(p) => p,
                            Err(error) => {
                                eprintln!("Anyblob bridge listener failed: {error}");
                                break;
                            }
                        };
                        let pipe = std::mem::replace(&mut listener, next);
                        if active.load(Ordering::Acquire) >= 15 {
                            drop(pipe);
                            continue;
                        }
                        active.fetch_add(1, Ordering::AcqRel);
                        let active = active.clone();
                        let app = _app.clone();
                        std::thread::spawn(move || {
                            let cancel = AtomicBool::new(false);
                            let deadline = Instant::now() + CALL_TIMEOUT;
                            let start = Instant::now();
                            if let Ok(bytes) =
                                pipe.receive(&cancel, Instant::now() + Duration::from_secs(5))
                            {
                                if let Ok(envelope) = serde_json::from_slice::<Value>(&bytes) {
                                    if envelope["version"] != blobui_mcp::approval::VERSION {
                                        let response = Response {
                                            result: None,
                                            error: Some(blobui_mcp::approval::UPDATE.into()),
                                        };
                                        let _ = pipe.send(
                                            &serde_json::to_vec(
                                                &blobui_mcp::approval::Frame::Response {
                                                    version: blobui_mcp::approval::VERSION,
                                                    response,
                                                },
                                            )
                                            .unwrap(),
                                            &cancel,
                                            deadline,
                                        );
                                        active.fetch_sub(1, Ordering::AcqRel);
                                        return;
                                    }
                                    let Ok(request) = serde_json::from_value::<Request>(
                                        envelope["request"].clone(),
                                    ) else {
                                        active.fetch_sub(1, Ordering::AcqRel);
                                        return;
                                    };
                                    let operation = request.request.name().to_string();
                                    let id = NEXT.fetch_add(1, Ordering::Relaxed);
                                    let requested_operation = request.request.clone();
                                    let result = dispatch(&pipe, request, || {
                                        Instant::now() < deadline && pipe.connected()
                                    });
                                    if let Some(payload) =
                                        publication_event(&requested_operation, &result)
                                    {
                                        use tauri::Emitter;
                                        let _ = app.emit("blobui-saved-state-changed", payload);
                                    }
                                    eprintln!("anyblob request={id} operation={operation} elapsed_ms={} outcome={}",start.elapsed().as_millis(),if result.is_ok(){"allowed"}else{"denied"});
                                    let response = match result {
                                        Ok(value) => Response {
                                            result: Some(value),
                                            error: None,
                                        },
                                        Err(error) => Response {
                                            result: None,
                                            error: Some(error),
                                        },
                                    };
                                    if let Ok(bytes) =
                                        serde_json::to_vec(&blobui_mcp::approval::Frame::Response {
                                            version: blobui_mcp::approval::VERSION,
                                            response,
                                        })
                                    {
                                        let _ = pipe.send(&bytes, &cancel, deadline);
                                    }
                                }
                            }
                            active.fetch_sub(1, Ordering::AcqRel);
                        });
                    }
                }
            }
            drop(listener);
            std::thread::sleep(Duration::from_secs(1));
        }
    });
    #[cfg(unix)]
    std::thread::spawn(move || {
        use blobui_mcp::transport::{UnixBridgeListener, CALL_TIMEOUT};
        let active = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        loop {
            let listener = match UnixBridgeListener::listen() {
                Ok(listener) => listener,
                Err(error) => {
                    eprintln!("Anyblob bridge could not start: {error}");
                    std::thread::sleep(Duration::from_secs(1));
                    continue;
                }
            };
            loop {
                match listener.accept() {
                    Ok(None) => std::thread::sleep(Duration::from_millis(30)),
                    Err(error) => {
                        eprintln!("Anyblob bridge accept failed: {error}");
                        break;
                    }
                    Ok(Some(socket)) => {
                        if active.load(Ordering::Acquire) >= 15 {
                            drop(socket);
                            continue;
                        }
                        active.fetch_add(1, Ordering::AcqRel);
                        let active = active.clone();
                        let app = _app.clone();
                        std::thread::spawn(move || {
                            let cancel = AtomicBool::new(false);
                            let deadline = Instant::now() + CALL_TIMEOUT;
                            let start = Instant::now();
                            if let Ok(bytes) =
                                socket.receive(&cancel, Instant::now() + Duration::from_secs(5))
                            {
                                if let Ok(envelope) = serde_json::from_slice::<Value>(&bytes) {
                                    if envelope["version"] != blobui_mcp::approval::VERSION {
                                        let response = Response {
                                            result: None,
                                            error: Some(blobui_mcp::approval::UPDATE.into()),
                                        };
                                        let _ = socket.send(
                                            &serde_json::to_vec(
                                                &blobui_mcp::approval::Frame::Response {
                                                    version: blobui_mcp::approval::VERSION,
                                                    response,
                                                },
                                            )
                                            .unwrap(),
                                            &cancel,
                                            deadline,
                                        );
                                        active.fetch_sub(1, Ordering::AcqRel);
                                        return;
                                    }
                                    let Ok(request) = serde_json::from_value::<Request>(
                                        envelope["request"].clone(),
                                    ) else {
                                        active.fetch_sub(1, Ordering::AcqRel);
                                        return;
                                    };
                                    let operation = request.request.name().to_string();
                                    let id = NEXT.fetch_add(1, Ordering::Relaxed);
                                    let requested_operation = request.request.clone();
                                    let result = dispatch(&socket, request, || {
                                        Instant::now() < deadline && socket.connected()
                                    });
                                    if let Some(payload) =
                                        publication_event(&requested_operation, &result)
                                    {
                                        use tauri::Emitter;
                                        let _ = app.emit("blobui-saved-state-changed", payload);
                                    }
                                    eprintln!("anyblob request={id} operation={operation} elapsed_ms={} outcome={}",start.elapsed().as_millis(),if result.is_ok(){"allowed"}else{"denied"});
                                    let response = match result {
                                        Ok(value) => Response {
                                            result: Some(value),
                                            error: None,
                                        },
                                        Err(error) => Response {
                                            result: None,
                                            error: Some(error),
                                        },
                                    };
                                    if let Ok(bytes) =
                                        serde_json::to_vec(&blobui_mcp::approval::Frame::Response {
                                            version: blobui_mcp::approval::VERSION,
                                            response,
                                        })
                                    {
                                        let _ = socket.send(&bytes, &cancel, deadline);
                                    }
                                }
                            }
                            active.fetch_sub(1, Ordering::AcqRel);
                        });
                    }
                }
            }
            drop(listener);
            std::thread::sleep(Duration::from_secs(1));
        }
    });
    #[cfg(not(any(windows, unix)))]
    let _ = _app;
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    #[test]
    fn saved_state_notifications_only_follow_confirmed_blobui_publications() {
        let confirmed = Ok(
            json!({"outcome":"confirmed","publication_status":"published","revision":"rev","published_at":"stamp"}),
        );
        for tool in [
            "set_kanban_calculation",
            "remove_kanban_calculation",
            "refresh_kanban_calculation",
            "set_calendar_color_rule",
            "remove_calendar_color_rule",
            "refresh_calendar_colors",
        ] {
            let mut operation = Operation::Blobui {
                blobui: blobui_mcp::blobui::BlobuiRequest {
                    tool: tool.into(),
                    arguments: json!({}),
                },
            };
            let payload = publication_event(&operation, &confirmed).unwrap();
            assert_eq!(payload["revision"], "rev");
            assert_eq!(
                payload["sections"][0],
                if tool.contains("calendar") {
                    "calendarRules"
                } else {
                    "formulas"
                }
            );
            assert!(publication_event(&operation, &Err("rolled back".into())).is_none());
            assert!(publication_event(
                &operation,
                &Ok(json!({"outcome":"preview","publication_status":"unchanged"}))
            )
            .is_none());
            if let Operation::Blobui { blobui } = &mut operation {
                blobui.arguments["dry_run"] = json!(true);
            }
            assert!(publication_event(&operation, &confirmed).is_none());
        }
        for tool in [
            "preview_kanban_calculation",
            "preview_calendar_color_rule",
            "get_calendar_color_rule",
            "list_kanban_views",
        ] {
            let operation = Operation::Blobui {
                blobui: blobui_mcp::blobui::BlobuiRequest {
                    tool: tool.into(),
                    arguments: json!({}),
                },
            };
            assert!(publication_event(&operation, &confirmed).is_none());
        }
        assert!(publication_event(&Operation::ListSpaces {}, &confirmed).is_none());
    }
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::Arc,
    };
    #[test]
    fn approval_queue_serializes_and_expires() {
        let first = acquire_prompt(&|| Ok(()), Instant::now() + Duration::from_secs(1)).unwrap();
        assert!(acquire_prompt(&|| Ok(()), Instant::now()).is_err());
        assert!(acquire_prompt(
            &|| Err("cancelled".into()),
            Instant::now() + Duration::from_secs(1)
        )
        .is_err());
        let entered = Arc::new(AtomicBool::new(false));
        let signal = entered.clone();
        let next = std::thread::spawn(move || {
            let _second =
                acquire_prompt(&|| Ok(()), Instant::now() + Duration::from_secs(2)).unwrap();
            signal.store(true, Ordering::Release);
        });
        std::thread::sleep(Duration::from_millis(60));
        assert!(!entered.load(Ordering::Acquire));
        drop(first);
        next.join().unwrap();
        assert!(entered.load(Ordering::Acquire));
    }
    #[test]
    fn content_access_denial_precedes_http_and_approval_follows_preflight() {
        let operation = || {
            blobui_mcp::operation(
                "create_object",
                json!({"space_id":"space","body":{"type":"page","name":"fixture"}}),
            )
            .unwrap()
        };
        for access in ["none", "read", "readWrite"] {
            let config = config(access, "fullAccess");
            let result = dispatch_with_test_adapter(
                request(operation()),
                || true,
                || Ok(enabled()),
                || Ok(config.clone()),
                || {
                    Ok(crate::kanban_api::Client::with_connection(
                        "fixture-key",
                        "127.0.0.1",
                        1,
                    ))
                },
                |_, _| panic!("Denied requests must not prompt"),
                || Ok(None),
            );
            assert!(result.unwrap_err().contains("Access denied"));
        }
        for approval in ["alwaysAsk", "approveForMe"] {
            let config = config("createDelete", approval);
            let captured_body = json!({"type":"page","name":"fixture"});
            let (client, captured, server) = mock_recording(
                vec![
                    (
                        "POST /v2/spaces/space/objects?dry_run=true ".into(),
                        json!({"_fixture_request_body":captured_body,"dry_run":true}),
                    ),
                    (
                        "GET /v2/spaces?ids=full&limit=100&offset=0 ".into(),
                        json!({"data":[{"id":"space","name":"Work"}],"has_more":false}),
                    ),
                ],
                None,
            );
            let prompted = std::cell::Cell::new(false);
            let result = dispatch_with_test_adapter(
                request(operation()),
                || true,
                || Ok(enabled()),
                || Ok(config.clone()),
                || Ok(client.clone_for_fixture()),
                |op, _| {
                    prompted.set(true);
                    assert_eq!(op.name(), "create_object");
                    assert!(captured.lock().unwrap()[0]
                        .starts_with("POST /v2/spaces/space/objects?dry_run=true "));
                    Err("User denied mutation".into())
                },
                || Ok(None),
            );
            assert!(
                prompted.get(),
                "dispatch returned {:?}, requests {:?}",
                result,
                *captured.lock().unwrap()
            );
            assert!(result.unwrap_err().contains("User denied mutation"));
            server.join().unwrap();
            let requests = captured.lock().unwrap();
            assert_eq!(requests.len(), 2);
            assert!(requests
                .iter()
                .all(|request| !request.starts_with("POST /v2/spaces/space/objects ")));
        }
    }
    #[test]
    fn dry_run_create_validates_without_confirmation_or_write() {
        let operation = || {
            blobui_mcp::operation(
                "create_object",
                json!({"space_id":"space","body":{"type":"page","name":"fixture"},"dry_run":true}),
            )
            .unwrap()
        };

        for access in ["none", "read", "readWrite"] {
            let config = config(access, "alwaysAsk");
            let result = dispatch_with_test_adapter(
                request(operation()),
                || true,
                || Ok(enabled()),
                || Ok(config.clone()),
                || {
                    Ok(crate::kanban_api::Client::with_connection(
                        "fixture-key",
                        "127.0.0.1",
                        1,
                    ))
                },
                |_, _| panic!("Denied dry_run requests must not prompt"),
                || Ok(None),
            );
            assert!(result.unwrap_err().contains("Access denied"));
        }

        for approval in ["alwaysAsk", "approveForMe"] {
            let config = config("createDelete", approval);
            let captured_body = json!({"type":"page","name":"fixture"});
            let (client, captured, server) = mock_recording(
                vec![(
                    "POST /v2/spaces/space/objects?dry_run=true ".into(),
                    json!({"_fixture_request_body":captured_body,"valid":true}),
                )],
                None,
            );
            let prompted = std::cell::Cell::new(false);
            let result = dispatch_with_test_adapter(
                request(operation()),
                || true,
                || Ok(enabled()),
                || Ok(config.clone()),
                || Ok(client.clone_for_fixture()),
                |_, _| {
                    prompted.set(true);
                    Err("Dry-run requests must not prompt".into())
                },
                || Ok(None),
            )
            .unwrap();

            assert!(!prompted.get(), "dry_run requested approval");
            assert_eq!(result["outcome"], "validated");
            assert_eq!(result["receipt"]["valid"], true);
            server.join().unwrap();
            let requests = captured.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert!(requests[0].starts_with("POST /v2/spaces/space/objects?dry_run=true "));
            assert!(!requests[0].starts_with("POST /v2/spaces/space/objects "));
        }
    }
    #[test]
    fn widget_delete_never_ask_skips_anyblob_approval_in_isolated_fixture() {
        let operation = || {
            blobui_mcp::operation(
                "delete_widget",
                json!({"space_id":"space","widget_id":"widget"}),
            )
            .unwrap()
        };
        for access in ["none", "read", "readWrite"] {
            let result = dispatch_with_test_adapter(
                request(operation()),
                || true,
                || Ok(enabled()),
                || Ok(config(access, "fullAccess")),
                || {
                    Ok(crate::kanban_api::Client::with_connection(
                        "fixture-key",
                        "127.0.0.1",
                        1,
                    ))
                },
                |_, _| panic!("unauthorized widget deletion must not prompt"),
                || Ok(None),
            );
            assert!(result.unwrap_err().contains("Access denied"));
        }

        let (client, captured, server) = mock_recording(
            vec![
                (
                    "DELETE /v2/spaces/space/widgets/widget?dry_run=true ".into(),
                    json!({"valid":true}),
                ),
                (
                    "DELETE /v2/spaces/space/widgets/widget ".into(),
                    json!({"deleted":true}),
                ),
            ],
            None,
        );
        let result = dispatch_with_test_adapter(
            request(operation()),
            || true,
            || Ok(enabled()),
            || Ok(config("createDelete", "fullAccess")),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("Never Ask must not produce an Anyblob approval"),
            || Ok(None),
        )
        .unwrap();
        assert_eq!(result["outcome"], "confirmed");
        server.join().unwrap();
        let requests = captured.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].starts_with("DELETE /v2/spaces/space/widgets/widget?dry_run=true "));
        assert!(requests[1].starts_with("DELETE /v2/spaces/space/widgets/widget "));

        for approval in ["alwaysAsk", "approveForMe"] {
            let (client, captured, server) = mock_recording(
                vec![(
                    "DELETE /v2/spaces/space/widgets/widget?dry_run=true ".into(),
                    json!({"valid":true}),
                )],
                None,
            );
            let prompted = std::cell::Cell::new(false);
            let result = dispatch_with_test_adapter(
                request(operation()),
                || true,
                || Ok(enabled()),
                || Ok(config("createDelete", approval)),
                || Ok(client.clone_for_fixture()),
                |op, _| {
                    prompted.set(true);
                    assert_eq!(op.name(), "delete_widget");
                    Err("User denied widget deletion".into())
                },
                || Ok(None),
            );
            assert!(prompted.get(), "{approval} did not prompt: {result:?}");
            assert!(result.unwrap_err().contains("User denied widget deletion"));
            server.join().unwrap();
            let requests = captured.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert!(requests[0].contains("dry_run=true"));
        }
    }

    #[test]
    fn invalid_create_option_returns_guidance_without_approval_or_creation() {
        let body = json!({"type":"page","name":"fixture","properties":{"status":{"select":{"name":"Todo"}}}});
        let (client, captured, server) = mock_recording(
            vec![
                (
                    "GET /v2/spaces/space/properties?ids=full&limit=100&offset=0 ".into(),
                    json!({"data":[{"key":"status","name":"Status","format":"select"}],"has_more":false}),
                ),
                (
                    "POST /v2/spaces/space/objects?dry_run=true ".into(),
                    json!({"_fixture_status":400,"_fixture_request_body":body,"error":{"code":"validation_failed","message":"Request validation failed","issues":[{"path":"body.properties.status","message":"Option does not exist"}]}}),
                ),
                (
                    "GET /v2/spaces/space/properties?ids=full&limit=100&offset=0 ".into(),
                    json!({"data":[{"key":"status","name":"Status","format":"select"}],"has_more":false}),
                ),
                (
                    "GET /v2/spaces/space/properties/status/options?ids=full&limit=100&offset=0 "
                        .into(),
                    json!({"data":[{"name":"Open"},{"name":"Done"}],"has_more":false}),
                ),
            ],
            None,
        );
        let saved = config("createDelete", "alwaysAsk");
        let result = dispatch_with_test_adapter(
            request(
                blobui_mcp::operation("create_object", json!({"space_id":"space","body":body}))
                    .unwrap(),
            ),
            || true,
            || Ok(enabled()),
            || Ok(saved.clone()),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("Invalid create requests must fail before approval"),
            || Ok(None),
        );
        let error = result.unwrap_err();
        assert!(
            error.contains("Cannot create the object because Status has no option named \"Todo\""),
            "{error}"
        );
        assert!(
            error.contains("Available options for Status are \"Open\", \"Done\""),
            "{error}"
        );
        assert!(
            error.contains("create_missing_options=true")
                && error.contains("space-wide Create-Delete permission"),
            "{error}"
        );
        assert!(
            error.contains("Technical details:") && error.contains("validation_failed"),
            "{error}"
        );
        server.join().unwrap();
        let requests = captured.lock().unwrap();
        assert_eq!(requests.len(), 4);
        assert!(
            requests[0].starts_with("GET /v2/spaces/space/properties?ids=full&limit=100&offset=0 ")
        );
        assert!(requests[1].starts_with("POST /v2/spaces/space/objects?dry_run=true "));
        assert!(requests
            .iter()
            .all(|request| !request.starts_with("POST /v2/spaces/space/objects ")));
    }
    fn config(access: &str, approval: &str) -> crate::codex::Configuration {
        crate::codex::normalize(&json!({"spaces":{"space":{"access":access,"approval":approval}}}))
    }
    fn request(op: Operation) -> Request {
        Request {
            id: "fixture".into(),
            token: "a".repeat(64),
            thread_id: None,
            turn_started_at_unix_ms: None,
            request: op,
        }
    }
    fn request_in_chat(op: Operation, thread_id: &str) -> Request {
        Request {
            thread_id: Some(thread_id.into()),
            ..request(op)
        }
    }
    fn request_in_chat_at(op: Operation, thread_id: &str, turn_started_at_unix_ms: i64) -> Request {
        Request {
            turn_started_at_unix_ms: Some(turn_started_at_unix_ms),
            ..request_in_chat(op, thread_id)
        }
    }
    fn search() -> Operation {
        Operation::SearchObjects {
            space_id: "space".into(),
            query: "private fixture query".into(),
            limit: 20,
            offset: 7,
        }
    }
    #[cfg(test)]
    fn dispatch_with_test_adapter(
        request: Request,
        connected: impl Fn() -> bool,
        load_state: impl Fn() -> Result<Value, String>,
        load_config: impl Fn() -> Result<crate::codex::Configuration, String>,
        connect: impl Fn() -> Result<crate::kanban_api::Client, String>,
        approve: impl Fn(&Operation, &dyn Fn() -> Result<(), String>) -> Result<(), String>,
        _unused: impl Fn() -> Result<Option<()>, String>,
    ) -> Result<Value, String> {
        dispatch_with(request, connected, load_state, load_config, connect, approve)
    }
    fn enabled() -> Value {
        json!({"enabled":true,"verifier":digest(&"a".repeat(64))})
    }
    #[test]
    fn mention_metadata_stays_within_read_grants_and_never_authorizes_reads() {
        let config = crate::codex::normalize(
            &json!({"spaces":{"another-space":{"access":"read","approval":"alwaysAsk"}}}),
        );
        // 'denied' has no saved permission: it is never searched, so the fixture
        // only answers the permitted space's requests.
        let (client, server) = mock(
            vec![
                (
                    "GET /v2/spaces?ids=full&limit=100&offset=0 ".into(),
                    json!({"data":[{"id":"denied","name":"Private"},{"id":"another-space","name":"Work"}],"has_more":false}),
                ),
                (
                    "POST /v2/spaces/another-space/search?ids=full&limit=100&offset=0 ".into(),
                    json!({"_fixture_request_body":{},"data":[{"id":"object","name":"Visible metadata","markdown":"secret","properties":{"secret":true}}],"has_more":false}),
                ),
            ],
            None,
        );
        let result = dispatch_with_test_adapter(
            request(Operation::SearchMentions {
                query: String::new(),
            }),
            || true,
            || Ok(enabled()),
            || Ok(config.clone()),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("metadata search must not prompt"),
            || panic!("metadata search does not use identity"),
        )
        .unwrap();
        assert_eq!(result["items"].as_array().unwrap().len(), 1);
        assert_eq!(result["items"][0]["uri"], "anyblob://objects/another-space/object");
        assert!(!result.to_string().contains("secret"));
        server.join().unwrap();
        let read = Operation::ReadObject {
            space_id: "denied".into(),
            object_id: "object".into(),
        };
        assert!(dispatch_with_test_adapter(
            request(read),
            || true,
            || Ok(enabled()),
            || Ok(config.clone()),
            || panic!("denied reads must fail before connecting"),
            |_, _| panic!(),
            || Ok(None)
        )
        .is_err());
        for state in [
            json!({"enabled":false}),
            json!({"enabled":true,"verifier":"invalid"}),
        ] {
            assert!(dispatch_with_test_adapter(
                request(Operation::SearchMentions {
                    query: String::new()
                }),
                || true,
                || Ok(state.clone()),
                || Ok(config.clone()),
                || panic!("authentication first"),
                |_, _| panic!(),
                || panic!()
            )
            .is_err());
        }
    }
    fn mock(
        responses: Vec<(String, Value)>,
        revoke: Option<Arc<AtomicBool>>,
    ) -> (crate::kanban_api::Client, std::thread::JoinHandle<()>) {
        let (client, _, server) = mock_recording(responses, revoke);
        (client, server)
    }
    fn mock_recording(
        responses: Vec<(String, Value)>,
        revoke: Option<Arc<AtomicBool>>,
    ) -> (
        crate::kanban_api::Client,
        Arc<std::sync::Mutex<Vec<String>>>,
        std::thread::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = requests.clone();
        let server = std::thread::spawn(move || {
            for (expected, body) in responses {
                let deadline = Instant::now() + Duration::from_secs(10);
                let mut stream = loop {
                    match listener.accept() {
                        Ok((s, _)) => break s,
                        Err(_) if Instant::now() < deadline => {
                            std::thread::sleep(Duration::from_millis(5))
                        }
                        Err(e) => panic!("missing fixture request {expected}: {e}"),
                    }
                };
                // Accepted sockets inherit nonblocking mode on Windows.
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut data = Vec::new();
                let mut buffer = [0; 8192];
                loop {
                    let n = stream.read(&mut buffer).unwrap();
                    assert!(n > 0);
                    data.extend_from_slice(&buffer[..n]);
                    if let Some(end) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                        let header = String::from_utf8_lossy(&data[..end]);
                        let length = header
                            .lines()
                            .find_map(|l| {
                                l.strip_prefix("Content-Length: ")
                                    .and_then(|l| l.parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if data.len() >= end + 4 + length {
                            break;
                        }
                    }
                }
                let text = String::from_utf8(data).unwrap();
                captured.lock().unwrap().push(text.clone());
                assert!(text.starts_with(&expected), "{text}");
                assert!(expected.contains("/v2/"));
                if expected.starts_with("POST") {
                    let expected_body = body
                        .get("_fixture_request_body")
                        .cloned()
                        .unwrap_or(json!({"query":"private fixture query"}));
                    assert!(text.ends_with(&expected_body.to_string()));
                }
                if let Some(flag) = &revoke {
                    flag.store(true, Ordering::Release);
                }
                let status = body["_fixture_status"].as_u64().unwrap_or(200);
                let mut response = body;
                let etag_header = response["_fixture_etag_header"]
                    .as_str()
                    .map(|etag| format!("ETag: {etag}\r\n"))
                    .or_else(|| {
                        (expected.starts_with("GET /v2/spaces/")
                            && expected.contains("/objects/")
                            && !expected.contains("format=md"))
                        .then(|| "ETag: \"fixture-object-rev\"\r\n".into())
                    })
                    .unwrap_or_default();
                if let Some(fields) = response.as_object_mut() {
                    fields.remove("_fixture_status");
                    fields.remove("_fixture_request_body");
                    fields.remove("_fixture_etag_header");
                }
                let body = response.to_string();
                write!(stream,"HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\n{etag_header}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        (
            crate::kanban_api::Client::with_connection("fixture-api-key", "127.0.0.1", port),
            requests,
            server,
        )
    }
    #[test]
    fn allowed_v2_reads_and_attachment_references() {
        let (client, server) = mock(
            vec![
                (
                    "GET /v2/spaces?ids=full&limit=100&offset=0 ".into(),
                    json!({"data":[{"id":"space","name":"Work"}],"has_more":true}),
                ),
                (
                    "GET /v2/spaces?ids=full&limit=100&offset=1 ".into(),
                    json!({"data":[{"id":"denied","name":"Private"}],"has_more":false}),
                ),
                (
                    "POST /v2/spaces/space/search?ids=full&limit=20&offset=7 ".into(),
                    json!({"data":[{"id":"object","name":"Note","type":"page"}],"has_more":true,"total":50}),
                ),
                (
                    "GET /v2/spaces/space/objects/object?ids=full ".into(),
                    json!({"_fixture_etag_header":"\"object-rev-1\"","id":"object","type":"page","properties":{"name":"Note","link":["other-object"]},"blocks":[{"type":"file","id":"file-ref","target":"attachment"}]}),
                ),
                (
                    "GET /v2/spaces/space/objects/object?ids=full&format=md ".into(),
                    json!({"id":"object","markdown":"# Note\n[file](attachment)"}),
                ),
            ],
            None,
        );
        let config = config("read", "fullAccess");
        assert_eq!(
            guarded_read(&client, &config, &Operation::ListSpaces {}, None, &|| Ok(())).unwrap()
                ["spaces"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            guarded_read(&client, &config, &search(), None, &|| Ok(())).unwrap()["has_more"],
            true
        );
        let read = guarded_read(
            &client,
            &config,
            &Operation::ReadObject {
                space_id: "space".into(),
                object_id: "object".into(),
            },
            None,
            &|| Ok(()),
        )
        .unwrap();
        assert_eq!(read["name"], "Note");
        assert_eq!(read["etag"], "\"object-rev-1\"");
        assert_eq!(read["attachments"][0]["target"], "attachment");
        server.join().unwrap();
    }
    #[test]
    fn revocation_during_api_discards_data_and_malformed_results_fail() {
        let revoked = Arc::new(AtomicBool::new(false));
        let check = || {
            if revoked.load(Ordering::Acquire) {
                Err("revoked".into())
            } else {
                Ok(())
            }
        };
        let (client, server) = mock(
            vec![(
                "POST /v2/spaces/space/search?ids=full&limit=20&offset=7 ".into(),
                json!({"data":[{"id":"secret","name":"Never returned"}],"total":1,"has_more":false}),
            )],
            Some(revoked.clone()),
        );
        assert!(guarded_read(&client, &config("read", "fullAccess"), &search(), None, &check).is_err());
        server.join().unwrap();
        let (client, server) = mock(
            vec![(
                "POST /v2/spaces/space/search?ids=full&limit=20&offset=7 ".into(),
                json!({"data":[{"id":"secret"}]}),
            )],
            None,
        );
        assert!(guarded_read(
            &client,
            &config("read", "fullAccess"),
            &search(),
            None,
            &|| Ok(())
        )
        .is_err());
        server.join().unwrap();
    }
    #[test]
    fn missing_objects_and_unavailable_anytype_return_no_data() {
        let (client, server) = mock(
            vec![(
                "GET /v2/spaces/space/objects/missing?ids=full ".into(),
                json!({"_fixture_status":404,"message":"sensitive raw failure"}),
            )],
            None,
        );
        let error = guarded_read(
            &client,
            &config("read", "fullAccess"),
            &Operation::ReadObject {
                space_id: "space".into(),
                object_id: "missing".into(),
            },
            None,
            &|| Ok(()),
        )
        .unwrap_err();
        assert!(!error.contains("sensitive raw failure"));
        server.join().unwrap();
        let client = crate::kanban_api::Client::with_connection("fixture-key", "127.0.0.1", 0);
        assert!(guarded_read(
            &client,
            &config("read", "fullAccess"),
            &search(),
            None,
            &|| Ok(())
        )
        .is_err());
    }
    #[test]
    fn saved_permissions_and_approval_rechecks() {
        let saved = Mutex::new(config("none", "alwaysAsk"));
        let _unsaved = config("read", "fullAccess");
        assert!(dispatch_with(
            request(search()),
            || true,
            || Ok(enabled()),
            || Ok(saved.lock().unwrap().clone()),
            || panic!("must not connect"),
            |_, _| panic!("must not prompt")
        )
        .is_err());
        for access in ["read", "readWrite"] {
            for approval in ["alwaysAsk", "approveForMe", "fullAccess"] {
                *saved.lock().unwrap() = config(access, approval);
                let asked = AtomicBool::new(false);
                let result = dispatch_with(
                    request(search()),
                    || true,
                    || Ok(enabled()),
                    || Ok(saved.lock().unwrap().clone()),
                    || Err("fixture unavailable".into()),
                    |_, check| {
                        asked.store(true, Ordering::Release);
                        check()
                    },
                );
                assert!(result.is_err());
                // Listing and reading tools bypass Always Ask.
                assert!(!asked.load(Ordering::Acquire));
            }
        }
        // Reads skip approval, so a permission revoked mid-request still aborts
        // through the saved-configuration recheck before connecting.
        let loads = AtomicUsize::new(0);
        assert!(dispatch_with(
            request(search()),
            || true,
            || Ok(enabled()),
            || {
                Ok(if loads.fetch_add(1, Ordering::AcqRel) == 0 {
                    config("read", "alwaysAsk")
                } else {
                    config("none", "alwaysAsk")
                })
            },
            || panic!("revoked read must not connect"),
            |_, _| panic!("reads bypass approval")
        )
        .is_err());
        assert!(dispatch_with(
            request(search()),
            || true,
            || Ok(json!({"enabled":false})),
            || panic!(),
            || panic!(),
            |_, _| panic!()
        )
        .is_err());
        assert!(dispatch_with(
            request(search()),
            || true,
            || Ok(json!({"enabled":true,"verifier":digest(&"b".repeat(64))})),
            || panic!(),
            || panic!(),
            |_, _| panic!()
        )
        .is_err());
    }
    #[test]
    fn token_rotation_and_disconnect_abort_reads_without_approval() {
        for rotate in [true, false] {
            let loads = AtomicUsize::new(0);
            let pings = AtomicUsize::new(0);
            assert!(dispatch_with(
                request(search()),
                || pings.fetch_add(1, Ordering::AcqRel) == 0 || rotate,
                || {
                    loads.fetch_add(1, Ordering::AcqRel);
                    Ok(if rotate && loads.load(Ordering::Acquire) > 1 {
                        json!({"enabled":true,"verifier":digest(&"b".repeat(64))})
                    } else {
                        enabled()
                    })
                },
                || Ok(config("read", "alwaysAsk")),
                || panic!("must not connect"),
                |_, _| panic!("reads bypass approval")
            )
            .is_err());
        }
    }
    #[test]
    fn agents_guide_normalization_and_guide_unlocking_are_per_space() {
        assert!(guide_object(&json!({"id":"g","name":"agents guide","type":"page"})));
        assert!(guide_object(&json!({"id":"g","name":" AGENTS  Guide ","type":"page"})));
        assert!(guide_object(&json!({"id":"g","name":"AgentsGuide","type":"note"})));
        for row in [
            json!({"id":"g","name":"agents guide","type":"collection"}),
            json!({"id":"g","name":"agents guide","type":"query"}),
            json!({"id":"g","name":"agents guide","type":"set"}),
            json!({"id":"g","name":"agents guide","layout":"collection"}),
            json!({"id":"g","name":"agent guide","type":"page"}),
            json!({"id":"g","name":"agents guide 2","type":"page"}),
            json!({"id":"","name":"agents guide","type":"page"}),
        ] {
            assert!(!guide_object(&row), "{row}");
        }
        let config = crate::codex::normalize(&json!({"spaces":{
            "gate-space":{"access":"read","approval":"alwaysAsk"},
            "gate-other":{"access":"read","approval":"alwaysAsk"}
        }}));
        let state = || Ok(json!({"enabled":true,"verifier":digest(&"a".repeat(64)),"agentsGuide":true}));
        for request in [
            request(Operation::ReadGuide { space_id: Some("gate-space".into()) }),
            request_in_chat(Operation::ReadGuide { space_id: Some("gate-space".into()) }, "../escape"),
        ] {
            let error = dispatch_with(
                request,
                || true,
                state,
                || Ok(config.clone()),
                || panic!("identityless guide requests must not connect"),
                |_, _| panic!("identityless guide requests must not prompt"),
            )
            .unwrap_err();
            assert!(error.contains("chat identity"), "{error}");
        }
        // Every space tool except list_spaces, read_guide and search_mentions is locked first.
        for op in [
            Operation::SearchObjects {
                space_id: "gate-space".into(),
                query: "q".into(),
                limit: 20,
                offset: 0,
            },
            Operation::ReadObject {
                space_id: "gate-space".into(),
                object_id: "object".into(),
            },
        ] {
            let error = dispatch_with(
                request_in_chat(op, "guide-chat-a"),
                || true,
                state,
                || Ok(config.clone()),
                || panic!("locked space must not connect"),
                |_, _| panic!("the guide gate precedes approval"),
            )
            .unwrap_err();
            assert!(error.contains("read_guide"), "{error}");
        }
        // search_mentions returns identity metadata only and composers cannot call
        // read_guide first, so it stays usable while every space is still locked.
        let (client, server) = mock(
            vec![
                (
                    "GET /v2/spaces?ids=full&limit=100&offset=0 ".into(),
                    json!({"data":[{"id":"gate-space","name":"Gate"}],"has_more":false}),
                ),
                (
                    "POST /v2/spaces/gate-space/search?ids=full&limit=100&offset=0 ".into(),
                    json!({"_fixture_request_body":{},"data":[{"id":"note","name":"Gate note"}],"has_more":false}),
                ),
            ],
            None,
        );
        let result = dispatch_with(
            request(Operation::SearchMentions {
                query: "gate".into(),
            }),
            || true,
            state,
            || Ok(config.clone()),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("metadata search must not prompt"),
        )
        .unwrap();
        assert_eq!(result["items"][0]["uri"], "anyblob://objects/gate-space/note");
        server.join().unwrap();
        let (client, server) = mock(
            vec![(
                "GET /v2/spaces?ids=full&limit=100&offset=0 ".into(),
                json!({"data":[{"id":"gate-space","name":"Gate"}],"has_more":false}),
            )],
            None,
        );
        let result = dispatch_with(
            request(Operation::ListSpaces {}),
            || true,
            state,
            || Ok(config.clone()),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("list_spaces bypasses approval"),
        )
        .unwrap();
        assert_eq!(result["spaces"][0]["id"], "gate-space");
        server.join().unwrap();
        let (client, server) = mock(
            vec![
                (
                    "POST /v2/spaces/gate-space/search?ids=full&limit=100&offset=0 ".into(),
                    json!({"_fixture_request_body":{},"data":[
                        {"id":"guide-1","name":"Agents Guide","type":"page"},
                        {"id":"guide-2","name":"agentsguide","type":"note"},
                        {"id":"other","name":"Unrelated","type":"page"},
                        {"id":"collection","name":"agents guide","type":"collection"},
                        {"id":"query","name":"agents guide","type":"query"}
                    ],"has_more":false,"total":5}),
                ),
                (
                    "GET /v2/spaces/gate-space/objects/guide-1?ids=full&format=md ".into(),
                    json!({"id":"guide-1","markdown":"# Rules\nNever delete."}),
                ),
                (
                    "GET /v2/spaces/gate-space/objects/guide-2?ids=full&format=md ".into(),
                    json!({"id":"guide-2","markdown":"# More rules"}),
                ),
            ],
            None,
        );
        let result = dispatch_with(
            request_in_chat(Operation::ReadGuide {
                space_id: Some("gate-space".into()),
            }, "guide-chat-a"),
            || true,
            state,
            || Ok(config.clone()),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("read_guide bypasses approval"),
        )
        .unwrap();
        assert_eq!(result["guides"].as_array().unwrap().len(), 2);
        assert_eq!(result["guides"][0]["id"], "guide-1");
        assert_eq!(result["guides"][0]["markdown"], "# Rules\nNever delete.");
        server.join().unwrap();
        // The unlock is per chat and per space. Another chat remains locked for
        // the same space even though this chat can use it now.
        let error = dispatch_with(
            request_in_chat(Operation::SearchObjects {
                space_id: "gate-space".into(),
                query: "q".into(),
                limit: 20,
                offset: 0,
            }, "guide-chat-b"),
            || true,
            state,
            || Ok(config.clone()),
            || panic!("another chat must not inherit the guide unlock"),
            |_, _| panic!("the guide gate precedes approval"),
        )
        .unwrap_err();
        assert!(error.contains("gate-space") && error.contains("this chat"), "{error}");
        let (client, server) = mock(
            vec![(
                "POST /v2/spaces/gate-space/search?ids=full&limit=20&offset=0 ".into(),
                json!({"_fixture_request_body":{"query":"q"},"data":[{"id":"n","name":"Note","type":"page"}],"has_more":false,"total":1}),
            )],
            None,
        );
        let result = dispatch_with(
            request_in_chat(Operation::SearchObjects {
                space_id: "gate-space".into(),
                query: "q".into(),
                limit: 20,
                offset: 0,
            }, "guide-chat-a"),
            || true,
            state,
            || Ok(config.clone()),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("reads bypass approval"),
        )
        .unwrap();
        assert_eq!(result["objects"][0]["id"], "n");
        server.join().unwrap();
        let error = dispatch_with(
            request_in_chat(Operation::SearchObjects {
                space_id: "gate-other".into(),
                query: "q".into(),
                limit: 20,
                offset: 0,
            }, "guide-chat-a"),
            || true,
            state,
            || Ok(config.clone()),
            || panic!("a different space stays locked"),
            |_, _| panic!("the guide gate precedes approval"),
        )
        .unwrap_err();
        assert!(error.contains("gate-other") && error.contains("read_guide"), "{error}");
    }
    #[test]
    fn agents_guide_freshness_follows_chat_activity_and_isolated_re_reads() {
        const HOUR_MS: i64 = 60 * 60 * 1000;
        const DAY_MS: i64 = 24 * HOUR_MS;
        let start = 1_700_000_000_000i64;
        let activity = start + 12 * HOUR_MS;
        let extension_check = activity + DAY_MS - 1;
        let boundary = extension_check + DAY_MS;
        let chat_a = "freshness-guide-chat-a";
        let chat_b = "freshness-guide-chat-b";
        let space = "freshness-space";
        let config = crate::codex::normalize(&json!({"spaces":{
            "freshness-space":{"access":"read","approval":"alwaysAsk"}
        }}));
        let state = || Ok(json!({"enabled":true,"verifier":digest(&"a".repeat(64)),"agentsGuide":true}));
        let read_guide = || Operation::ReadGuide {
            space_id: Some(space.into()),
        };
        let search_objects = || Operation::SearchObjects {
            space_id: space.into(),
            query: "fresh".into(),
            limit: 20,
            offset: 0,
        };
        let guide_page = json!({"_fixture_request_body":{},"data":[
            {"id":"fresh-guide","name":"Agents Guide","type":"page"}
        ],"has_more":false,"total":1});
        let guide_markdown = json!({"id":"fresh-guide","markdown":"# Fixture rules"});
        let search_page = json!({"_fixture_request_body":{"query":"fresh"},"data":[{"id":"fresh-note","name":"Fresh note","type":"page"}],"has_more":false,"total":1});
        let (client, server) = mock(
            vec![
                (
                    "POST /v2/spaces/freshness-space/search?ids=full&limit=100&offset=0 ".into(),
                    guide_page.clone(),
                ),
                (
                    "GET /v2/spaces/freshness-space/objects/fresh-guide?ids=full&format=md ".into(),
                    guide_markdown.clone(),
                ),
                (
                    "POST /v2/spaces/freshness-space/search?ids=full&limit=20&offset=0 ".into(),
                    search_page.clone(),
                ),
                (
                    "POST /v2/spaces/freshness-space/search?ids=full&limit=20&offset=0 ".into(),
                    search_page.clone(),
                ),
                (
                    "POST /v2/spaces/freshness-space/search?ids=full&limit=100&offset=0 ".into(),
                    guide_page.clone(),
                ),
                (
                    "GET /v2/spaces/freshness-space/objects/fresh-guide?ids=full&format=md ".into(),
                    guide_markdown.clone(),
                ),
                (
                    "POST /v2/spaces/freshness-space/search?ids=full&limit=20&offset=0 ".into(),
                    search_page.clone(),
                ),
                (
                    "POST /v2/spaces/freshness-space/search?ids=full&limit=100&offset=0 ".into(),
                    guide_page,
                ),
                (
                    "GET /v2/spaces/freshness-space/objects/fresh-guide?ids=full&format=md ".into(),
                    guide_markdown,
                ),
                (
                    "POST /v2/spaces/freshness-space/search?ids=full&limit=20&offset=0 ".into(),
                    search_page,
                ),
            ],
            None,
        );
        let dispatch = |request: Request, connect: &dyn Fn() -> Result<crate::kanban_api::Client, String>| {
            dispatch_with(
                request,
                || true,
                state,
                || Ok(config.clone()),
                connect,
                |_, _| panic!("guide freshness reads bypass approval"),
            )
        };
        dispatch(
            request_in_chat_at(read_guide(), chat_a, start),
            &|| Ok(client.clone_for_fixture()),
        )
        .unwrap();
        dispatch(
            request_in_chat_at(search_objects(), chat_a, activity),
            &|| Ok(client.clone_for_fixture()),
        )
        .unwrap();
        dispatch(
            request_in_chat_at(search_objects(), chat_a, extension_check),
            &|| Ok(client.clone_for_fixture()),
        )
        .unwrap();
        dispatch(
            request_in_chat_at(read_guide(), chat_b, start + 48 * HOUR_MS),
            &|| Ok(client.clone_for_fixture()),
        )
        .unwrap();
        let error = dispatch(
            request_in_chat_at(search_objects(), chat_a, boundary),
            &|| panic!("expired guide access must not connect"),
        )
        .unwrap_err();
        assert!(error.contains("read again") && error.contains("24 hours"), "{error}");
        let result = dispatch(
            request_in_chat_at(search_objects(), chat_b, boundary),
            &|| Ok(client.clone_for_fixture()),
        )
        .unwrap();
        assert_eq!(result["objects"][0]["id"], "fresh-note");
        let result = dispatch(
            request_in_chat_at(read_guide(), chat_a, boundary),
            &|| Ok(client.clone_for_fixture()),
        )
        .unwrap();
        assert_eq!(result["guides"][0]["id"], "fresh-guide");
        let result = dispatch(
            request_in_chat_at(search_objects(), chat_a, boundary + 1),
            &|| Ok(client.clone_for_fixture()),
        )
        .unwrap();
        assert_eq!(result["objects"][0]["id"], "fresh-note");
        server.join().unwrap();
    }
    #[test]
    fn agents_guide_disabled_or_empty_spaces_report_errors_and_unlock() {
        let config = crate::codex::normalize(&json!({"spaces":{
            "gate-empty":{"access":"read","approval":"alwaysAsk"}
        }}));
        let guide_state = || {
            Ok(json!({"enabled":true,"verifier":digest(&"a".repeat(64)),"agentsGuide":true}))
        };
        // Disabled setting blocks read_guide itself.
        let error = dispatch_with(
            request(Operation::ReadGuide { space_id: None }),
            || true,
            || Ok(enabled()),
            || Ok(config.clone()),
            || panic!("disabled read_guide must not connect"),
            |_, _| panic!("disabled read_guide must not prompt"),
        )
        .unwrap_err();
        assert!(error.contains("disabled"), "{error}");
        // A space without guides errors but still unlocks its tools.
        let (client, server) = mock(
            vec![(
                "POST /v2/spaces/gate-empty/search?ids=full&limit=100&offset=0 ".into(),
                json!({"_fixture_request_body":{},"data":[{"id":"n","name":"Note","type":"page"}],"has_more":false,"total":1}),
            )],
            None,
        );
        let error = dispatch_with(
            request_in_chat(Operation::ReadGuide {
                space_id: Some("gate-empty".into()),
            }, "empty-guide-chat"),
            || true,
            guide_state,
            || Ok(config.clone()),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("read_guide bypasses approval"),
        )
        .unwrap_err();
        assert!(error.contains("No 'agents guide'"), "{error}");
        server.join().unwrap();
        let (client, server) = mock(
            vec![(
                "POST /v2/spaces/gate-empty/search?ids=full&limit=20&offset=0 ".into(),
                json!({"_fixture_request_body":{"query":"q"},"data":[{"id":"n","name":"Note","type":"page"}],"has_more":false,"total":1}),
            )],
            None,
        );
        let result = dispatch_with(
            request_in_chat(Operation::SearchObjects {
                space_id: "gate-empty".into(),
                query: "q".into(),
                limit: 20,
                offset: 0,
            }, "empty-guide-chat"),
            || true,
            guide_state,
            || Ok(config.clone()),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("reads bypass approval"),
        )
        .unwrap();
        assert_eq!(result["objects"][0]["id"], "n");
        server.join().unwrap();
        let error = dispatch_with(
            request_in_chat(Operation::SearchObjects {
                space_id: "gate-empty".into(),
                query: "q".into(),
                limit: 20,
                offset: 0,
            }, "other-empty-guide-chat"),
            || true,
            guide_state,
            || Ok(config.clone()),
            || panic!("another chat must not inherit the empty-guide unlock"),
            |_, _| panic!("the guide gate precedes approval"),
        )
        .unwrap_err();
        assert!(error.contains("gate-empty") && error.contains("this chat"), "{error}");
        // read_guide without a space scans every permitted space.
        let config = crate::codex::normalize(&json!({"spaces":{
            "gate-all":{"access":"read","approval":"alwaysAsk"},
            "gate-denied":{"access":"none","approval":"alwaysAsk"}
        }}));
        let (client, server) = mock(
            vec![
                (
                    "POST /v2/spaces/gate-all/search?ids=full&limit=100&offset=0 ".into(),
                    json!({"_fixture_request_body":{},"data":[{"id":"g","name":"Agents Guide","type":"page"}],"has_more":false,"total":1}),
                ),
                (
                    "GET /v2/spaces/gate-all/objects/g?ids=full&format=md ".into(),
                    json!({"id":"g","markdown":"# All spaces"}),
                ),
            ],
            None,
        );
        let result = dispatch_with(
            request_in_chat(Operation::ReadGuide { space_id: None }, "all-guide-chat"),
            || true,
            guide_state,
            || Ok(config.clone()),
            || Ok(client.clone_for_fixture()),
            |_, _| panic!("read_guide bypasses approval"),
        )
        .unwrap();
        assert_eq!(result["spaces"].as_array().unwrap().len(), 1);
        assert_eq!(result["spaces"][0]["space_id"], "gate-all");
        server.join().unwrap();
    }
    #[test]
    fn permissions_and_tokens_fail_closed() {
        for access in ["none", "read", "readWrite", "createDelete"] {
            for approval in ["alwaysAsk", "approveForMe", "fullAccess"] {
                let config = crate::codex::normalize(
                    &json!({"spaces":{"space":{"access":access,"approval":approval,"filesEnabled":true}}}),
                );
                assert_eq!(
                    readable(&config, "space"),
                    ["read", "readWrite", "createDelete"].contains(&access)
                );
                let error = allowed(
                    &config,
                    &Operation::ReadObject {
                        space_id: "other".into(),
                        object_id: "known-id".into()
                    }
                )
                .unwrap_err();
                assert!(error.contains("space 'other'"));
                assert!(error.contains("Read Only, Read-Write, or Create-Delete"));
            }
        }
        let token = "a".repeat(64);
        let state = json!({"enabled":true,"verifier":digest(&token)});
        assert!(authenticate(&state, &token).is_ok());
        assert!(authenticate(&state, &"b".repeat(64)).is_err());
        assert!(authenticate(&json!({"enabled":false}), &token).is_err());
    }
    #[test]
    fn approval_is_bound_and_cancellable() {
        assert!(approve_with(|| Ok(()), Duration::ZERO, || Some(true)).is_ok());
        assert!(approve_with(|| Ok(()), Duration::ZERO, || Some(false)).is_err());
        assert!(approve_with(|| Ok(()), Duration::ZERO, || None).is_err());
        for reason in ["cancelled", "revoked", "disconnected", "dismissed"] {
            assert!(
                approve_with(|| Err(reason.into()), Duration::from_secs(1), || Some(true)).is_err()
            );
        }
    }
}

#[cfg(all(test, windows))]
mod credential_tests {
    use super::*;
    #[test]
    fn lifecycle_migration_encryption_and_rollback() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../.test-run")
            .join(format!(
                "credential-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
        std::fs::create_dir_all(&root).unwrap();
        let state_path = root.join("state.json");
        let secret = root.join("bridge.dpapi");
        // Existing enabled installs cannot recover the old token from its verifier.
        let old = "a".repeat(64);
        std::fs::write(
            &state_path,
            json!({"enabled":true,"verifier":digest(&old),"remoteAccess":{"enabled":true}}).to_string(),
        )
        .unwrap();
        assert!(migrate_at(&state_path, &secret).unwrap());
        let token = blobui_mcp::credential::read_at(&secret).unwrap();
        assert_ne!(token, old);
        let value = crate::read_json_file(&state_path).unwrap();
        authenticate(&value, &token).unwrap();
        assert!(value.get("remoteAccess").is_none());
        let mut value = value;
        value["remoteAccess"] = json!({"enabled":true});
        std::fs::write(&state_path, value.to_string()).unwrap();
        assert!(migrate_at(&state_path, &secret).unwrap());
        let value = crate::read_json_file(&state_path).unwrap();
        assert!(value.get("remoteAccess").is_none());
        assert_eq!(blobui_mcp::credential::read_at(&secret).unwrap(), token);
        assert!(authenticate(&value, &old).is_err());
        assert!(!std::fs::read(&secret)
            .unwrap()
            .windows(64)
            .any(|v| v == token.as_bytes()));
        // The credential must have one protected owner-only access rule.
        unsafe {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::{
                Foundation::LocalFree,
                Security::{
                    Authorization::ConvertSecurityDescriptorToStringSecurityDescriptorW,
                    GetFileSecurityW, DACL_SECURITY_INFORMATION,
                },
            };
            let name = secret
                .as_os_str()
                .encode_wide()
                .chain(Some(0))
                .collect::<Vec<_>>();
            let mut size = 0;
            GetFileSecurityW(
                name.as_ptr(),
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                0,
                &mut size,
            );
            let mut descriptor = vec![0u8; size as usize];
            assert_ne!(
                GetFileSecurityW(
                    name.as_ptr(),
                    DACL_SECURITY_INFORMATION,
                    descriptor.as_mut_ptr().cast(),
                    size,
                    &mut size
                ),
                0
            );
            let mut text = std::ptr::null_mut();
            assert_ne!(
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor.as_mut_ptr().cast(),
                    1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    std::ptr::null_mut()
                ),
                0
            );
            let mut len = 0;
            while *text.add(len) != 0 {
                len += 1;
            }
            let acl = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
            LocalFree(text.cast());
            assert!(acl.contains("D:P"), "credential DACL was not protected: {acl}");
            assert!(acl.contains("(A;;FA;;;OW)"));
            assert_eq!(acl.matches('(').count(), 1);
        }
        let saved_secret = std::fs::read(&secret).unwrap();
        let saved_state = std::fs::read(&state_path).unwrap();
        assert!(migrate_at(&state_path, &secret).unwrap());
        assert_eq!(blobui_mcp::credential::read_at(&secret).unwrap(), token);
        for failed in [&secret, &state_path] {
            crate::storage::FAIL_AFTER_REPLACE.with(|v| *v.borrow_mut() = Some(failed.clone()));
            assert!(configure_at(&state_path, &secret, true).is_err());
            assert_eq!(std::fs::read(&secret).unwrap(), saved_secret);
            assert_eq!(std::fs::read(&state_path).unwrap(), saved_state);
        }
        configure_at(&state_path, &secret, false).unwrap();
        assert!(!secret.exists());
        assert!(authenticate(&crate::read_json_file(&state_path).unwrap(), &token).is_err());
        configure_at(&state_path, &secret, true).unwrap();
        assert_ne!(blobui_mcp::credential::read_at(&secret).unwrap(), token);
        std::fs::write(&secret, b"corrupted credential").unwrap();
        assert!(migrate_at(&state_path, &secret).unwrap());
        authenticate(
            &crate::read_json_file(&state_path).unwrap(),
            &blobui_mcp::credential::read_at(&secret).unwrap(),
        )
        .unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
#[path = "anyblob_live.rs"]
mod live_tests;
