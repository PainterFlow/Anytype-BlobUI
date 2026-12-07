use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DIRECTION_BOTH: &str = "both";
pub const DIRECTION_BROWSER_TO_ANYTYPE: &str = "browserToAnytype";
pub const DIRECTION_ANYTYPE_TO_BROWSER: &str = "anytypeToBrowser";
const STATE_VERSION: u64 = 1;
const MAX_BOOKMARKS: usize = 5000;
const MAX_TITLE_CHARS: usize = 4096;
const MAX_URL_CHARS: usize = 4096;
const MAX_WARNINGS: usize = 20;
const WARNING_TTL_SECONDS: u64 = 15 * 60;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BookmarkCopy {
    pub title: String,
    pub url: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BookmarkRecord {
    pub id: String,
    pub title: String,
    pub url: String,
    pub normalized_url: String,
}

impl BookmarkRecord {
    fn copy(&self) -> BookmarkCopy {
        BookmarkCopy { title: self.title.clone(), url: self.url.clone() }
    }
}

#[derive(Clone, Debug, Default)]
pub struct SyncEntry {
    pub key: String,
    pub browser_id: Option<String>,
    pub anytype_id: Option<String>,
    pub browser: Option<BookmarkCopy>,
    pub anytype: Option<BookmarkCopy>,
}

#[derive(Clone, Debug)]
pub struct BrowserMutation {
    pub key: String,
    pub operation: String,
    pub browser_id: Option<String>,
    pub title: String,
    pub url: String,
}

#[derive(Clone, Debug)]
pub struct AnytypeMutation {
    pub key: String,
    pub object_id: Option<String>,
    pub title: String,
    pub url: String,
}

#[derive(Default)]
pub struct SyncState {
    pub entries: Vec<SyncEntry>,
    pub pending_browser: Vec<BrowserMutation>,
    pub warnings: Vec<Value>,
    pub tombstones: Vec<String>,
}

pub struct SyncPlan {
    pub state: SyncState,
    pub anytype_creates: Vec<AnytypeMutation>,
    pub anytype_updates: Vec<AnytypeMutation>,
    pub browser_mutations: Vec<BrowserMutation>,
}

pub fn valid_direction(value: &str) -> bool {
    matches!(value, DIRECTION_BOTH | DIRECTION_BROWSER_TO_ANYTYPE | DIRECTION_ANYTYPE_TO_BROWSER)
}

pub fn writes_anytype(direction: &str) -> bool {
    matches!(direction, DIRECTION_BOTH | DIRECTION_BROWSER_TO_ANYTYPE)
}

pub fn writes_browser(direction: &str) -> bool {
    matches!(direction, DIRECTION_BOTH | DIRECTION_ANYTYPE_TO_BROWSER)
}

fn state_path(settings_root: &Path) -> PathBuf {
    settings_root.join("Settings").join("blob-pages").join("bookmark-sync-state.json")
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0)
}

fn copy_json(copy: &BookmarkCopy) -> Value {
    json!({"title":copy.title,"url":copy.url})
}

fn read_copy(value: Option<&Value>) -> Option<BookmarkCopy> {
    let object = value?.as_object()?;
    let title = object.get("title")?.as_str()?.to_string();
    let url = object.get("url")?.as_str()?.to_string();
    Some(BookmarkCopy { title, url })
}

fn mutation_json(mutation: &BrowserMutation) -> Value {
    json!({
        "key": mutation.key,
        "operation": mutation.operation,
        "browserId": mutation.browser_id,
        "title": mutation.title,
        "url": mutation.url,
    })
}

fn read_mutation(value: &Value) -> Option<BrowserMutation> {
    let object = value.as_object()?;
    Some(BrowserMutation {
        key: object.get("key")?.as_str()?.to_string(),
        operation: object.get("operation")?.as_str()?.to_string(),
        browser_id: object.get("browserId").and_then(Value::as_str).map(str::to_string),
        title: object.get("title")?.as_str()?.to_string(),
        url: object.get("url")?.as_str()?.to_string(),
    })
}

fn entry_json(entry: &SyncEntry) -> Value {
    json!({
        "key": entry.key,
        "browserId": entry.browser_id,
        "anytypeId": entry.anytype_id,
        "browser": entry.browser.as_ref().map(copy_json),
        "anytype": entry.anytype.as_ref().map(copy_json),
    })
}

fn read_entry(value: &Value) -> Option<SyncEntry> {
    let object = value.as_object()?;
    Some(SyncEntry {
        key: object.get("key")?.as_str()?.to_string(),
        browser_id: object.get("browserId").and_then(Value::as_str).map(str::to_string),
        anytype_id: object.get("anytypeId").and_then(Value::as_str).map(str::to_string),
        browser: read_copy(object.get("browser")),
        anytype: read_copy(object.get("anytype")),
    })
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not prepare {}: {error}", parent.display()))?;
    }
    crate::reject_reparse_component(path)?;
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|_| "Could not encode bookmark sync state.".to_string())?;
    bytes.push(b'\n');
    crate::storage::write_atomic(path, &bytes)
}

pub fn load_state(settings_root: &Path) -> SyncState {
    let path = state_path(settings_root);
    let Ok(bytes) = fs::read(&path) else { return SyncState::default(); };
    let Ok(value) = serde_json::from_slice::<Value>(bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes)) else {
        return SyncState::default();
    };
    let entries = value.get("entries").and_then(Value::as_array).into_iter().flatten()
        .filter_map(read_entry).collect();
    let pending_browser = value.get("pendingBrowser").and_then(Value::as_array).into_iter().flatten()
        .filter_map(read_mutation).collect();
    let warning_cutoff = now().saturating_sub(WARNING_TTL_SECONDS);
    let warnings = value.get("warnings").and_then(Value::as_array).cloned().unwrap_or_default()
        .into_iter().filter(|warning| {
            warning.get("message").and_then(Value::as_str).is_some()
                && warning.get("at").and_then(Value::as_u64).is_some_and(|at| at >= warning_cutoff)
        }).collect();
    let tombstones = value.get("tombstones").and_then(Value::as_array).into_iter().flatten()
        .filter_map(Value::as_str).map(str::to_string).collect();
    SyncState { entries, pending_browser, warnings, tombstones }
}

pub fn save_state(settings_root: &Path, state: &SyncState) -> Result<(), String> {
    let value = json!({
        "formatVersion": STATE_VERSION,
        "entries": state.entries.iter().map(entry_json).collect::<Vec<_>>(),
        "pendingBrowser": state.pending_browser.iter().map(mutation_json).collect::<Vec<_>>(),
        "warnings": state.warnings,
        "tombstones": state.tombstones,
    });
    write_json(&state_path(settings_root), &value)
}

pub fn record_warning(state: &mut SyncState, message: impl Into<String>) {
    let message = message.into();
    if message.trim().is_empty() { return; }
    let at = now();
    if let Some(existing) = state.warnings.iter_mut().find(|warning| warning.get("message").and_then(Value::as_str) == Some(message.as_str())) {
        existing["at"] = json!(at);
        existing["level"] = json!("warning");
        return;
    }
    state.warnings.push(json!({"level":"warning","message":message,"at":at}));
    if state.warnings.len() > MAX_WARNINGS {
        let excess = state.warnings.len() - MAX_WARNINGS;
        state.warnings.drain(0..excess);
    }
}

pub fn normalize_url(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_URL_CHARS || trimmed.chars().any(char::is_control) { return None; }
    let parsed = url::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty() || parsed.password().is_some() { return None; }
    Some(parsed.to_string())
}

fn normalized_input_url(value: &str) -> Option<String> {
    normalize_url(value).map(|url| url.trim_end_matches('/').to_string())
}

pub fn browser_records(value: &Value) -> Result<Vec<BookmarkRecord>, String> {
    let rows = value.as_array().ok_or("The browser bookmark snapshot must be an array.")?;
    if rows.len() > MAX_BOOKMARKS { return Err("The browser bookmark snapshot is too large.".into()); }
    let mut records = Vec::new();
    for row in rows {
        let Some(object) = row.as_object() else { continue; };
        let Some(id) = object.get("id").and_then(Value::as_str).filter(|id| !id.is_empty() && id.len() <= 512) else { continue; };
        let Some(url) = object.get("url").and_then(Value::as_str).and_then(normalize_url) else { continue; };
        let title = object.get("title").and_then(Value::as_str).unwrap_or("").trim();
        let title = if title.is_empty() { url.as_str() } else { title };
        if title.len() > MAX_TITLE_CHARS || title.chars().any(char::is_control) { continue; }
        let Some(normalized_url) = normalized_input_url(&url) else { continue; };
        records.push(BookmarkRecord { id: id.to_string(), title: title.to_string(), url, normalized_url });
    }
    Ok(records)
}

pub fn key_for_url(normalized_url: &str) -> String {
    let digest = Sha256::digest(normalized_url.as_bytes());
    format!("url-{}", digest.iter().take(12).map(|byte| format!("{byte:02x}")).collect::<String>())
}

fn unique_records(records: &[BookmarkRecord]) -> Vec<BookmarkRecord> {
    let mut seen = BTreeSet::new();
    let mut output = Vec::new();
    for record in records {
        if seen.insert(record.normalized_url.clone()) { output.push(record.clone()); }
    }
    output
}

fn desired_copy(direction: &str, browser: &BookmarkCopy, anytype: &BookmarkCopy, browser_snapshot: Option<&BookmarkCopy>, anytype_snapshot: Option<&BookmarkCopy>) -> BookmarkCopy {
    if browser == anytype { return browser.clone(); }
    match direction {
        DIRECTION_ANYTYPE_TO_BROWSER => anytype.clone(),
        DIRECTION_BROWSER_TO_ANYTYPE => browser.clone(),
        _ => {
            let browser_changed = browser_snapshot.is_some_and(|snapshot| snapshot != browser);
            let anytype_changed = anytype_snapshot.is_some_and(|snapshot| snapshot != anytype);
            if anytype_changed && !browser_changed { anytype.clone() } else { browser.clone() }
        }
    }
}

pub fn plan_sync(mut state: SyncState, browser_records: &[BookmarkRecord], anytype_records: &[BookmarkRecord], direction: &str) -> SyncPlan {
    let browser_records = unique_records(browser_records);
    let anytype_records = unique_records(anytype_records);
    let browser_by_id: HashMap<_, _> = browser_records.iter().map(|record| (record.id.as_str(), record)).collect();
    let anytype_by_id: HashMap<_, _> = anytype_records.iter().map(|record| (record.id.as_str(), record)).collect();
    let mut paired_browser = BTreeSet::new();
    let mut paired_anytype = BTreeSet::new();
    let mut entries = Vec::new();
    let mut tombstones: BTreeSet<String> = state.tombstones.iter().cloned().collect();

    for mut entry in std::mem::take(&mut state.entries) {
        let browser = entry.browser_id.as_deref().and_then(|id| browser_by_id.get(id)).copied();
        let anytype = entry.anytype_id.as_deref().and_then(|id| anytype_by_id.get(id)).copied();
        if let (Some(browser), Some(anytype)) = (browser, anytype) {
            entry.browser_id = Some(browser.id.clone());
            entry.anytype_id = Some(anytype.id.clone());
            paired_browser.insert(browser.id.clone());
            paired_anytype.insert(anytype.id.clone());
            entries.push((entry, (*browser).clone(), (*anytype).clone()));
        } else if entry.browser_id.is_some() && entry.anytype_id.is_some() {
            let survivor_url = browser.or(anytype).map(|record| record.normalized_url.clone());
            let snapshot_url = entry.browser.as_ref().or(entry.anytype.as_ref())
                .and_then(|copy| normalized_input_url(&copy.url));
            if let Some(url) = survivor_url.or(snapshot_url) {
                tombstones.insert(url);
            }
        }
    }

    let unmatched_browser: Vec<_> = browser_records.iter().filter(|record| !paired_browser.contains(&record.id)).collect();
    let unmatched_anytype: Vec<_> = anytype_records.iter().filter(|record| !paired_anytype.contains(&record.id)).collect();
    let anytype_by_url: BTreeMap<_, _> = unmatched_anytype.iter().map(|record| (record.normalized_url.as_str(), *record)).collect();
    for browser in unmatched_browser {
        let Some(anytype) = anytype_by_url.get(browser.normalized_url.as_str()).copied() else { continue; };
        if paired_anytype.contains(&anytype.id) { continue; }
        tombstones.remove(&browser.normalized_url);
        paired_browser.insert(browser.id.clone());
        paired_anytype.insert(anytype.id.clone());
        entries.push((SyncEntry {
            key: key_for_url(&browser.normalized_url),
            browser_id: Some(browser.id.clone()),
            anytype_id: Some(anytype.id.clone()),
            browser: None,
            anytype: None,
        }, (*browser).clone(), (*anytype).clone()));
    }

    let mut anytype_creates = Vec::new();
    let mut anytype_updates = Vec::new();
    let mut browser_mutations = Vec::new();
    let mut next_entries = Vec::new();

    for (mut entry, browser, anytype) in entries {
        let browser_copy = browser.copy();
        let anytype_copy = anytype.copy();
        let desired = desired_copy(direction, &browser_copy, &anytype_copy, entry.browser.as_ref(), entry.anytype.as_ref());
        let mut browser_changed = false;
        let mut anytype_changed = false;
        if browser_copy != desired && writes_browser(direction) {
            browser_mutations.push(BrowserMutation {
                key: entry.key.clone(),
                operation: "update".into(),
                browser_id: Some(browser.id.clone()),
                title: desired.title.clone(),
                url: desired.url.clone(),
            });
            browser_changed = true;
        }
        if anytype_copy != desired && writes_anytype(direction) {
            anytype_updates.push(AnytypeMutation {
                key: entry.key.clone(),
                object_id: Some(anytype.id.clone()),
                title: desired.title.clone(),
                url: desired.url.clone(),
            });
            anytype_changed = true;
        }
        if !browser_changed { entry.browser = Some(browser_copy); }
        if !anytype_changed { entry.anytype = Some(anytype_copy); }
        entry.browser_id = Some(browser.id.clone());
        entry.anytype_id = Some(anytype.id.clone());
        next_entries.push(entry);
    }

    for browser in browser_records.iter().filter(|record| !paired_browser.contains(&record.id)) {
        if !writes_anytype(direction) || tombstones.contains(&browser.normalized_url) { continue; }
        let key = key_for_url(&browser.normalized_url);
        anytype_creates.push(AnytypeMutation {
            key: key.clone(),
            object_id: None,
            title: browser.title.clone(),
            url: browser.url.clone(),
        });
        next_entries.push(SyncEntry {
            key,
            browser_id: Some(browser.id.clone()),
            anytype_id: None,
            browser: Some(browser.copy()),
            anytype: None,
        });
    }

    for anytype in anytype_records.iter().filter(|record| !paired_anytype.contains(&record.id)) {
        if !writes_browser(direction) || tombstones.contains(&anytype.normalized_url) { continue; }
        let key = key_for_url(&anytype.normalized_url);
        browser_mutations.push(BrowserMutation {
            key: key.clone(),
            operation: "create".into(),
            browser_id: None,
            title: anytype.title.clone(),
            url: anytype.url.clone(),
        });
        next_entries.push(SyncEntry {
            key,
            browser_id: None,
            anytype_id: Some(anytype.id.clone()),
            browser: None,
            anytype: Some(anytype.copy()),
        });
    }

    state.entries = next_entries;
    state.pending_browser = browser_mutations.clone();
    state.tombstones = tombstones.into_iter().take(500).collect();
    SyncPlan { state, anytype_creates, anytype_updates, browser_mutations }
}

pub fn complete_browser_mutations(state: &mut SyncState, results: &Value) {
    let rows = results.as_array().cloned().unwrap_or_default();
    let by_key: HashMap<_, _> = rows.iter().filter_map(|row| {
        Some((row.get("key")?.as_str()?.to_string(), row))
    }).collect();
    let pending = std::mem::take(&mut state.pending_browser);
    for mutation in pending {
        let Some(result) = by_key.get(&mutation.key) else { continue; };
        if result.get("ok").and_then(Value::as_bool) == Some(true) {
            if let Some(entry) = state.entries.iter_mut().find(|entry| entry.key == mutation.key) {
                entry.browser_id = result.get("browserId").and_then(Value::as_str).map(str::to_string).or(mutation.browser_id.clone());
                entry.browser = Some(BookmarkCopy { title: mutation.title.clone(), url: mutation.url.clone() });
            }
        } else {
            let error = result.get("error").and_then(Value::as_str).unwrap_or("the browser rejected the bookmark change");
            record_warning(state, format!("Bookmark syncing could not update browser bookmarks. {error}"));
        }
    }
}

pub fn update_anytype_success(state: &mut SyncState, key: &str, object_id: Option<String>, title: &str, url: &str) {
    if let Some(entry) = state.entries.iter_mut().find(|entry| entry.key == key) {
        if let Some(object_id) = object_id { entry.anytype_id = Some(object_id); }
        entry.anytype = Some(BookmarkCopy { title: title.into(), url: url.into() });
    }
}

pub fn clear_pending(state: &mut SyncState) {
    state.pending_browser.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str, title: &str, url: &str) -> BookmarkRecord {
        let url = normalize_url(url).unwrap();
        let normalized_url = url.trim_end_matches('/').to_string();
        BookmarkRecord { id: id.into(), title: title.into(), url, normalized_url }
    }

    #[test]
    fn initial_matches_use_the_configured_source_without_replacing_unrelated_bookmarks() {
        let browser = vec![record("b1", "Browser name", "https://example.com/"), record("browser-only", "Browser only", "https://browser.example/")];
        let anytype = vec![record("a1", "Anytype name", "https://example.com/"), record("anytype-only", "Anytype only", "https://anytype.example/")];
        let plan = plan_sync(SyncState::default(), &browser, &anytype, DIRECTION_ANYTYPE_TO_BROWSER);
        assert_eq!(plan.anytype_creates.len(), 0, "one-way Anytype sync must not copy browser-only bookmarks into Anytype");
        assert_eq!(plan.browser_mutations.iter().filter(|op| op.operation == "create").count(), 1);
        assert!(plan.browser_mutations.iter().any(|op| op.operation == "update" && op.title == "Anytype name"));
    }

    #[test]
    fn browser_to_anytype_creates_and_edits_only_anytype() {
        let browser = vec![record("b1", "New name", "https://example.com/"), record("b2", "Browser only", "https://browser.example/")];
        let anytype = vec![record("a1", "Old name", "https://example.com/")];
        let plan = plan_sync(SyncState::default(), &browser, &anytype, DIRECTION_BROWSER_TO_ANYTYPE);
        assert_eq!(plan.anytype_updates.len(), 1);
        assert_eq!(plan.anytype_updates[0].title, "New name");
        assert_eq!(plan.anytype_creates.len(), 1);
        assert!(plan.browser_mutations.is_empty());
    }

    #[test]
    fn link_edits_follow_stable_ids_in_both_directions() {
        let key = key_for_url("https://old.example");
        let mut state = SyncState::default();
        state.entries.push(SyncEntry {
            key,
            browser_id: Some("b1".into()),
            anytype_id: Some("a1".into()),
            browser: Some(BookmarkCopy { title: "Same".into(), url: normalize_url("https://old.example/").unwrap() }),
            anytype: Some(BookmarkCopy { title: "Same".into(), url: normalize_url("https://old.example/").unwrap() }),
        });
        let browser = vec![record("b1", "Same", "https://new.example/")];
        let anytype = vec![record("a1", "Same", "https://old.example/")];
        let plan = plan_sync(state, &browser, &anytype, DIRECTION_BOTH);
        assert_eq!(plan.anytype_updates.len(), 1);
        assert_eq!(plan.anytype_updates[0].url, normalize_url("https://new.example/").unwrap());
        assert!(plan.browser_mutations.is_empty());
    }

    #[test]
    fn anytype_title_and_link_edits_update_the_paired_browser_bookmark() {
        let initial_browser = vec![record("b1", "Same", "https://old.example/")];
        let initial_anytype = vec![record("a1", "Same", "https://old.example/")];
        let initial = plan_sync(SyncState::default(), &initial_browser, &initial_anytype, DIRECTION_BOTH);
        assert!(initial.browser_mutations.is_empty() && initial.anytype_updates.is_empty());

        let edited_anytype = vec![record("a1", "Edited in Anytype", "https://new.example/")];
        let plan = plan_sync(initial.state, &initial_browser, &edited_anytype, DIRECTION_BOTH);
        assert_eq!(plan.browser_mutations.len(), 1);
        assert_eq!(plan.browser_mutations[0].operation, "update");
        assert_eq!(plan.browser_mutations[0].browser_id.as_deref(), Some("b1"));
        assert_eq!(plan.browser_mutations[0].title, "Edited in Anytype");
        assert_eq!(plan.browser_mutations[0].url, normalize_url("https://new.example/").unwrap());
        assert!(plan.anytype_updates.is_empty() && plan.anytype_creates.is_empty());
    }

    #[test]
    fn deleting_one_side_unlinks_without_recreating_or_deleting_the_survivor() {
        let key = key_for_url("https://example.com");
        let mut state = SyncState::default();
        state.entries.push(SyncEntry {
            key,
            browser_id: Some("b1".into()),
            anytype_id: Some("a1".into()),
            browser: Some(BookmarkCopy { title: "Same".into(), url: normalize_url("https://example.com/").unwrap() }),
            anytype: Some(BookmarkCopy { title: "Same".into(), url: normalize_url("https://example.com/").unwrap() }),
        });
        let anytype = vec![record("a1", "Same", "https://example.com/")];
        let plan = plan_sync(state, &[], &anytype, DIRECTION_BOTH);
        assert!(plan.browser_mutations.is_empty(), "a deleted browser bookmark must not be recreated");
        assert!(plan.anytype_updates.is_empty() && plan.anytype_creates.is_empty(), "the surviving Anytype bookmark must not be deleted or rewritten");
        assert_eq!(plan.state.tombstones.len(), 1);

        let browser_again = vec![record("b2", "Same", "https://example.com/")];
        let plan = plan_sync(plan.state, &browser_again, &anytype, DIRECTION_BOTH);
        assert_eq!(plan.state.entries.len(), 1, "adding the same URL on both sides clears the tombstone and pairs it again");
        assert!(plan.state.tombstones.is_empty());
    }

    #[test]
    fn stale_persisted_warnings_expire_but_current_warnings_remain() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
            .join(".test-run").join(format!("bookmark-warning-state-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let mut state = SyncState::default();
        state.warnings.push(json!({"message":"stale warning","at":now().saturating_sub(WARNING_TTL_SECONDS + 1)}));
        state.warnings.push(json!({"message":"current warning","at":now()}));
        save_state(&root, &state).unwrap();
        let loaded = load_state(&root);
        assert_eq!(loaded.warnings.len(), 1);
        assert_eq!(loaded.warnings[0]["message"], "current warning");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn confirmation_commits_browser_snapshots_and_failures_become_warnings() {
        let mut state = SyncState::default();
        state.entries.push(SyncEntry { key: "k".into(), ..SyncEntry::default() });
        state.pending_browser.push(BrowserMutation { key: "k".into(), operation: "create".into(), browser_id: None, title: "T".into(), url: "https://example.com/".into() });
        complete_browser_mutations(&mut state, &json!([{"key":"k","ok":true,"browserId":"created"}]));
        assert_eq!(state.entries[0].browser_id.as_deref(), Some("created"));
        assert_eq!(state.entries[0].browser.as_ref().unwrap().title, "T");
        state.pending_browser.push(BrowserMutation { key: "k".into(), operation: "update".into(), browser_id: Some("created".into()), title: "T".into(), url: "https://example.com/".into() });
        complete_browser_mutations(&mut state, &json!([{"key":"k","ok":false,"error":"denied"}]));
        assert!(state.warnings.iter().any(|warning| warning["message"].as_str().unwrap().contains("denied")));
    }
}
