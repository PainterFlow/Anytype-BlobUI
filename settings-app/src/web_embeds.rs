//! Web Embeds for Anytype bookmarks: discovery, metadata caching, refresh
//! orchestration, settings, and log surfacing. Rendering never blocks compiles
//! on network access; refreshes publish a complete cache snapshot atomically
//! and then rebuild custom.css from it.

use crate::web_embeds_github::{self as github, FetchFailure, IssueMatch, NormalizedIssue};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub const PROVIDER_GITHUB_ISSUES: &str = "github-issues";
const FORMAT_VERSION: u64 = 1;
const CACHE_VERSION: u32 = 1;
const MAX_DISCOVERY_URLS: usize = 5000;
const MAX_LOG_ENTRIES: usize = 100;
const MAX_AVATAR_CACHE: usize = 300;
const MAX_AVATAR_BYTES: usize = 256 * 1024;
const MAX_ISSUE_BYTES: usize = 2 * 1024 * 1024;
const SUCCESS_TTL_SECS: u64 = 30 * 60;
const FAILURE_TTL_SECS: u64 = 15 * 60;
const RATE_LIMIT_TTL_SECS: u64 = 60 * 60;
const AVATAR_TTL_SECS: u64 = 24 * 60 * 60;
const FETCH_CONCURRENCY: usize = 6;

static REFRESH_LOCK: Mutex<()> = Mutex::new(());

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0)
}

// ---------- Settings ----------

fn settings_path(settings_root: &Path) -> PathBuf {
    settings_root.join("Settings").join("web-embeds.json")
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderSettings {
    pub id: String,
    pub enabled: bool,
    pub hover_popup: bool,
}

impl Default for ProviderSettings {
    fn default() -> Self {
        Self { id: PROVIDER_GITHUB_ISSUES.into(), enabled: true, hover_popup: true }
    }
}

fn normalize_provider(value: &Value) -> Option<Value> {
    let id = value.get("id").and_then(Value::as_str)?;
    if id.chars().any(|ch| ch.is_control()) || id.len() > 64 || id.trim().is_empty() { return None; }
    let mut provider = Map::new();
    provider.insert("id".into(), json!(id));
    provider.insert("enabled".into(), json!(value.get("enabled").and_then(Value::as_bool).unwrap_or(true)));
    let mut options = Map::new();
    if id == PROVIDER_GITHUB_ISSUES {
        let hover = value.pointer("/options/hoverPopup").and_then(Value::as_bool).unwrap_or(true);
        options.insert("hoverPopup".into(), json!(hover));
    } else if let Some(saved) = value.get("options").and_then(Value::as_object) {
        // Unknown future providers keep their options verbatim for forward compatibility.
        options = saved.clone();
    }
    provider.insert("options".into(), Value::Object(options));
    Some(Value::Object(provider))
}

pub fn read_settings_at(settings_root: &Path) -> Result<Value, String> {
    let path = settings_path(settings_root);
    let mut providers = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    match fs::read(&path) {
        Ok(bytes) => {
            let value: Value = serde_json::from_slice(bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes))
                .map_err(|_| "The Web Embeds settings file is invalid JSON.".to_string())?;
            if value.get("formatVersion").and_then(Value::as_u64).unwrap_or(FORMAT_VERSION) != FORMAT_VERSION {
                return Err("The Web Embeds settings file has an unsupported format.".into());
            }
            if let Some(rows) = value.get("providers").and_then(Value::as_array) {
                if rows.len() > 64 { return Err("The Web Embeds settings file is unsupported.".into()); }
                for row in rows {
                    if let Some(provider) = normalize_provider(row) {
                        let id = provider["id"].as_str().unwrap_or_default().to_string();
                        if seen.insert(id) { providers.push(provider); }
                    }
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Could not read the Web Embeds settings: {error}")),
    }
    if !seen.contains(PROVIDER_GITHUB_ISSUES) {
        let default = ProviderSettings::default();
        providers.push(json!({"id": default.id, "enabled": default.enabled, "options": {"hoverPopup": default.hover_popup}}));
    }
    providers.sort_by_key(|provider| if provider["id"] == PROVIDER_GITHUB_ISSUES { 0 } else { 1 });
    Ok(json!({"formatVersion": FORMAT_VERSION, "providers": providers}))
}

pub fn write_settings_at(settings_root: &Path, settings: &Value) -> Result<(), String> {
    let path = settings_path(settings_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not prepare the Web Embeds settings folder: {error}"))?;
    }
    crate::reject_reparse_component(&path)?;
    let mut bytes = serde_json::to_vec_pretty(settings).map_err(|_| "Could not encode the Web Embeds settings.".to_string())?;
    bytes.push(b'\n');
    crate::storage::write_atomic(&path, &bytes)
}

pub fn provider_settings(settings: &Value, id: &str) -> ProviderSettings {
    let fallback = ProviderSettings::default();
    let Some(providers) = settings.get("providers").and_then(Value::as_array) else { return fallback; };
    let Some(provider) = providers.iter().find(|provider| provider.get("id").and_then(Value::as_str) == Some(id)) else { return fallback };
    ProviderSettings {
        id: id.into(),
        enabled: provider.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        hover_popup: provider.pointer("/options/hoverPopup").and_then(Value::as_bool).unwrap_or(true),
    }
}

// ---------- Cache ----------

fn cache_path(settings_root: &Path) -> PathBuf {
    settings_root.join("cache").join("web-embeds.json")
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredUrl {
    pub url: String,
    #[serde(default)]
    pub object_id: String,
    #[serde(default)]
    pub space_id: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryCache {
    #[serde(default)]
    pub at: u64,
    #[serde(default)]
    pub urls: Vec<DiscoveredUrl>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueEntry {
    pub at: u64,
    pub ok: bool,
    /// Whether the entry was validated with the hover layout's data
    /// requirements. Hover-enabled rendering cannot use entries without it.
    #[serde(default)]
    pub hover: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue: Option<NormalizedIssue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// `rateLimited`, `notFound`, or `transient`; controls the retry backoff.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvatarEntry {
    pub at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(default)]
    pub failed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogRow {
    pub id: String,
    pub at: u64,
    pub level: String,
    pub message: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cache {
    version: u32,
    #[serde(default)]
    discovery: DiscoveryCache,
    #[serde(default)]
    issues: BTreeMap<String, IssueEntry>,
    #[serde(default)]
    avatars: BTreeMap<String, AvatarEntry>,
    #[serde(default)]
    log: Vec<LogRow>,
}

fn load_cache(settings_root: &Path) -> Cache {
    let path = cache_path(settings_root);
    let parsed = fs::read(&path).ok()
        .and_then(|bytes| serde_json::from_slice::<Cache>(&bytes).ok());
    match parsed {
        Some(cache) if cache.version == CACHE_VERSION => cache,
        _ => Cache { version: CACHE_VERSION, ..Cache::default() },
    }
}

fn save_cache(settings_root: &Path, cache: &Cache) -> Result<(), String> {
    let path = cache_path(settings_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not prepare the Web Embeds cache folder: {error}"))?;
    }
    crate::reject_reparse_component(&path)?;
    let mut bytes = serde_json::to_vec_pretty(cache).map_err(|_| "Could not encode the Web Embeds cache.".to_string())?;
    bytes.push(b'\n');
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("The Web Embeds cache is too large to publish safely.".into());
    }
    crate::storage::write_atomic(&path, &bytes)
}

fn push_log(cache: &mut Cache, level: &str, message: String) {
    let at = now();
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(message.as_bytes());
    let id = format!("we-{at}-{}", &digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>()[..8]);
    if cache.log.iter().any(|row| row.id == id) { return; }
    cache.log.push(LogRow { id, at, level: level.into(), message });
    if cache.log.len() > MAX_LOG_ENTRIES {
        let overflow = cache.log.len() - MAX_LOG_ENTRIES;
        cache.log.drain(0..overflow);
    }
}

// ---------- Discovery ----------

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

fn is_archived(value: &Value) -> bool {
    ["/archived", "/is_archived", "/isArchived", "/object/archived", "/document/archived",
        "/properties/archived", "/properties/is_archived", "/properties/isArchived"]
        .iter().any(|path| value.pointer(path).and_then(Value::as_bool) == Some(true))
}

fn object_url(row: &Value) -> Option<String> {
    let raw = crate::api::object_property(row, "source", "Source")?;
    let value = crate::api::property_value(raw).ok().flatten()?;
    let url = value.as_str()?.trim();
    if url.len() > 2048 || !(url.starts_with("https://") || url.starts_with("http://")) { return None; }
    Some(url.to_string())
}

/// Read-only discovery of every unarchived bookmark object's source URL across
/// the spaces the API key can read. All-or-nothing: a partial space list must
/// never make bookmarks look deleted.
pub(crate) fn discover_bookmark_urls(api_key: &str, ip: &str, port: u16) -> Result<Vec<DiscoveredUrl>, String> {
    let spaces = crate::api::paged(api_key, ip, port, "GET", "/v2/spaces?ids=full", None)?;
    let mut discovered = Vec::new();
    for space in &spaces {
        let Some(space_id) = full_string(space, "id") else { continue };
        let escaped = crate::api::encode_segment(&space_id);
        let types = crate::api::paged(api_key, ip, port, "GET", &format!("/v2/spaces/{escaped}/types"), None)?;
        let Some(type_key) = bookmark_type_key(&types) else { continue };
        let rows = crate::api::paged(api_key, ip, port, "POST", &format!("/v2/spaces/{escaped}/search?ids=full"),
            Some(&json!({"type": type_key, "fields": ["source", "name"]})))?;
        for row in rows {
            if is_archived(&row) { continue; }
            let Some(url) = object_url(&row) else { continue; };
            discovered.push(DiscoveredUrl {
                url,
                object_id: full_string(&row, "id").unwrap_or_default(),
                space_id: space_id.clone(),
            });
            if discovered.len() > MAX_DISCOVERY_URLS {
                return Err("There are more Anytype bookmarks than Web Embeds can process safely.".into());
            }
        }
    }
    discovered.sort_by(|left, right| left.url.cmp(&right.url));
    discovered.dedup_by(|left, right| left.url == right.url && left.object_id == right.object_id);
    Ok(discovered)
}

// ---------- Fetching ----------

pub trait Fetcher: Sync {
    fn issue(&self, owner: &str, repo: &str, number: u64) -> Result<Value, FetchFailure>;
    /// Returns the validated MIME type and image bytes for an avatar URL.
    fn avatar(&self, url: &str) -> Result<(String, Vec<u8>), String>;
}

pub struct GithubFetcher;

fn classify_status(status: u32, body: &[u8]) -> FetchFailure {
    if status == 403 || status == 429 {
        // Secondary rate limits arrive as 403/429 either way; both mean stop.
        return FetchFailure::RateLimited;
    }
    if status == 404 || status == 410 {
        return FetchFailure::NotFound;
    }
    let detail = std::str::from_utf8(body).ok()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .and_then(|value| value.get("message").and_then(Value::as_str).map(str::to_string))
        .map(|message| message.chars().filter(|ch| !ch.is_control()).take(160).collect::<String>())
        .filter(|message| !message.is_empty());
    FetchFailure::Transient(match detail {
        Some(message) => format!("GitHub returned HTTP {status}: {message}"),
        None => format!("GitHub returned HTTP {status}"),
    })
}

impl Fetcher for GithubFetcher {
    fn issue(&self, owner: &str, repo: &str, number: u64) -> Result<Value, FetchFailure> {
        let path = github::issue_api_path(owner, repo, number);
        let version = format!("X-GitHub-Api-Version: {}", github::API_VERSION);
        let response = crate::updater::http_get_with_headers(github::API_HOST, &path, github::ACCEPT_FULL, &[&version], MAX_ISSUE_BYTES)
            .map_err(|error| FetchFailure::Transient(format!("the GitHub metadata request failed: {error}")))?;
        if !(200..300).contains(&response.status) {
            return Err(classify_status(response.status, &response.body));
        }
        serde_json::from_slice(&response.body)
            .map_err(|_| FetchFailure::Transient("GitHub returned invalid JSON for the issue".into()))
    }

    fn avatar(&self, url: &str) -> Result<(String, Vec<u8>), String> {
        let parsed = url::Url::parse(url).map_err(|_| "An assignee avatar URL is invalid.".to_string())?;
        if parsed.scheme() != "https" || parsed.host_str() != Some(github::AVATAR_HOST) {
            return Err("An assignee avatar URL is not on GitHub's avatar host.".into());
        }
        let mut path = parsed.path().to_string();
        let mut query = parsed.query().map(str::to_string).unwrap_or_default();
        // Request a small render size; the popup shows avatars at 16px.
        if !query.is_empty() { query.push('&'); }
        query.push_str("s=64");
        path.push('?');
        path.push_str(&query);
        let response = crate::updater::http_get_with_headers(github::AVATAR_HOST, &path, "image/png,image/jpeg", &[], MAX_AVATAR_BYTES)
            .map_err(|error| format!("an assignee avatar could not be downloaded: {error}"))?;
        if !(200..300).contains(&response.status) {
            return Err(format!("an assignee avatar returned HTTP {}", response.status));
        }
        let mime = if response.body.starts_with(b"\x89PNG\r\n\x1a\n") {
            "image/png"
        } else if response.body.starts_with(b"\xff\xd8\xff") {
            "image/jpeg"
        } else {
            return Err("an assignee avatar was not a PNG or JPEG image".into());
        };
        if response.body.len() > MAX_AVATAR_BYTES {
            return Err("an assignee avatar is too large".into());
        }
        Ok((mime.to_string(), response.body))
    }
}

// ---------- Refresh ----------

fn matched_variants(urls: &[DiscoveredUrl]) -> BTreeMap<String, (IssueMatch, Vec<String>)> {
    let mut grouped: BTreeMap<String, (IssueMatch, Vec<String>)> = BTreeMap::new();
    for row in urls {
        let Some(matched) = github::match_issue_url(&row.url) else { continue };
        let entry = grouped.entry(matched.canonical.clone()).or_insert_with(|| (matched, Vec::new()));
        if !entry.1.contains(&row.url) && entry.1.len() < crate::web_embeds_css::MAX_URL_VARIANTS {
            entry.1.push(row.url.clone());
        }
    }
    grouped
}

fn entry_is_fresh(entry: &IssueEntry, at: u64) -> bool {
    let ttl = if entry.ok {
        SUCCESS_TTL_SECS
    } else if entry.kind.as_deref() == Some("rateLimited") {
        RATE_LIMIT_TTL_SECS
    } else {
        FAILURE_TTL_SECS
    };
    at >= entry.at && at - entry.at < ttl
}

fn api_access(install: &Path) -> Option<(String, String, u16)> {
    let data = crate::load_settings_data(install).ok()?;
    if data.pointer("/apiConnection/enabled").and_then(Value::as_bool) == Some(false) { return None; }
    if !crate::api_credential_path(install).ok()?.is_file() { return None; }
    let key = crate::read_saved_api_key_at(install).ok()?;
    let ip = crate::normalize_api_ip(data.pointer("/apiConnection/ip").and_then(Value::as_str)).ok()?;
    let port = data.pointer("/apiConnection/port").and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0).unwrap_or(31009);
    Some((key, ip, port))
}

pub struct RefreshSummary {
    pub discovered: usize,
    pub matched: usize,
    pub fetched: usize,
    pub reused: usize,
    pub failed: usize,
    pub discovery_error: Option<String>,
}

/// Refreshes discovery and metadata and publishes one complete cache snapshot.
/// CSS is rebuilt separately by callers; this function never touches custom.css.
pub(crate) fn refresh_cache_at(settings_root: &Path, install: &Path, fetcher: &(dyn Fetcher + Sync)) -> Result<RefreshSummary, String> {
    let _serialization = REFRESH_LOCK.lock().map_err(|_| "The Web Embeds refresh lock is unavailable.")?;
    let settings = read_settings_at(settings_root)?;
    let provider = provider_settings(&settings, PROVIDER_GITHUB_ISSUES);
    let mut cache = load_cache(settings_root);
    let at = now();
    let mut summary = RefreshSummary { discovered: 0, matched: 0, fetched: 0, reused: 0, failed: 0, discovery_error: None };

    if !provider.enabled {
        save_cache(settings_root, &cache)?;
        return Ok(summary);
    }

    // Discovery requires the enabled saved Anytype key. Without it the previous
    // discovery keeps rendering and refreshing, exactly as the brief allows.
    match api_access(install) {
        Some((key, ip, port)) => {
            match discover_bookmark_urls(&key, &ip, port) {
                Ok(urls) => {
                    summary.discovered = urls.len();
                    cache.discovery = DiscoveryCache { at, urls };
                }
                Err(error) => {
                    summary.discovery_error = Some(error.clone());
                    push_log(&mut cache, "warning", format!("Web Embeds bookmark discovery failed; keeping the previous URL list. {error}"));
                }
            }
        }
        None => {
            summary.discovery_error = None;
        }
    }

    let grouped = matched_variants(&cache.discovery.urls);
    summary.matched = grouped.len();
    let stale: Vec<(String, IssueMatch)> = grouped.iter()
        .filter(|(canonical, _)| cache.issues.get(*canonical).is_none_or(|entry| {
            // Entries validated without the hover layout cannot serve a
            // hover-enabled configuration; fetch them again with full data.
            !entry_is_fresh(entry, at) || (provider.hover_popup && !entry.hover)
        }))
        .map(|(canonical, (matched, _))| (canonical.clone(), matched.clone()))
        .collect();
    summary.reused = grouped.len() - stale.len();

    // Fetch stale issues in bounded parallel chunks. Once GitHub rate-limits one
    // request the rest of the batch is skipped instead of burning the quota.
    let rate_limited = AtomicBool::new(false);
    for chunk in stale.chunks(FETCH_CONCURRENCY) {
        if rate_limited.load(Ordering::Acquire) { break; }
        let results: Vec<(String, Result<Value, FetchFailure>)> = std::thread::scope(|scope| {
            let mut handles = Vec::new();
            for (canonical, matched) in chunk {
                if rate_limited.load(Ordering::Acquire) { break; }
                let limited = &rate_limited;
                handles.push((canonical, scope.spawn(move || {
                    if limited.load(Ordering::Acquire) {
                        return Err(FetchFailure::RateLimited);
                    }
                    let result = fetcher.issue(&matched.owner, &matched.repo, matched.number);
                    if matches!(result, Err(FetchFailure::RateLimited)) {
                        limited.store(true, Ordering::Release);
                    }
                    result
                })));
            }
            handles.into_iter().map(|(canonical, handle)| {
                let result = handle.join().unwrap_or_else(|_| Err(FetchFailure::Transient("the metadata task stopped unexpectedly".into())));
                (canonical.clone(), result)
            }).collect()
        });
        for (canonical, result) in results {
            let previous = cache.issues.get(&canonical);
            let previous_reason = previous.filter(|entry| !entry.ok).and_then(|entry| entry.reason.clone());
            match result {
                Ok(value) => {
                    let matched = &grouped[&canonical].0;
                    match github::validate_issue(&value, matched, provider.hover_popup) {
                        Ok(issue) => {
                            summary.fetched += 1;
                            cache.issues.insert(canonical.clone(), IssueEntry { at, ok: true, hover: provider.hover_popup, issue: Some(issue), reason: None, kind: None });
                        }
                        Err(reason) => {
                            summary.failed += 1;
                            let message = format!("the issue metadata is incomplete: {reason}");
                            if previous_reason.as_deref() != Some(message.as_str()) {
                                push_log(&mut cache, "warning", format!("Web Embeds keeps the standard bookmark for {canonical}: {message}"));
                            }
                            cache.issues.insert(canonical.clone(), IssueEntry { at, ok: false, hover: provider.hover_popup, issue: None, reason: Some(message), kind: Some("transient".into()) });
                        }
                    }
                }
                Err(failure) => {
                    summary.failed += 1;
                    let kind = match &failure {
                        FetchFailure::RateLimited => "rateLimited",
                        FetchFailure::NotFound => "notFound",
                        FetchFailure::Transient(_) => "transient",
                    };
                    let message = failure.describe();
                    if previous_reason.as_deref() != Some(message.as_str()) {
                        push_log(&mut cache, "warning", format!("Web Embeds keeps the standard bookmark for {canonical}: {message}"));
                    }
                    cache.issues.insert(canonical.clone(), IssueEntry { at, ok: false, hover: provider.hover_popup, issue: None, reason: Some(message), kind: Some(kind.into()) });
                }
            }
        }
    }

    // Avatars are required by the hover layout when assignees exist. They are
    // cached for a day and do not count against the API rate limit.
    if provider.hover_popup {
        let mut wanted: Vec<String> = cache.issues.values()
            .filter(|entry| entry.ok)
            .flat_map(|entry| entry.issue.iter().flat_map(|issue| issue.assignees.iter().map(|assignee| assignee.avatar_url.clone())))
            .collect();
        wanted.sort();
        wanted.dedup();
        for url in wanted {
            if cache.avatars.len() >= MAX_AVATAR_CACHE && !cache.avatars.contains_key(&url) { break; }
            let fresh = cache.avatars.get(&url).is_some_and(|entry| {
                !entry.failed && entry.data.is_some() && at >= entry.at && at - entry.at < AVATAR_TTL_SECS
            });
            if fresh { continue; }
            match fetcher.avatar(&url) {
                Ok((mime, bytes)) => {
                    use base64::Engine;
                    cache.avatars.insert(url, AvatarEntry {
                        at,
                        mime: Some(mime),
                        data: Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
                        failed: false,
                    });
                }
                Err(error) => {
                    cache.avatars.insert(url.clone(), AvatarEntry { at, mime: None, data: None, failed: true });
                    push_log(&mut cache, "warning", format!("Web Embeds could not load an assignee avatar: {error}"));
                }
            }
        }
        // Evict unreferenced avatars beyond the cache bound.
        let referenced: std::collections::BTreeSet<String> = cache.issues.values()
            .filter(|entry| entry.ok)
            .flat_map(|entry| entry.issue.iter().flat_map(|issue| issue.assignees.iter().map(|assignee| assignee.avatar_url.clone())))
            .collect();
        cache.avatars.retain(|url, _| referenced.contains(url));
    }

    // Entries outside the active discovery can never render — grouped derives
    // from the cached URL list, which survives key loss and failed discovery —
    // so pruning them only bounds cache growth without losing reusable data.
    cache.issues.retain(|canonical, _| grouped.contains_key(canonical));

    save_cache(settings_root, &cache)?;
    Ok(summary)
}

// ---------- CSS rendering for compiles ----------

fn avatar_data_uris(cache: &Cache, issue: &NormalizedIssue) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for assignee in &issue.assignees {
        if let Some(entry) = cache.avatars.get(&assignee.avatar_url) {
            if !entry.failed {
                if let (Some(mime), Some(data)) = (&entry.mime, &entry.data) {
                    map.insert(assignee.avatar_url.clone(), format!("data:{mime};base64,{data}"));
                }
            }
        }
    }
    map
}

/// Pure rendering input assembled from the published cache. Missing or corrupt
/// caches produce no embeds rather than failing the whole stylesheet.
pub(crate) fn render_cached_css(settings_directory: &Path) -> String {
    let Some(settings_root) = settings_directory.parent() else { return String::new() };
    let Ok(settings) = read_settings_at(settings_root) else { return String::new() };
    let provider = provider_settings(&settings, PROVIDER_GITHUB_ISSUES);
    if !provider.enabled { return String::new(); }
    let cache = load_cache(settings_root);
    let grouped = matched_variants(&cache.discovery.urls);
    let mut entries = Vec::new();
    for (canonical, (_, variants)) in &grouped {
        let Some(entry) = cache.issues.get(canonical) else { continue };
        if !entry.ok { continue; }
        // A hover-enabled layout must never render from data validated without
        // the hover requirements; the next refresh restores the embed.
        if provider.hover_popup && !entry.hover { continue; }
        let Some(issue) = &entry.issue else { continue };
        if entries.len() >= crate::web_embeds_css::MAX_EMBEDS { break; }
        entries.push(crate::web_embeds_css::EmbedEntry {
            urls: variants.clone(),
            issue: issue.clone(),
            avatars: if provider.hover_popup { avatar_data_uris(&cache, issue) } else { BTreeMap::new() },
            hover: provider.hover_popup,
        });
    }
    crate::web_embeds_css::render(&entries).unwrap_or_default()
}

// ---------- CSS rebuild ----------

pub(crate) fn rebuild_custom_css(install: &Path) -> Result<(), String> {
    let (_, _, css_path, _) = crate::save_paths(install)?;
    let runtime = crate::resolve_runtime_directory_for_install(install)?;
    let data = crate::load_settings_data(install)?;
    let css = crate::css::compile(&runtime, install, &data)?;
    crate::storage::write_atomic(&css_path, css.as_bytes())
}

// ---------- Tauri commands ----------

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|_| "The Web Embeds task stopped unexpectedly.")?
}

#[tauri::command]
pub async fn web_embeds_status() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        read_settings_at(&crate::settings_root_for_install(&install)?)
    }).await
}

#[tauri::command]
pub async fn configure_web_embeds(settings: Value) -> Result<Value, String> {
    blocking(move || {
        let _guard = crate::wait_save_guard("Wait for the current save before changing Web Embeds.")?;
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let root = crate::settings_root_for_install(&install)?;
        // Validate every known provider before anything is written.
        let Some(providers) = settings.get("providers").and_then(Value::as_array) else {
            return Err("The Web Embeds settings draft is invalid.".into());
        };
        if providers.len() > 64 { return Err("The Web Embeds settings draft is unsupported.".into()); }
        for provider in providers {
            if normalize_provider(provider).is_none() {
                return Err("The Web Embeds settings draft contains an invalid provider.".into());
            }
        }
        let normalized = read_settings_after_merge(&root, providers)?;
        write_settings_at(&root, &normalized)?;
        if let Err(error) = rebuild_custom_css(&install) {
            return Err(format!("Web Embeds settings were saved, but custom.css could not be rebuilt: {error}"));
        }
        Ok(normalized)
    }).await
}

fn read_settings_after_merge(settings_root: &Path, providers: &[Value]) -> Result<Value, String> {
    let current = read_settings_at(settings_root)?;
    let mut merged: Vec<Value> = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for provider in providers {
        if let Some(normalized) = normalize_provider(provider) {
            let id = normalized["id"].as_str().unwrap_or_default().to_string();
            if seen.insert(id) { merged.push(normalized); }
        }
    }
    // Preserve providers the running version does not know yet.
    if let Some(existing) = current.get("providers").and_then(Value::as_array) {
        for provider in existing {
            let id = provider["id"].as_str().unwrap_or_default();
            if !seen.contains(id) {
                seen.insert(id.to_string());
                merged.push(provider.clone());
            }
        }
    }
    merged.sort_by_key(|provider| if provider["id"] == PROVIDER_GITHUB_ISSUES { 0 } else { 1 });
    Ok(json!({"formatVersion": FORMAT_VERSION, "providers": merged}))
}

#[tauri::command]
pub async fn refresh_web_embeds() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let root = crate::settings_root_for_install(&install)?;
        let fetcher = GithubFetcher;
        // Network fetching must not hold the save lock: it can take minutes
        // and settings saves have to stay responsive. Only the final CSS
        // rebuild, which is local and fast, serializes with saves.
        let summary = refresh_cache_at(&root, &install, &fetcher)?;
        let css_error = crate::wait_save_guard("Wait for the current save before refreshing Web Embeds.")
            .and_then(|_guard| rebuild_custom_css(&install))
            .err();
        Ok(json!({
            "discovered": summary.discovered,
            "matched": summary.matched,
            "fetched": summary.fetched,
            "reused": summary.reused,
            "failed": summary.failed,
            "discoveryError": summary.discovery_error,
            "cssError": css_error,
        }))
    }).await
}

#[tauri::command]
pub async fn web_embeds_log() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let root = crate::settings_root_for_install(&install)?;
        let cache = load_cache(&root);
        Ok(json!(cache.log.iter().map(|row| json!({
            "id": row.id,
            "at": row.at,
            "level": row.level,
            "message": row.message,
        })).collect::<Vec<_>>()))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture(name: &str) -> PathBuf {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
            .join(".test-run").join(format!("web-embeds-{name}-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn complete_issue_json(number: u64) -> Value {
        json!({
            "number": number,
            "html_url": format!("https://github.com/anyproto/anytype-ts/issues/{number}"),
            "title": "A real issue",
            "state": "open",
            "state_reason": null,
            "user": {"login": "octocat"},
            "created_at": "2026-01-04T10:30:00Z",
            "updated_at": "2026-01-05T11:00:00Z",
            "closed_at": null,
            "comments": 0,
            "locked": false,
            "active_lock_reason": null,
            "body_text": "body",
            "labels": [],
            "assignees": [],
            "milestone": null,
            "status": null,
            "type": null
        })
    }

    struct FakeFetcher {
        issues: BTreeMap<u64, Result<Value, FetchFailure>>,
        pub calls: std::sync::Mutex<Vec<u64>>,
    }

    impl Fetcher for FakeFetcher {
        fn issue(&self, _owner: &str, _repo: &str, number: u64) -> Result<Value, FetchFailure> {
            self.calls.lock().unwrap().push(number);
            self.issues.get(&number).cloned().unwrap_or(Err(FetchFailure::NotFound))
        }
        fn avatar(&self, _url: &str) -> Result<(String, Vec<u8>), String> {
            Err("no avatars in fixtures".into())
        }
    }

    fn write_install(root: &Path) -> PathBuf {
        let install = root.join("install");
        fs::create_dir_all(install.join("blob")).unwrap();
        let mut data = json!({"installDirectory": install});
        crate::apply_settings(&mut data, &install, &crate::SettingsDraft::default());
        fs::write(install.join("blob/data.json"), serde_json::to_vec(&data).unwrap()).unwrap();
        install
    }

    #[test]
    fn settings_normalize_defaults_and_merge_unknown_providers() {
        let root = fixture("settings");
        let settings = read_settings_at(&root).unwrap();
        let provider = provider_settings(&settings, PROVIDER_GITHUB_ISSUES);
        assert!(provider.enabled && provider.hover_popup);
        write_settings_at(&root, &json!({"formatVersion":1,"providers":[
            {"id":"github-issues","enabled":false,"options":{"hoverPopup":false}},
            {"id":"future-provider","enabled":true,"options":{"future":true}}
        ]})).unwrap();
        let settings = read_settings_at(&root).unwrap();
        let provider = provider_settings(&settings, PROVIDER_GITHUB_ISSUES);
        assert!(!provider.enabled && !provider.hover_popup);
        let future = settings["providers"].as_array().unwrap().iter().find(|row| row["id"] == "future-provider").unwrap();
        assert_eq!(future["options"]["future"], json!(true));
    }

    #[test]
    fn refresh_fetches_validates_and_caches_failures() {
        let root = fixture("refresh");
        let install = write_install(&root);
        let cache_dir = root.join("cache");
        fs::create_dir_all(&cache_dir).unwrap();
        let discovery = Cache {
            version: CACHE_VERSION,
            discovery: DiscoveryCache {
                at: 1,
                urls: vec![
                    DiscoveredUrl { url: "https://github.com/anyproto/anytype-ts/issues/123".into(), object_id: "a".into(), space_id: "s".into() },
                    DiscoveredUrl { url: "https://github.com/anyproto/anytype-ts/issues/123#issuecomment-1".into(), object_id: "b".into(), space_id: "s".into() },
                    DiscoveredUrl { url: "https://github.com/anyproto/anytype-ts/issues/404".into(), object_id: "c".into(), space_id: "s".into() },
                    DiscoveredUrl { url: "https://example.com/not-github".into(), object_id: "d".into(), space_id: "s".into() },
                ],
            },
            ..Cache::default()
        };
        save_cache(&root, &discovery).unwrap();
        let fetcher = FakeFetcher {
            issues: BTreeMap::from([(123, Ok(complete_issue_json(123)))]),
            calls: Mutex::new(Vec::new()),
        };
        let summary = refresh_cache_at(&root, &install, &fetcher).unwrap();
        assert_eq!(summary.matched, 2);
        assert_eq!(summary.fetched, 1);
        assert_eq!(summary.failed, 1);
        let cache = load_cache(&root);
        assert!(cache.issues["https://github.com/anyproto/anytype-ts/issues/123"].ok);
        assert!(!cache.issues["https://github.com/anyproto/anytype-ts/issues/404"].ok);
        assert!(cache.log.iter().any(|row| row.message.contains("issues/404")));
        // A second refresh within the TTL reuses the cache without new fetches.
        let calls = fetcher.calls.lock().unwrap().len();
        let summary = refresh_cache_at(&root, &install, &fetcher).unwrap();
        assert_eq!(fetcher.calls.lock().unwrap().len(), calls);
        assert_eq!(summary.reused, 2);
    }

    #[test]
    fn render_cached_css_targets_grouped_variants() {
        let root = fixture("render");
        let discovery = Cache {
            version: CACHE_VERSION,
            discovery: DiscoveryCache {
                at: 1,
                urls: vec![
                    DiscoveredUrl { url: "https://github.com/anyproto/anytype-ts/issues/123".into(), object_id: "a".into(), space_id: "s".into() },
                    DiscoveredUrl { url: "https://github.com/anyproto/anytype-ts/issues/123#issuecomment-1".into(), object_id: "b".into(), space_id: "s".into() },
                ],
            },
            ..Cache::default()
        };
        save_cache(&root, &discovery).unwrap();
        let mut cache = load_cache(&root);
        let issue = github::validate_issue(&complete_issue_json(123), &github::match_issue_url("https://github.com/anyproto/anytype-ts/issues/123").unwrap(), true).unwrap();
        cache.issues.insert("https://github.com/anyproto/anytype-ts/issues/123".into(), IssueEntry {
            at: 1, ok: true, hover: true, issue: Some(issue), reason: None, kind: None,
        });
        save_cache(&root, &cache).unwrap();
        let settings_dir = root.join("Settings");
        fs::create_dir_all(&settings_dir).unwrap();
        let css = render_cached_css(&settings_dir);
        assert!(css.contains("GitHub"));
        assert!(css.contains("data:image/svg+xml;base64,"));
        // The comment variant must appear in an attribute selector.
        assert!(css.contains("#issuecomment-1"), "the comment URL variant must be targeted too");
        // Disabling the provider removes all generated CSS.
        write_settings_at(&root, &json!({"formatVersion":1,"providers":[{"id":"github-issues","enabled":false,"options":{"hoverPopup":true}}]})).unwrap();
        assert!(render_cached_css(&settings_dir).is_empty());
    }

    #[test]
    fn grouped_variants_keep_original_spellings() {
        let grouped = matched_variants(&[
            DiscoveredUrl { url: "https://github.com/Owner/Repo/issues/5".into(), object_id: "a".into(), space_id: "s".into() },
            DiscoveredUrl { url: "https://github.com/owner/repo/issues/5/".into(), object_id: "b".into(), space_id: "s".into() },
        ]);
        assert_eq!(grouped.len(), 1);
        let (_, variants) = grouped.values().next().unwrap();
        assert_eq!(variants.len(), 2);
    }
}
