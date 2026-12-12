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
    pub pending_batch: Option<String>,
    pub pending_unlinked: Option<UnlinkedBookmarks>,
    pub unlinked_log: Vec<Value>,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct UnlinkedBookmarks {
    pub browser: BTreeSet<String>,
    pub anytype: BTreeSet<String>,
}

impl UnlinkedBookmarks {
    pub fn remove_linked(&mut self, entries: &[SyncEntry]) {
        for entry in entries {
            if let (Some(browser), Some(anytype)) = (&entry.browser_id, &entry.anytype_id) {
                self.browser.remove(browser);
                self.anytype.remove(anytype);
            }
        }
    }
}

pub fn record_unlinked(state: &mut SyncState, counts: UnlinkedBookmarks, batch: &str) {
    let (browser, anytype) = (counts.browser.len(), counts.anytype.len());
    if state.unlinked_log.last().is_some_and(|last| last["browser"] == json!(browser) && last["anytype"] == json!(anytype)) {
        return;
    }
    state.unlinked_log.push(json!({"id":batch,"atMicros":chrono::Utc::now().timestamp_micros(),"at":now(),"browser":browser,"anytype":anytype}));
    if state.unlinked_log.len() > 20 {
        state.unlinked_log.remove(0);
    }
}

#[derive(Default)]
pub struct ConfirmedDeletions {
    pub browser: BTreeSet<String>,
    pub anytype: BTreeSet<String>,
}

pub struct SyncPlan {
    pub state: SyncState,
    pub anytype_creates: Vec<AnytypeMutation>,
    pub anytype_updates: Vec<AnytypeMutation>,
    pub anytype_deletes: Vec<(String, String)>,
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

pub fn profile_id(request: &Value) -> Option<&str> {
    hex_id(request, "bookmarkProfileId")
}

pub fn batch_id(request: &Value) -> Option<&str> {
    hex_id(request, "bookmarkSyncId")
}

fn hex_id<'a>(request: &'a Value, key: &str) -> Option<&'a str> {
    request.get(key)?.as_str().filter(|value|
        value.len() == 32 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

fn state_path(settings_root: &Path, profile: &str, space: &str) -> PathBuf {
    let key = format!("{profile}\0{space}");
    // The old file had no profile owner; do not reuse potentially colliding IDs.
    settings_root.join("Settings/blob-pages/bookmark-sync").join(format!("{:x}.json", Sha256::digest(key.as_bytes())))
}

pub fn lock_sync(settings_root: &Path) -> Result<fs::File, String> {
    let directory = settings_root.join("Settings/blob-pages");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let path = directory.join("bookmark-sync.lock");
    crate::reject_reparse_component(&path)?;
    let file = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true)
        .open(&path).map_err(|error| format!("Could not open the bookmark sync lock: {error}"))?;
    file.lock().map_err(|error| format!("Could not lock bookmark sync: {error}"))?;
    Ok(file)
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

pub fn load_state(settings_root: &Path, profile: &str, space: &str) -> SyncState {
    let path = state_path(settings_root, profile, space);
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
        .filter_map(Value::as_str).filter_map(|key| {
            if key.starts_with("http://") || key.starts_with("https://") { match_url(key) }
            else { match_url(&format!("https://{key}")) }
        }).collect();
    let pending_batch = hex_id(&value, "pendingBatch").map(str::to_string);
    let pending_unlinked = value.get("pendingUnlinked").and_then(|value| serde_json::from_value(value.clone()).ok());
    let unlinked_log = value.get("unlinkedLog").and_then(Value::as_array).cloned().unwrap_or_default();
    SyncState { entries, pending_browser, warnings, tombstones, pending_batch, pending_unlinked, unlinked_log }
}

pub fn save_state(settings_root: &Path, profile: &str, space: &str, state: &SyncState) -> Result<(), String> {
    let value = json!({
        "formatVersion": STATE_VERSION,
        "entries": state.entries.iter().map(entry_json).collect::<Vec<_>>(),
        "pendingBrowser": state.pending_browser.iter().map(mutation_json).collect::<Vec<_>>(),
        "warnings": state.warnings,
        "tombstones": state.tombstones,
        "pendingBatch": state.pending_batch,
        "pendingUnlinked": state.pending_unlinked,
        "unlinkedLog": state.unlinked_log,
    });
    write_json(&state_path(settings_root, profile, space), &value)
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

// Well-known click IDs and analytics parameters that never change which page a
// URL opens. Only these are ignored when deciding whether two bookmarks are
// variants of the same page; meaningful parameters like ?id=100 must keep
// distinguishing pages, or first-time matching pairs unrelated bookmarks and
// two-way sync overwrites one side with the other.
const TRACKING_PARAMETERS: &[&str] = &[
    "fbclid", "gclid", "dclid", "gclsrc", "gbraid", "wbraid", "msclkid", "twclid", "ttclid",
    "li_fat_id", "mc_cid", "mc_eid", "igshid", "yclid", "vero_id", "wickedid",
    "_ga", "_gl", "_ke", "spm", "scm",
];

fn is_tracking_parameter(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("utm_") || TRACKING_PARAMETERS.contains(&lower.as_str())
}

pub fn match_url(value: &str) -> Option<String> {
    let mut url = url::Url::parse(&normalize_url(value)?).ok()?;
    // Keep the full URL on the bookmark. Variants of the same page only share a
    // matching key when we are establishing a pair or checking before a create.
    let kept = url.query().map(|query| query.split('&')
        .filter(|pair| !pair.is_empty() && !is_tracking_parameter(pair.split('=').next().unwrap_or("")))
        .collect::<Vec<_>>().join("&"));
    match kept {
        Some(query) if !query.is_empty() => url.set_query(Some(&query)),
        _ => url.set_query(None),
    }
    url.set_fragment(None);
    let trimmed_path = match url.path().trim_end_matches('/') {
        "" => "/".to_string(),
        trimmed => trimmed.to_string(),
    };
    if trimmed_path != url.path() { url.set_path(&trimmed_path); }
    let key = url.as_str();
    let key = if url.port().is_none() { key.split_once("://")?.1 } else { key };
    Some(key.trim_end_matches('/').to_string())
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
        let Some(normalized_url) = match_url(&url) else { continue; };
        records.push(BookmarkRecord { id: id.to_string(), title: title.to_string(), url, normalized_url });
    }
    Ok(records)
}

pub fn key_for_url(normalized_url: &str) -> String {
    let digest = Sha256::digest(normalized_url.as_bytes());
    format!("url-{}", digest.iter().take(12).map(|byte| format!("{byte:02x}")).collect::<String>())
}

fn unmatched_groups<'a>(
    records: &'a [BookmarkRecord], paired: &BTreeSet<String>, exact: bool,
) -> BTreeMap<&'a str, Vec<&'a BookmarkRecord>> {
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for record in records.iter().filter(|record| !paired.contains(&record.id)) {
        let key = if exact { &record.url } else { &record.normalized_url };
        groups.entry(key.as_str()).or_default().push(record);
    }
    groups
}

// Include the endpoint IDs so a URL edit never collides with an earlier pair's key.
fn bookmark_key(browser: Option<&BookmarkRecord>, anytype: Option<&BookmarkRecord>) -> String {
    key_for_url(&format!("bookmark-pair\0{}\0{}", browser.map(|r| r.id.as_str()).unwrap_or(""),
        anytype.map(|r| r.id.as_str()).unwrap_or("")))
}

fn desired_copy(direction: &str, browser: &BookmarkCopy, anytype: &BookmarkCopy, browser_snapshot: Option<&BookmarkCopy>, anytype_snapshot: Option<&BookmarkCopy>) -> BookmarkCopy {
    if browser == anytype { return browser.clone(); }
    match direction {
        DIRECTION_ANYTYPE_TO_BROWSER => anytype.clone(),
        DIRECTION_BROWSER_TO_ANYTYPE => browser.clone(),
        _ => {
            fn choose(browser: &str, anytype: &str, before_browser: &str, before_anytype: &str) -> String {
                if browser != before_browser && anytype == before_anytype {
                    browser.to_string()
                } else {
                    anytype.to_string()
                }
            }
            let (Some(before_browser), Some(before_anytype)) = (browser_snapshot, anytype_snapshot) else {
                return anytype.clone();
            };
            BookmarkCopy {
                title: choose(&browser.title, &anytype.title, &before_browser.title, &before_anytype.title),
                url: choose(&browser.url, &anytype.url, &before_browser.url, &before_anytype.url),
            }
        }
    }
}

#[cfg(test)]
fn plan_sync(state: SyncState, browser_records: &[BookmarkRecord], anytype_records: &[BookmarkRecord], direction: &str) -> SyncPlan {
    plan_sync_with_deletions(state, browser_records, anytype_records, direction, &ConfirmedDeletions::default())
}

pub fn plan_sync_with_deletions(mut state: SyncState, browser_records: &[BookmarkRecord], anytype_records: &[BookmarkRecord],
    direction: &str, confirmed: &ConfirmedDeletions) -> SyncPlan {
    // Stable pairs follow their IDs even after a URL or title edit.
    let browser_by_id: HashMap<_, _> = browser_records.iter().map(|record| (record.id.as_str(), record)).collect();
    let anytype_by_id: HashMap<_, _> = anytype_records.iter().map(|record| (record.id.as_str(), record)).collect();
    let mut paired_browser = BTreeSet::new();
    let mut paired_anytype = BTreeSet::new();
    let mut entries = Vec::new();
    let mut next_entries = Vec::new();
    let mut anytype_deletes = Vec::new();
    let mut browser_mutations = Vec::new();
    let mut reserved_urls = BTreeSet::new();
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
        } else if let (Some(browser_id), Some(anytype_id)) = (entry.browser_id.as_deref(), entry.anytype_id.as_deref()) {
            let browser_deleted = browser.is_none() && confirmed.browser.contains(browser_id);
            let anytype_deleted = anytype.is_none() && confirmed.anytype.contains(anytype_id);
            let keys = [browser.map(|record| record.normalized_url.clone()), anytype.map(|record| record.normalized_url.clone()),
                entry.browser.as_ref().and_then(|copy| match_url(&copy.url)),
                entry.anytype.as_ref().and_then(|copy| match_url(&copy.url))];
            if browser_deleted && anytype_deleted { continue; }
            if browser_deleted && anytype.is_some() && !writes_anytype(direction)
                || anytype_deleted && browser.is_some() && !writes_browser(direction) {
                tombstones.extend(keys.into_iter().flatten());
                continue;
            }
            if browser_deleted && anytype.is_some() && writes_anytype(direction) {
                anytype_deletes.push((entry.key.clone(), anytype_id.to_string()));
            }
            if anytype_deleted && writes_browser(direction) {
                if let Some(record) = browser {
                    browser_mutations.push(BrowserMutation {
                        key: format!("delete-{}", key_for_url(&record.id)), operation: "delete".into(), browser_id: Some(record.id.clone()),
                        title: record.title.clone(), url: record.url.clone(),
                    });
                }
            }
            // Keep the pairing for retry or while a missing record has not been confirmed deleted.
            paired_browser.insert(browser_id.to_string());
            paired_anytype.insert(anytype_id.to_string());
            reserved_urls.extend(keys.into_iter().flatten());
            next_entries.push(entry);
        }
    }

    // Match exact URLs first. Only use the broader page key for a unique
    // unclaimed match, and never assign a bookmark already in a stable pair.
    for exact in [true, false] {
        let browser_groups = unmatched_groups(browser_records, &paired_browser, exact);
        let anytype_groups = unmatched_groups(anytype_records, &paired_anytype, exact);
        let occupied: BTreeSet<_> = entries.iter().flat_map(|(_, browser, anytype)| {
            [browser.normalized_url.clone(), anytype.normalized_url.clone()]
        }).collect();

        for (key, browsers) in browser_groups {
            let [browser] = browsers.as_slice() else { continue; };
            let Some([anytype]) = anytype_groups.get(key).map(Vec::as_slice) else { continue; };
            if reserved_urls.contains(&browser.normalized_url) || (!exact && occupied.contains(key)) { continue; }
            tombstones.remove(&browser.normalized_url);
            paired_browser.insert(browser.id.clone());
            paired_anytype.insert(anytype.id.clone());
            entries.push((SyncEntry {
                key: bookmark_key(Some(browser), Some(anytype)),
                browser_id: Some(browser.id.clone()),
                anytype_id: Some(anytype.id.clone()),
                browser: None,
                anytype: None,
            }, (**browser).clone(), (**anytype).clone()));
        }
    }

    // Check *all* destination records, not just unmatched ones. A second
    // bookmark in another folder must not create another copy of a paired URL.
    let mut anytype_urls: BTreeSet<_> = anytype_records.iter().map(|record| record.normalized_url.clone()).collect();
    let mut browser_urls: BTreeSet<_> = browser_records.iter().map(|record| record.normalized_url.clone()).collect();
    let mut anytype_creates = Vec::new();
    let mut anytype_updates = Vec::new();

    for (mut entry, browser, anytype) in entries {
        let browser_copy = browser.copy();
        let anytype_copy = anytype.copy();
        let desired = desired_copy(direction, &browser_copy, &anytype_copy, entry.browser.as_ref(), entry.anytype.as_ref());
        let mut browser_changed = false;
        let mut anytype_changed = false;
        if browser_copy != desired && writes_browser(direction) {
            if let Some(key) = match_url(&desired.url) { browser_urls.insert(key); }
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
            if let Some(key) = match_url(&desired.url) { anytype_urls.insert(key); }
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
        if !writes_anytype(direction) || (tombstones.contains(&browser.normalized_url) || reserved_urls.contains(&browser.normalized_url)) { continue; }
        if !anytype_urls.insert(browser.normalized_url.clone()) { continue; }
        let key = bookmark_key(Some(browser), None);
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
        if !writes_browser(direction) || (tombstones.contains(&anytype.normalized_url) || reserved_urls.contains(&anytype.normalized_url)) { continue; }
        if !browser_urls.insert(anytype.normalized_url.clone()) { continue; }
        let key = bookmark_key(None, Some(anytype));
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
    SyncPlan { state, anytype_creates, anytype_updates, anytype_deletes, browser_mutations }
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
            if mutation.operation == "delete" {
                if let (Some(counts), Some(id)) = (&mut state.pending_unlinked, &mutation.browser_id) {
                    counts.browser.remove(id);
                }
                state.entries.retain(|entry| entry.browser_id != mutation.browser_id);
                continue;
            }
            let id = result.get("browserId").and_then(Value::as_str).filter(|id| !id.is_empty())
                .map(str::to_string).or(mutation.browser_id.clone());
            if id.as_ref().is_some_and(|id| state.entries.iter().any(|entry| entry.key != mutation.key
                && entry.browser_id.as_ref() == Some(id))) { continue; }
            if let Some(entry) = state.entries.iter_mut().find(|entry| entry.key == mutation.key) {
                entry.browser_id = id;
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
    state.pending_batch = None;
    state.pending_unlinked = None;
    state.pending_browser.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str, title: &str, url: &str) -> BookmarkRecord {
        let url = normalize_url(url).unwrap();
        let normalized_url = match_url(&url).unwrap();
        BookmarkRecord { id: id.into(), title: title.into(), url, normalized_url }
    }

    #[test]
    fn matching_ignores_only_tracking_parameters_and_fragments() {
        assert_eq!(match_url("http://example.test/a/?UTM_source=feed&id=1&fbclid=z#part"),
            match_url("https://example.test/a?id=1#part"));
        assert_eq!(match_url("https://example.test/a?id=1&gclid=x&utm_campaign=y"),
            match_url("https://example.test/a?id=1"));
        assert_eq!(match_url("https://example.test/?q=a/"), match_url("https://example.test/?q=a"));
        assert_eq!(match_url("https://example.test/a#one"), match_url("https://example.test/a#two"));
        assert_ne!(match_url("http://example.test:8080/a"), match_url("https://example.test:8080/a"));
    }

    #[test]
    fn matching_keeps_meaningful_query_parameters_distinct() {
        assert_ne!(match_url("https://example.test/item?id=100"), match_url("https://example.test/item?id=200"));
        assert_ne!(match_url("https://example.test/a?ref=browser"), match_url("https://example.test/a?ref=anytype"));
        assert_ne!(match_url("https://example.test/item?id=100"), match_url("https://example.test/item"));
        assert_eq!(match_url("https://example.test/item?id=100&utm_source=feed"), match_url("https://example.test/item?id=100"));
        assert_eq!(match_url("https://example.test/item?id=100"), match_url("https://example.test/item?id=100"));
    }

    #[test]
    fn matching_keys_are_stable_when_renormalized() {
        for url in [
            "https://example.test/item?id=100&name=%20encoded%20&utm_source=feed",
            "https://example.test/a/?q=%41+%42#fragment",
            "https://example.test/path%20with%20spaces/?x=1%2F2",
        ] {
            let key = match_url(url).unwrap();
            let again = match_url(&format!("https://{key}"));
            assert_eq!(Some(key), again, "match keys must be idempotent so persisted tombstones survive reloads");
        }
    }

    #[test]
    fn first_time_matching_never_pairs_bookmarks_with_distinct_query_parameters() {
        let browser = [record("b", "Browser", "https://example.test/item?id=100")];
        let anytype = [record("a", "Anytype", "https://example.test/item?id=200")];
        let plan = plan_sync(SyncState::default(), &browser, &anytype, DIRECTION_BOTH);
        assert!(plan.browser_mutations.iter().all(|mutation| mutation.operation == "create"),
            "different query strings must not pair, so the browser bookmark must not be overwritten");
        assert_eq!(plan.anytype_creates.len(), 1);
        assert_eq!(plan.anytype_creates[0].url, normalize_url("https://example.test/item?id=100").unwrap());
        assert_eq!(plan.browser_mutations.len(), 1);
        assert_eq!(plan.browser_mutations[0].url, normalize_url("https://example.test/item?id=200").unwrap());
        assert_eq!(plan.state.entries.len(), 2);
    }

    #[test]
    fn two_way_initial_match_prefers_anytype_without_creating_a_duplicate() {
        let browser = [record("b", "Browser", "http://example.test/a?utm_source=feed&id=9")];
        let anytype = [record("a", "Anytype", "https://example.test/a?id=9")];
        let plan = plan_sync(SyncState::default(), &browser, &anytype, DIRECTION_BOTH);
        assert!(plan.anytype_creates.is_empty() && plan.anytype_updates.is_empty());
        assert_eq!(plan.browser_mutations.len(), 1);
        assert_eq!(plan.browser_mutations[0].browser_id.as_deref(), Some("b"));
        assert_eq!(plan.browser_mutations[0].title, "Anytype");
        assert_eq!(plan.browser_mutations[0].url, "https://example.test/a?id=9");
    }

    #[test]
    fn url_variants_pair_then_conflicting_title_and_link_edits_prefer_anytype() {
        let browser = [record("b", "Old", "https://example.test/a?utm_source=browser#intro")];
        let anytype = [record("a", "Old", "https://example.test/a?utm_source=anytype#install")];
        let mut initial = plan_sync(SyncState::default(), &browser, &anytype, DIRECTION_BOTH);
        assert!(initial.anytype_creates.is_empty() && initial.anytype_updates.is_empty());
        let [mutation] = initial.browser_mutations.as_slice() else { panic!("expected one browser update"); };
        assert_eq!(mutation.operation, "update");
        assert_eq!(mutation.browser_id.as_deref(), Some("b"));
        assert_eq!(mutation.url, anytype[0].url);
        complete_browser_mutations(&mut initial.state, &json!([{"key":mutation.key,"ok":true,"browserId":"b"}]));

        let browser = [record("b", "Browser edit", "https://example.test/b")];
        let anytype = [record("a", "Anytype edit", "https://example.test/c")];
        let plan = plan_sync(initial.state, &browser, &anytype, DIRECTION_BOTH);
        assert!(plan.anytype_updates.is_empty() && plan.anytype_creates.is_empty());
        assert_eq!(plan.state.entries[0].anytype_id.as_deref(), Some("a"));
        let [mutation] = plan.browser_mutations.as_slice() else { panic!("expected one browser update"); };
        assert_eq!(mutation.operation, "update");
        assert_eq!(mutation.browser_id.as_deref(), Some("b"));
        assert_eq!(mutation.title, "Anytype edit");
        assert_eq!(mutation.url, anytype[0].url);
    }

    #[test]
    fn extra_copies_are_unlinked_not_recreated_or_reassigned_in_either_direction() {
        let b1 = record("b1", "Paired", "https://example.test/a");
        let a1 = record("a1", "Paired", "https://example.test/a");
        let b2 = record("b2", "Other folder", &b1.url);
        let a2 = record("a2", "Other object", &a1.url);

        for (browser, anytype) in [
            (vec![b2.clone(), b1.clone()], vec![a1.clone()]),
            (vec![b1.clone(), b2.clone()], vec![a1.clone()]),
            (vec![b1.clone()], vec![a2.clone(), a1.clone()]),
            (vec![b1.clone()], vec![a1.clone(), a2.clone()]),
        ] {
            let initial = plan_sync(SyncState::default(), &[b1.clone()], &[a1.clone()], DIRECTION_BOTH);
            let plan = plan_sync(initial.state, &browser, &anytype, DIRECTION_BOTH);
            assert!(plan.anytype_creates.is_empty() && plan.anytype_updates.is_empty() && plan.browser_mutations.is_empty());
            assert_eq!(plan.state.entries.len(), 1);
            assert_eq!(plan.state.entries[0].browser_id.as_deref(), Some("b1"));
            assert_eq!(plan.state.entries[0].anytype_id.as_deref(), Some("a1"));
        }

        let ambiguous = plan_sync(SyncState::default(), &[b1.clone(), b2.clone()], &[a1.clone()], DIRECTION_BOTH);
        assert!(ambiguous.anytype_creates.is_empty() && ambiguous.browser_mutations.is_empty() && ambiguous.state.entries.is_empty());

        let a3 = record("a3", "Exact alternative", "https://example.test/a?ref=alternate");
        let b3 = record("b3", "Exact alternative", &a3.url);
        let exact = plan_sync(SyncState::default(), &[b1, b2, b3], &[a1, a3], DIRECTION_BOTH);
        assert!(exact.anytype_creates.is_empty() && exact.browser_mutations.is_empty());
        assert_eq!(exact.state.entries.len(), 1);
        assert_eq!(exact.state.entries[0].anytype_id.as_deref(), Some("a3"));
    }

    #[test]
    fn unlinked_log_counts_distinct_ids_and_only_records_changes() {
        let mut state = SyncState::default();
        state.entries.push(SyncEntry { key: "pair".into(), browser_id: Some("b1".into()),
            anytype_id: Some("a1".into()), ..Default::default() });
        let counts = || UnlinkedBookmarks {
            browser: BTreeSet::from(["b1".into(), "b2".into()]),
            anytype: BTreeSet::from(["a1".into()]),
        };
        for batch in ["one", "two"] {
            let mut snapshot = counts();
            snapshot.remove_linked(&state.entries);
            record_unlinked(&mut state, snapshot, batch);
        }
        assert_eq!(state.unlinked_log.len(), 1);
        assert_eq!(state.unlinked_log[0]["browser"], 1);
        assert_eq!(state.unlinked_log[0]["anytype"], 0);
        record_unlinked(&mut state, UnlinkedBookmarks::default(), "three");
        let mut snapshot = counts();
        snapshot.remove_linked(&state.entries);
        record_unlinked(&mut state, snapshot, "four");
        assert_eq!(state.unlinked_log.len(), 3);
        assert_eq!(state.unlinked_log[2]["id"], "four");
    }

    #[test]
    fn anytype_wins_title_conflicts_without_losing_a_browser_only_url_edit() {
        let initial_browser = [record("b", "Old", "https://example.test/old")];
        let initial_anytype = [record("a", "Old", "https://example.test/old")];
        let initial = plan_sync(SyncState::default(), &initial_browser, &initial_anytype, DIRECTION_BOTH);
        let browser = [record("b", "Browser", "https://example.test/new")];
        let anytype = [record("a", "Anytype", "https://example.test/old")];
        let plan = plan_sync(initial.state, &browser, &anytype, DIRECTION_BOTH);
        assert_eq!(plan.browser_mutations[0].title, "Anytype");
        assert_eq!(plan.anytype_updates[0].url, "https://example.test/new");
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
    fn deleting_the_one_way_destination_leaves_the_source_and_does_not_recreate_it() {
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
        let confirmed = ConfirmedDeletions { browser: BTreeSet::from(["b1".into()]), ..Default::default() };
        let plan = plan_sync_with_deletions(state, &[], &anytype, DIRECTION_ANYTYPE_TO_BROWSER, &confirmed);
        assert!(plan.anytype_deletes.is_empty());
        assert!(plan.browser_mutations.is_empty(), "a deleted browser bookmark must not be recreated");
        assert!(plan.anytype_updates.is_empty() && plan.anytype_creates.is_empty(), "the surviving Anytype bookmark must not be deleted or rewritten");
        assert_eq!(plan.state.tombstones.len(), 1);

        let browser_again = vec![record("b2", "Same", "https://example.com/")];
        let plan = plan_sync(plan.state, &browser_again, &anytype, DIRECTION_BOTH);
        assert_eq!(plan.state.entries.len(), 1, "adding the same URL on both sides clears the tombstone and pairs it again");
        assert!(plan.state.tombstones.is_empty());
    }

    #[test]
    fn paired_source_deletions_follow_each_mode_and_wait_for_confirmation() {
        fn state() -> SyncState {
            let mut state = SyncState::default();
            state.entries.push(SyncEntry { key: "pair".into(), browser_id: Some("b1".into()),
                anytype_id: Some("a1".into()), ..Default::default() });
            state
        }
        let browser = [record("b1", "Paired", "https://example.test/"), record("b2", "Other", "https://other.test/")];
        let anytype = [record("a1", "Paired", "https://example.test/")];
        let browser_deleted = ConfirmedDeletions { browser: BTreeSet::from(["b1".into()]), ..Default::default() };
        let anytype_deleted = ConfirmedDeletions { anytype: BTreeSet::from(["a1".into()]), ..Default::default() };
        for direction in [DIRECTION_BOTH, DIRECTION_BROWSER_TO_ANYTYPE] {
            let plan = plan_sync_with_deletions(state(), &[], &anytype, direction, &browser_deleted);
            assert_eq!(plan.anytype_deletes, vec![("pair".into(), "a1".into())]);
            assert!(plan.browser_mutations.is_empty());
            assert_eq!(plan.state.entries.len(), 1, "must retry if Anytype refuses the delete");
        }
        for direction in [DIRECTION_BOTH, DIRECTION_ANYTYPE_TO_BROWSER] {
            let mut plan = plan_sync_with_deletions(state(), &browser[..1], &[], direction, &anytype_deleted);
            assert_eq!(plan.browser_mutations.len(), 1);
            assert_eq!(plan.browser_mutations[0].operation, "delete");
            assert_eq!(plan.browser_mutations[0].browser_id.as_deref(), Some("b1"));
            let key = plan.browser_mutations[0].key.clone();
            complete_browser_mutations(&mut plan.state, &json!([{"key":key,"ok":true}]));
            assert!(plan.state.entries.is_empty());
        }
        let plan = plan_sync_with_deletions(state(), &browser, &[], DIRECTION_BROWSER_TO_ANYTYPE, &anytype_deleted);
        assert!(plan.browser_mutations.is_empty());
        assert_eq!(plan.anytype_creates.len(), 1, "only the unrelated source bookmark can be copied");
        let plan = plan_sync(state(), &browser[..1], &[], DIRECTION_BOTH);
        assert!(plan.browser_mutations.is_empty() && plan.anytype_creates.is_empty());
        assert_eq!(plan.state.entries.len(), 1, "a missing search record is not proof of deletion");
    }

    #[test]
    fn stale_persisted_warnings_expire_but_current_warnings_remain() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
            .join(".test-run").join(format!("bookmark-warning-state-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let mut state = SyncState::default();
        state.warnings.push(json!({"message":"stale warning","at":now().saturating_sub(WARNING_TTL_SECONDS + 1)}));
        state.warnings.push(json!({"message":"current warning","at":now()}));
        save_state(&root, "profile-a", "space-a", &state).unwrap();
        let loaded = load_state(&root, "profile-a", "space-a");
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
