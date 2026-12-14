//! Web Embeds for Anytype bookmarks: discovery, metadata caching, refresh
//! orchestration, settings, and log surfacing. Rendering never blocks compiles
//! on network access; refreshes publish a complete cache snapshot atomically
//! and then rebuild custom.css from it.

use crate::web_embeds_custom::{self as custom, CustomMatch, NormalizedCustomEmbed};
use crate::web_embeds_github::{
    self as github, CommitMatch, FetchFailure, IssueMatch, NormalizedCommit, NormalizedIssue,
    NormalizedPullRequest, NormalizedRepository, PullMatch, RepositoryMatch,
};
use crate::web_embeds_http::PublicHttpResponse;
use crate::web_embeds_social::{
    self as social, BlueskyMatch, NormalizedSocialPost, NormalizedYouTubeVideo, NsfwFilter, XMatch,
    YouTubeMatch,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub const PROVIDER_GITHUB_ISSUES: &str = "github-issues";
pub const PROVIDER_GITHUB_COMMITS: &str = "github-commits";
pub const PROVIDER_GITHUB_PULLS: &str = "github-pull-requests";
pub const PROVIDER_GITHUB_REPOSITORIES: &str = "github-repositories";
pub const PROVIDER_YOUTUBE: &str = "youtube-videos";
pub const PROVIDER_BLUESKY: &str = "bluesky-posts";
pub const PROVIDER_X: &str = "x-posts";
pub const PROVIDER_CUSTOM: &str = "custom-websites";

pub const PROVIDER_IDS: [&str; 8] = [
    PROVIDER_GITHUB_ISSUES,
    PROVIDER_GITHUB_COMMITS,
    PROVIDER_GITHUB_PULLS,
    PROVIDER_GITHUB_REPOSITORIES,
    PROVIDER_YOUTUBE,
    PROVIDER_BLUESKY,
    PROVIDER_X,
    PROVIDER_CUSTOM,
];

const FORMAT_VERSION: u64 = 1;
const CACHE_VERSION: u32 = 2;
const MAX_DISCOVERY_URLS: usize = 5000;
const MAX_LOG_ENTRIES: usize = 100;
const MAX_AVATAR_CACHE: usize = 300;
const MAX_METADATA_BYTES: usize = 2 * 1024 * 1024;
const SUCCESS_TTL_SECS: u64 = 30 * 60;
const FAILURE_TTL_SECS: u64 = 15 * 60;
const RATE_LIMIT_TTL_SECS: u64 = 60 * 60;
const AVATAR_TTL_SECS: u64 = 24 * 60 * 60;
const FETCH_CONCURRENCY: usize = 6;

static REFRESH_LOCK: Mutex<()> = Mutex::new(());

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_secs())
        .unwrap_or(0)
}

// ---------- Settings ----------

fn settings_path(settings_root: &Path) -> PathBuf {
    settings_root.join("Settings").join("web-embeds.json")
}

fn normalize_provider(value: &Value) -> Option<Value> {
    let id = value.get("id").and_then(Value::as_str)?;
    if id.chars().any(|ch| ch.is_control()) || id.len() > 64 || id.trim().is_empty() {
        return None;
    }
    let mut provider = Map::new();
    provider.insert("id".into(), json!(id));
    provider.insert(
        "enabled".into(),
        json!(value
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true)),
    );
    let mut options = Map::new();
    let bool_option = |key: &str, default: bool| {
        value
            .pointer(&format!("/options/{key}"))
            .and_then(Value::as_bool)
            .unwrap_or(default)
    };
    let attachment_limit = || {
        value
            .pointer("/options/attachmentLimit")
            .and_then(Value::as_u64)
            .unwrap_or(1)
            .min(3)
    };
    match id {
        PROVIDER_GITHUB_ISSUES | PROVIDER_GITHUB_PULLS => {
            options.insert("hoverPopup".into(), json!(bool_option("hoverPopup", true)));
        }
        PROVIDER_YOUTUBE => {
            // Simplified cards are the default; expanded cards use only counts
            // that are explicitly present in public watch-page metadata.
            options.insert("showCounts".into(), json!(bool_option("showCounts", false)));
        }
        PROVIDER_BLUESKY | PROVIDER_X => {
            options.insert("attachmentLimit".into(), json!(attachment_limit()));
            let filter = value
                .pointer("/options/nsfwFilter")
                .and_then(Value::as_str)
                .unwrap_or("dontRender");
            let filter = match filter {
                "blur" => "blur",
                "none" | "noFilter" => "none",
                _ => "dontRender",
            };
            options.insert("nsfwFilter".into(), json!(filter));
        }
        PROVIDER_CUSTOM => {
            options.insert("attachmentLimit".into(), json!(attachment_limit()));
        }
        PROVIDER_GITHUB_COMMITS | PROVIDER_GITHUB_REPOSITORIES => {}
        _ => {
            if let Some(saved) = value.get("options").and_then(Value::as_object) {
                // Unknown future providers keep their options verbatim for forward compatibility.
                options = saved.clone();
            }
        }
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
            let value: Value =
                serde_json::from_slice(bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes))
                    .map_err(|_| "The Web Embeds settings file is invalid JSON.".to_string())?;
            if value
                .get("formatVersion")
                .and_then(Value::as_u64)
                .unwrap_or(FORMAT_VERSION)
                != FORMAT_VERSION
            {
                return Err("The Web Embeds settings file has an unsupported format.".into());
            }
            if let Some(rows) = value
                .as_array()
                .or_else(|| value.get("providers").and_then(Value::as_array))
            {
                if rows.len() > 64 {
                    return Err("The Web Embeds settings file is unsupported.".into());
                }
                for row in rows {
                    if let Some(provider) = normalize_provider(row) {
                        let id = provider["id"].as_str().unwrap_or_default().to_string();
                        if seen.insert(id) {
                            providers.push(provider);
                        }
                    }
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Could not read the Web Embeds settings: {error}")),
    }
    for id in PROVIDER_IDS {
        if seen.contains(id) {
            continue;
        }
        providers.push(normalize_provider(&json!({"id":id})).unwrap());
    }
    providers.sort_by_key(|provider| {
        PROVIDER_IDS
            .iter()
            .position(|id| *id == provider["id"])
            .map(|index| index + 1)
            .unwrap_or(PROVIDER_IDS.len() + 1)
    });
    Ok(json!({"formatVersion": FORMAT_VERSION, "providers": providers}))
}

pub fn write_settings_at(settings_root: &Path, settings: &Value) -> Result<(), String> {
    let path = settings_path(settings_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            format!("Could not prepare the Web Embeds settings folder: {error}")
        })?;
    }
    crate::reject_reparse_component(&path)?;
    // Keep the command envelope separate from the on-disk provider list.
    // Older Settings files use the envelope and are still accepted above.
    let rows = settings
        .get("providers")
        .and_then(Value::as_array)
        .ok_or("Missing Web Embeds providers.")?;
    let mut bytes = serde_json::to_vec_pretty(rows)
        .map_err(|_| "Could not encode the Web Embeds settings.".to_string())?;
    bytes.push(b'\n');
    crate::storage::write_atomic(&path, &bytes)
}

fn provider_row<'a>(settings: &'a Value, id: &str) -> Option<&'a Value> {
    settings
        .get("providers")
        .and_then(Value::as_array)?
        .iter()
        .find(|provider| provider.get("id").and_then(Value::as_str) == Some(id))
}

fn provider_enabled(settings: &Value, id: &str) -> bool {
    provider_row(settings, id)
        .and_then(|row| row.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(true)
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
#[serde(rename_all = "camelCase", tag = "type", content = "data")]
pub enum EmbedPayload {
    Issue(NormalizedIssue),
    Commit(NormalizedCommit),
    PullRequest(NormalizedPullRequest),
    Repository(NormalizedRepository),
    YouTube(NormalizedYouTubeVideo),
    SocialPost(NormalizedSocialPost),
    Custom(NormalizedCustomEmbed),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataEntry {
    pub at: u64,
    pub ok: bool,
    pub provider: String,
    /// Provider settings that affect validation or normalization. Changing
    /// them invalidates the entry even inside the ordinary TTL.
    #[serde(default)]
    pub config: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<EmbedPayload>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// `rateLimited`, `notFound`, or `transient`; controls retry backoff.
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
    github_credentials_modified: Option<std::time::SystemTime>,
    #[serde(default)]
    discovery: DiscoveryCache,
    #[serde(default)]
    entries: BTreeMap<String, MetadataEntry>,
    #[serde(default)]
    backoff: BTreeMap<String, u64>,
    #[serde(default)]
    avatars: BTreeMap<String, AvatarEntry>,
    #[serde(default)]
    log: Vec<LogRow>,
}

fn load_cache(settings_root: &Path) -> Cache {
    let path = cache_path(settings_root);
    let parsed = fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Cache>(&bytes).ok());
    match parsed {
        // Keep discovery and image data from the issue-only cache. The old
        // issue records lack a provider key and are revalidated on refresh.
        Some(mut cache) if matches!(cache.version, 1 | CACHE_VERSION) => {
            cache.version = CACHE_VERSION;
            // A saved or removed PAT changes which repositories are visible.
            let modified = settings_root.join("Settings")
                .join(crate::settings_store::GITHUB_CREDENTIAL_FILE)
                .symlink_metadata()
                .and_then(|metadata| metadata.modified()).ok();
            if cache.github_credentials_modified != modified {
                cache.entries.retain(|_, entry| !entry.provider.starts_with("github-"));
                cache.github_credentials_modified = modified;
            }
            // Older versions rejected X posts without a public repost count.
            const OLD_X_FAILURE: &str = "the X post has no verified repost count";
            cache.entries.retain(|_, entry| entry.reason.as_deref() != Some(OLD_X_FAILURE));
            cache.log.retain(|row| !row.message.ends_with(OLD_X_FAILURE));
            cache
        }
        _ => Cache {
            version: CACHE_VERSION,
            ..Cache::default()
        },
    }
}

fn save_cache(settings_root: &Path, cache: &Cache) -> Result<(), String> {
    let path = cache_path(settings_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not prepare the Web Embeds cache folder: {error}"))?;
    }
    crate::reject_reparse_component(&path)?;
    let mut bytes = serde_json::to_vec_pretty(cache)
        .map_err(|_| "Could not encode the Web Embeds cache.".to_string())?;
    bytes.push(b'\n');
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("The Web Embeds cache is too large to publish safely.".into());
    }
    crate::storage::write_atomic(&path, &bytes)
}

// Older log rows only stored the message, including the canonical URL.
fn custom_warning(message: &str) -> bool {
    message.starts_with("Web Embeds keeps the standard bookmark because a custom website image")
        || message.strip_prefix("Web Embeds keeps the standard bookmark for ")
            .and_then(|rest| rest.split_once(": "))
            .is_some_and(|(url, _)| Target::parse(url, false).is_none())
}

fn push_log(cache: &mut Cache, level: &str, message: String) {
    let at = now();
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(message.as_bytes());
    let id = format!(
        "we-{}-{at}-{}",
        crate::session_log::started_at(),
        &digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()[..8]
    );
    if cache.log.iter().any(|row| row.id == id) {
        return;
    }
    cache.log.push(LogRow {
        id,
        at,
        level: level.into(),
        message,
    });
    if cache.log.len() > MAX_LOG_ENTRIES {
        let overflow = cache.log.len() - MAX_LOG_ENTRIES;
        cache.log.drain(0..overflow);
    }
}

// ---------- Discovery ----------

fn full_string(row: &Value, key: &str) -> Option<String> {
    row.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|value| !value.is_empty())
}

fn bookmark_type_key(types: &[Value]) -> Option<String> {
    types
        .iter()
        .find(|row| {
            row.get("key")
                .and_then(Value::as_str)
                .is_some_and(|key| key.eq_ignore_ascii_case("bookmark"))
                || row
                    .get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|name| name.eq_ignore_ascii_case("bookmark"))
        })
        .and_then(|row| row.get("key").and_then(Value::as_str).map(str::to_string))
        .or_else(|| {
            types
                .iter()
                .any(|row| {
                    row.get("name")
                        .and_then(Value::as_str)
                        .is_some_and(|name| name.eq_ignore_ascii_case("bookmark"))
                })
                .then(|| "bookmark".to_string())
        })
}

fn is_archived(value: &Value) -> bool {
    [
        "/archived",
        "/is_archived",
        "/isArchived",
        "/object/archived",
        "/document/archived",
        "/properties/archived",
        "/properties/is_archived",
        "/properties/isArchived",
    ]
    .iter()
    .any(|path| value.pointer(path).and_then(Value::as_bool) == Some(true))
}

fn object_url(row: &Value) -> Option<String> {
    let raw = crate::api::object_property(row, "source", "Source")?;
    let value = crate::api::property_value(raw).ok().flatten()?;
    let url = value.as_str()?.trim();
    if url.len() > 2048 || !(url.starts_with("https://") || url.starts_with("http://")) {
        return None;
    }
    Some(url.to_string())
}

/// Read-only discovery of every unarchived bookmark object's source URL across
/// the spaces the API key can read. All-or-nothing: a partial space list must
/// never make bookmarks look deleted.
pub(crate) fn discover_bookmark_urls(
    api_key: &str,
    ip: &str,
    port: u16,
) -> Result<Vec<DiscoveredUrl>, String> {
    let spaces = crate::api::paged(api_key, ip, port, "GET", "/v2/spaces?ids=full", None)?;
    let mut discovered = Vec::new();
    for space in &spaces {
        let Some(space_id) = full_string(space, "id") else {
            continue;
        };
        let escaped = crate::api::encode_segment(&space_id);
        let types = crate::api::paged(
            api_key,
            ip,
            port,
            "GET",
            &format!("/v2/spaces/{escaped}/types"),
            None,
        )?;
        let Some(type_key) = bookmark_type_key(&types) else {
            continue;
        };
        let rows = crate::api::paged(
            api_key,
            ip,
            port,
            "POST",
            &format!("/v2/spaces/{escaped}/search?ids=full"),
            Some(&json!({"type": type_key, "fields": ["source", "name"]})),
        )?;
        for row in rows {
            if is_archived(&row) {
                continue;
            }
            let Some(url) = object_url(&row) else {
                continue;
            };
            discovered.push(DiscoveredUrl {
                url,
                object_id: full_string(&row, "id").unwrap_or_default(),
                space_id: space_id.clone(),
            });
            if discovered.len() > MAX_DISCOVERY_URLS {
                return Err(
                    "There are more Anytype bookmarks than Web Embeds can process safely.".into(),
                );
            }
        }
    }
    discovered.sort_by(|left, right| left.url.cmp(&right.url));
    discovered.dedup_by(|left, right| left.url == right.url && left.object_id == right.object_id);
    Ok(discovered)
}

// ---------- Fetching ----------

use crate::web_embeds_css as css;
use crate::web_embeds_http as http;

pub trait Fetcher: Sync {
    fn get(&self, url: &str, accept: &str, cap: usize) -> Result<PublicHttpResponse, FetchFailure>;
    fn image(&self, url: &str) -> Result<(String, Vec<u8>), String>;
}

pub struct PublicFetcher;

impl Fetcher for PublicFetcher {
    fn get(&self, url: &str, accept: &str, cap: usize) -> Result<PublicHttpResponse, FetchFailure> {
        let github_path = url.strip_prefix("https://api.github.com/")
            .filter(|_| accept == github::ACCEPT_FULL);
        let response = if let Some(path) = github_path {
            crate::github_auth::get(&format!("/{path}"), accept, cap).map_err(|error| {
                if crate::github_auth::blocked_until().is_some() { FetchFailure::RateLimited }
                else { FetchFailure::Transient(error) }
            })?
        } else {
            http::get(url, accept, cap).map_err(FetchFailure::Transient)?
        };
        match response.status {
            200 | 204 => Ok(response),
            403 if github_path.is_some() && crate::github_auth::blocked_until().is_none() =>
                Err(FetchFailure::Transient("GitHub denied access to this resource".into())),
            403 | 429 => Err(FetchFailure::RateLimited),
            404 | 410 => Err(FetchFailure::NotFound),
            status => Err(FetchFailure::Transient(format!(
                "metadata returned HTTP {status}"
            ))),
        }
    }

    fn image(&self, url: &str) -> Result<(String, Vec<u8>), String> {
        http::image(url)
    }
}

enum Target {
    Issue(IssueMatch),
    Commit(CommitMatch),
    Pull(PullMatch),
    Repository(RepositoryMatch),
    Video(YouTubeMatch),
    Bluesky(BlueskyMatch),
    X(XMatch),
    Custom(CustomMatch),
}

impl Target {
    fn parse(url: &str, allow_custom: bool) -> Option<Self> {
        github::match_issue_url(url)
            .map(Self::Issue)
            .or_else(|| github::match_commit_url(url).map(Self::Commit))
            .or_else(|| github::match_pull_url(url).map(Self::Pull))
            .or_else(|| github::match_repository_url(url).map(Self::Repository))
            .or_else(|| social::match_youtube_url(url).map(Self::Video))
            .or_else(|| social::match_bluesky_url(url).map(Self::Bluesky))
            .or_else(|| social::match_x_url(url).map(Self::X))
            .or_else(|| {
                if allow_custom {
                    custom::match_custom_url(url).map(Self::Custom)
                } else {
                    None
                }
            })
    }

    fn identity(&self) -> (&'static str, &str) {
        match self {
            Self::Issue(m) => (PROVIDER_GITHUB_ISSUES, &m.canonical),
            Self::Commit(m) => (PROVIDER_GITHUB_COMMITS, &m.canonical),
            Self::Pull(m) => (PROVIDER_GITHUB_PULLS, &m.canonical),
            Self::Repository(m) => (PROVIDER_GITHUB_REPOSITORIES, &m.canonical),
            Self::Video(m) => (PROVIDER_YOUTUBE, &m.canonical),
            Self::Bluesky(m) => (PROVIDER_BLUESKY, &m.canonical),
            Self::X(m) => (PROVIDER_X, &m.canonical),
            Self::Custom(m) => (PROVIDER_CUSTOM, &m.canonical),
        }
    }

    fn quota(&self) -> String {
        match self {
            Self::Issue(_) | Self::Commit(_) | Self::Pull(_) | Self::Repository(_) => {
                github::API_HOST.into()
            }
            Self::Custom(m) => url::Url::parse(&m.canonical)
                .unwrap()
                .origin()
                .ascii_serialization(),
            _ => self.identity().0.into(),
        }
    }

    fn fetch(&self, fetcher: &dyn Fetcher, options: &Value) -> Result<EmbedPayload, FetchFailure> {
        use FetchFailure::Transient;
        let hover = options["hoverPopup"] == true;
        let limit = options["attachmentLimit"].as_u64().unwrap_or(1).min(3) as usize;
        let filter = NsfwFilter::parse(options["nsfwFilter"].as_str().unwrap_or_default());
        let json = |response: &PublicHttpResponse| {
            serde_json::from_slice::<Value>(&response.body)
                .map_err(|_| Transient("invalid public JSON metadata".into()))
        };
        let api = |path: String| {
            fetcher.get(
                &format!("https://{}{path}", github::API_HOST),
                github::ACCEPT_FULL,
                MAX_METADATA_BYTES,
            )
        };
        let gh = |path| json(&api(path)?);
        let post =
            |url: String| json(&fetcher.get(&url, "application/json", MAX_METADATA_BYTES)?);
        match self {
            Self::Issue(m) => {
                let value = gh(github::issue_api_path(&m.owner, &m.repo, m.number))?;
                github::validate_issue(&value, m, hover).map(EmbedPayload::Issue)
            }
            Self::Commit(m) => {
                let value = gh(github::commit_api_path(&m.owner, &m.repo, &m.sha))?;
                let branch = match gh(github::commit_branch_heads_api_path(
                    &m.owner, &m.repo, &m.sha,
                )) {
                    Ok(heads) => github::validate_branch_heads(&heads).ok().flatten(),
                    Err(FetchFailure::RateLimited) => return Err(FetchFailure::RateLimited),
                    Err(_) => None,
                };
                github::validate_commit(&value, m, branch).map(EmbedPayload::Commit)
            }
            Self::Pull(m) => {
                let value = gh(github::pull_api_path(&m.owner, &m.repo, m.number))?;
                // A token that can read the PR may lack access to its check runs.
                // Workflow runs overlap with checks, so never add the two counts.
                let checks = value
                    .pointer("/head/sha")
                    .and_then(Value::as_str)
                    .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                    .and_then(|sha| {
                        let full = || -> Result<github::CheckSummary, FetchFailure> {
                            let runs = gh(github::check_runs_api_path(&m.owner, &m.repo, sha))?;
                            let runs = github::validate_check_runs(&runs).map_err(Transient)?;
                            let statuses = gh(github::commit_status_api_path(&m.owner, &m.repo, sha))?;
                            let statuses = github::validate_commit_statuses(&statuses).map_err(Transient)?;
                            Ok(github::combine_checks(runs, statuses))
                        };
                        match full() {
                            Ok(summary) => Some(summary),
                            Err(FetchFailure::RateLimited) => None,
                            Err(_) => {
                                let workflows = gh(github::workflow_runs_api_path(&m.owner, &m.repo, sha)).ok()?;
                                github::validate_workflow_runs(&workflows, sha).ok()
                            }
                        }
                    })
                    .unwrap_or(github::CheckSummary {
                        actions_only: false,
                        completed: 0,
                        total: 0,
                        state: github::CheckState::Unavailable,
                    });
                github::validate_pull_request(&value, m, checks, hover)
                    .map(EmbedPayload::PullRequest)
            }
            Self::Repository(m) => {
                let value = gh(github::repository_api_path(&m.owner, &m.repo))?;
                let count = api(github::contributors_api_path(&m.owner, &m.repo))
                    .ok().and_then(|page| contributor_count(&page).ok());
                github::validate_repository(&value, m, count).map(EmbedPayload::Repository)
            }
            Self::Video(m) => {
                let page = fetcher.get(&m.canonical, "text/html", 3 * 1024 * 1024)?;
                let video = social::validate_youtube_html(html(&page)?, m).map_err(Transient)?;
                if options["showCounts"] == true
                    && [video.views, video.likes, video.dislikes, video.comments].contains(&None)
                {
                    return Err(Transient(
                        "YouTube did not publish all expanded counts, including dislikes".into(),
                    ));
                }
                Ok(EmbedPayload::YouTube(video))
            }
            Self::Bluesky(m) => social::validate_bluesky_thread(
                &post(social::bluesky_endpoint(m))?,
                m,
                limit,
                filter,
            )
            .map(EmbedPayload::SocialPost),
            Self::X(m) => social::validate_x_post(&post(social::x_endpoint(m))?, m, limit, filter)
                .map(EmbedPayload::SocialPost),
            Self::Custom(m) => {
                let page = fetcher.get(&m.canonical, "text/html", 768 * 1024)?;
                custom::validate_custom_html(html(&page)?, &page.effective_url, limit)
                    .map(EmbedPayload::Custom)
            }
        }
        .map_err(Transient)
    }
}

fn html(page: &PublicHttpResponse) -> Result<&str, FetchFailure> {
    if !http::header(&page.headers, "content-type").is_some_and(|s| {
        s.split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .eq_ignore_ascii_case("text/html")
    }) {
        return Err(FetchFailure::Transient("expected an HTML document".into()));
    }
    std::str::from_utf8(&page.body)
        .map_err(|_| FetchFailure::Transient("invalid UTF-8 document".into()))
}

// The contributors request asks for exactly one row per page. Only the
// last page number is a count. Never treat a next-page link as a total.
fn contributor_count(page: &PublicHttpResponse) -> Result<u64, String> {
    if page.status == 204 {
        return Ok(0);
    }
    let rows: Vec<Value> =
        serde_json::from_slice(&page.body).map_err(|_| "invalid contributor response")?;
    if rows.len() > 1 {
        return Err("unexpected contributor page size".into());
    }
    let Some(values) = page.headers.get("link") else {
        return Ok(rows.len() as u64);
    };
    let links = values.join(",");
    links
        .split(',')
        .find(|link| link.contains("rel=\"last\""))
        .and_then(|link| link.trim().strip_prefix('<')?.split_once('>'))
        .and_then(|(raw, _)| url::Url::parse(raw).ok())
        .and_then(|url| url.query_pairs().find(|(k, _)| k == "page")?.1.parse().ok())
        .filter(|n| *n > 1 && rows.len() == 1)
        .ok_or_else(|| "GitHub did not publish a verifiable contributor count".into())
}

type Groups = BTreeMap<String, (Target, Vec<String>)>;
fn matched_variants(urls: &[DiscoveredUrl], settings: &Value, allow_custom: bool) -> Groups {
    let mut grouped = Groups::new();
    for row in urls {
        let Some(target) = Target::parse(&row.url, allow_custom) else {
            continue;
        };
        let (id, canonical) = target.identity();
        if !provider_enabled(settings, id) {
            continue;
        }
        let entry = grouped
            .entry(canonical.to_string())
            .or_insert_with(|| (target, Vec::new()));
        if !entry.1.contains(&row.url) && entry.1.len() < css::MAX_URL_VARIANTS {
            entry.1.push(row.url.clone());
        }
    }
    grouped
}

fn entry_is_fresh(entry: &MetadataEntry, at: u64) -> bool {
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
    if data
        .pointer("/apiConnection/enabled")
        .and_then(Value::as_bool)
        == Some(false)
    {
        return None;
    }
    if !crate::api_credential_path(install).ok()?.is_file() {
        return None;
    }
    let key = crate::read_saved_api_key_at(install).ok()?;
    let ip =
        crate::normalize_api_ip(data.pointer("/apiConnection/ip").and_then(Value::as_str)).ok()?;
    let port = data
        .pointer("/apiConnection/port")
        .and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok())
        .filter(|port| *port > 0)
        .unwrap_or(31009);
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
pub(crate) fn refresh_cache_at(
    settings_root: &Path,
    install: &Path,
    fetcher: &(dyn Fetcher + Sync),
) -> Result<RefreshSummary, String> {
    let _serialization = REFRESH_LOCK
        .lock()
        .map_err(|_| "The Web Embeds refresh lock is unavailable.")?;
    let settings = read_settings_at(settings_root)?;
    let access = api_access(install);
    let allow_custom = access.is_some() && provider_enabled(&settings, PROVIDER_CUSTOM);
    let mut cache = load_cache(settings_root);
    let at = now();
    let mut summary = RefreshSummary {
        discovered: 0,
        matched: 0,
        fetched: 0,
        reused: 0,
        failed: 0,
        discovery_error: None,
    };

    if !PROVIDER_IDS
        .iter()
        .any(|id| provider_enabled(&settings, id) && (*id != PROVIDER_CUSTOM || allow_custom))
    {
        save_cache(settings_root, &cache)?;
        return Ok(summary);
    }

    // Discovery requires the enabled saved Anytype key. Without it the previous
    // discovery keeps rendering and refreshing, exactly as the brief allows.
    match access {
        Some((key, ip, port)) => match discover_bookmark_urls(&key, &ip, port) {
            Ok(urls) => {
                summary.discovered = urls.len();
                cache.discovery = DiscoveryCache { at, urls };
            }
            Err(error) => {
                summary.discovery_error = Some(error.clone());
                push_log(&mut cache, "warning", format!("Web Embeds bookmark discovery failed; keeping the previous URL list. {error}"));
            }
        },
        None => {
            summary.discovery_error = None;
        }
    }

    let grouped = matched_variants(&cache.discovery.urls, &settings, allow_custom);
    let advanced_logs = crate::settings_store::advanced_logs_enabled(settings_root);
    refresh_groups(&mut cache, &grouped, &settings, fetcher, at, &mut summary, advanced_logs);
    save_cache(settings_root, &cache)?;
    Ok(summary)
}

fn options<'a>(settings: &'a Value, id: &str) -> &'a Value {
    &provider_row(settings, id).unwrap_or(&Value::Null)["options"]
}

fn refresh_groups(
    cache: &mut Cache,
    grouped: &Groups,
    settings: &Value,
    fetcher: &dyn Fetcher,
    at: u64,
    summary: &mut RefreshSummary,
    advanced_logs: bool,
) {
    summary.matched = grouped.len();
    cache.entries.retain(|key, _| grouped.contains_key(key));
    cache
        .backoff
        .retain(|_, until| *until > at && *until <= at + RATE_LIMIT_TTL_SECS);
    // GitHub reports its own reset time. Changing credentials clears this deadline.
    cache.backoff.remove(github::API_HOST);
    if let Some(until) = crate::github_auth::blocked_until() {
        cache.backoff.insert(github::API_HOST.into(), until);
    }
    let mut stale = Vec::new();
    for (key, (target, _)) in grouped {
        let id = target.identity().0;
        if cache.entries.get(key).is_some_and(|entry| {
            entry.provider == id
                && entry.config == options(settings, id).to_string()
                && !(id.starts_with("github-") && entry.kind.as_deref() == Some("rateLimited"))
                && entry_is_fresh(entry, at)
        }) {
            summary.reused += 1;
        } else {
            stale.push((key, target));
        }
    }
    // A site may throttle all its URLs. Share that deadline across refreshes
    // and GitHub endpoints, without blocking requests for unrelated sites.
    stale.sort_by_key(|(_, target)| matches!(target, Target::Custom(_)));
    // Bound a single refresh even when thousands of sites are slow or offline.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(40);
    for chunk in stale.chunks(FETCH_CONCURRENCY) {
        if std::time::Instant::now() >= deadline {
            push_log(cache,"warning","Web Embeds reached the refresh time limit. Remaining bookmarks will retry on the next refresh.".into());
            break;
        }
        let results = std::thread::scope(|scope| {
            let mut workers = Vec::new();
            for &(key, target) in chunk {
                if cache.backoff.contains_key(&target.quota()) {
                    continue;
                }
                let opts = options(settings, target.identity().0);
                workers.push((
                    key,
                    target,
                    opts,
                    scope.spawn(move || target.fetch(fetcher, opts)),
                ));
            }
            workers
                .into_iter()
                .map(|(key, target, opts, worker)| {
                    let result = worker.join().unwrap_or_else(|_| {
                        Err(FetchFailure::Transient("metadata task failed".into()))
                    });
                    (key, target, opts, result)
                })
                .collect::<Vec<_>>()
        });
        for (key, target, opts, result) in results {
            let id = target.identity().0;
            let mut entry = MetadataEntry {
                at,
                ok: result.is_ok(),
                provider: id.into(),
                config: opts.to_string(),
                payload: None,
                reason: None,
                kind: None,
            };
            match result {
                Ok(payload) => {
                    summary.fetched += 1;
                    entry.payload = Some(payload);
                }
                Err(failure) => {
                    summary.failed += 1;
                    let kind = match &failure {
                        FetchFailure::RateLimited => {
                            cache
                                .backoff
                                .insert(target.quota(), if target.quota() == github::API_HOST {
                                    crate::github_auth::blocked_until().unwrap_or(at + RATE_LIMIT_TTL_SECS)
                                } else { at + RATE_LIMIT_TTL_SECS });
                            "rateLimited"
                        }
                        FetchFailure::NotFound => "notFound",
                        FetchFailure::Transient(_) => "transient",
                    };
                    let reason = failure.describe();
                    if (id != PROVIDER_CUSTOM || advanced_logs)
                        && cache.entries.get(key).and_then(|e| e.reason.as_ref()) != Some(&reason)
                    {
                        push_log(
                            cache,
                            "warning",
                            format!("Web Embeds keeps the standard bookmark for {key}: {reason}"),
                        );
                    }
                    entry.reason = Some(reason);
                    entry.kind = Some(kind.into());
                }
            }
            cache.entries.insert(key.clone(), entry);
        }
    }
    let built_in_images: std::collections::BTreeSet<String> = cache.entries.values()
        .filter(|entry| entry.provider != PROVIDER_CUSTOM)
        .filter_map(|entry| entry.payload.as_ref())
        .flat_map(EmbedPayload::images)
        .map(String::from)
        .collect();
    let wanted: std::collections::BTreeSet<String> = cache
        .entries
        .values()
        .filter_map(|e| e.payload.as_ref())
        .flat_map(EmbedPayload::images)
        .map(String::from)
        .collect();
    // Optional icons must never displace required images in the refresh queue.
    let mut icons = std::collections::BTreeSet::new();
    for entry in cache.entries.values() {
        if let Some(EmbedPayload::Custom(embed)) = &entry.payload {
            if let Some(url) = &embed.favicon_url {
                if !wanted.contains(url) {
                    icons.insert(url.clone());
                }
            }
        }
    }
    cache.avatars.retain(|url, _| wanted.contains(url) || icons.contains(url));
    let mut bytes = cache
        .avatars
        .values()
        .filter_map(|e| e.data.as_ref())
        .map(String::len)
        .sum::<usize>();
    // Reserve time for images even when metadata discovery exhausted its budget.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    for url in wanted.into_iter().chain(icons.iter().cloned()) {
        if std::time::Instant::now() >= deadline {
            push_log(
                cache,
                "warning",
                "Web Embeds deferred remaining images until the next refresh.".into(),
            );
            break;
        }
        if cache.avatars.get(&url).is_some_and(|e| {
            at >= e.at
                && at - e.at
                    < if e.failed {
                        FAILURE_TTL_SECS
                    } else {
                        AVATAR_TTL_SECS
                    }
        }) {
            continue;
        }
        let previous_bytes = cache
            .avatars
            .get(&url)
            .and_then(|image| image.data.as_ref())
            .map_or(0, String::len);
        if cache.avatars.len() >= MAX_AVATAR_CACHE && !cache.avatars.contains_key(&url)
            || bytes.saturating_sub(previous_bytes) >= 12 * 1024 * 1024
        {
            push_log(cache,"warning","Web Embeds reached the image cache limit. Remaining cards keep their standard bookmarks.".into());
            continue;
        }
        bytes = bytes.saturating_sub(previous_bytes);
        let mut entry = AvatarEntry {
            at,
            mime: None,
            data: None,
            failed: true,
        };
        match fetcher.image(&url) {
            Ok((mime, body)) => {
                use base64::Engine;
                let data = base64::engine::general_purpose::STANDARD.encode(body);
                bytes += data.len();
                entry = AvatarEntry {
                    at,
                    mime: Some(mime),
                    data: Some(data),
                    failed: false,
                };
            }
            Err(reason) => {
                let custom = !built_in_images.contains(&url);
                if !custom || advanced_logs {
                    let message = if icons.contains(&url) {
                        format!("Web Embeds skipped a website favicon: {reason}")
                    } else if custom {
                        format!("Web Embeds keeps the standard bookmark because a custom website image failed: {reason}")
                    } else {
                        format!("Web Embeds skipped an image: {reason}")
                    };
                    push_log(cache, "warning", message);
                }
            }
        }
        cache.avatars.insert(url, entry);
    }
}

impl EmbedPayload {
    fn images(&self) -> Vec<&str> {
        match self {
            Self::Issue(v) => v.assignees.iter().map(|a| a.avatar_url.as_str()).collect(),
            Self::PullRequest(v) => v.assignees.iter().map(|a| a.avatar_url.as_str()).collect(),
            Self::Commit(_) => vec![],
            Self::Repository(v) => vec![&v.owner_avatar_url],
            Self::YouTube(v) => vec![&v.thumbnail_url],
            Self::SocialPost(v) => std::iter::once(&v.avatar_url)
                .chain(&v.attachments)
                .map(String::as_str)
                .collect(),
            Self::Custom(v) => v
                .author_avatar_url
                .iter()
                .chain(&v.attachments)
                .map(String::as_str)
                .collect(),
        }
    }

    fn render(
        &self,
        cache: &Cache,
        urls: Vec<String>,
        opts: &Value,
        data: &Value,
    ) -> Option<String> {
        let mut images = BTreeMap::new();
        let validated_image = |url: &str| {
            let image = cache.avatars.get(url)?;
            let uri = format!(
                "data:{};base64,{}",
                image.mime.as_ref()?,
                image.data.as_ref()?
            );
            crate::css::validate_banner_image(&uri).ok()?;
            Some(uri)
        };
        for url in self.images() {
            match validated_image(url) {
                Some(uri) => { images.insert(url.to_string(), uri); }
                None if matches!(self, Self::Repository(_)) => continue,
                None if matches!(self, Self::SocialPost(post) if post.provider == "X") => continue,
                None => return None,
            }
        }
        let mut batch = css::EmbedBatch {
            font_family: data
                .pointer("/settings/fontFamily")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into(),
            reduced_motion: data.pointer("/settings/reducedMotion") == Some(&Value::Bool(true)),
            ..Default::default()
        };
        let hover = opts["hoverPopup"] == true;
        match self {
            Self::Issue(issue) => batch.issues.push(css::EmbedEntry {
                urls,
                issue: issue.clone(),
                avatars: images,
                hover,
            }),
            Self::Commit(commit) => batch.commits.push(css::CommitEmbedEntry {
                urls,
                commit: commit.clone(),
            }),
            Self::PullRequest(pull) => batch.pulls.push(css::PullEmbedEntry {
                urls,
                pull: pull.clone(),
                avatars: images,
                hover,
            }),
            Self::Repository(repository) => batch.repositories.push(css::RepositoryEmbedEntry {
                urls,
                repository: repository.clone(),
                owner_avatar: images.remove(&repository.owner_avatar_url),
            }),
            Self::YouTube(video) => batch.videos.push(css::YouTubeEmbedEntry {
                urls,
                video: video.clone(),
                thumbnail: images.remove(&video.thumbnail_url),
                simplified: opts["showCounts"] != true,
            }),
            Self::SocialPost(post) => batch.posts.push(css::SocialEmbedEntry {
                urls,
                post: post.clone(),
                avatar: images.get(&post.avatar_url).cloned(),
                attachments: images,
            }),
            Self::Custom(embed) => batch.customs.push(css::CustomEmbedEntry {
                urls,
                embed: embed.clone(),
                favicon: embed.favicon_url.as_deref().and_then(validated_image),
                author_avatar: embed
                    .author_avatar_url
                    .as_ref()
                    .and_then(|u| images.get(u).cloned()),
                attachments: images,
            }),
        }
        css::render_batch(&batch).ok()
    }
}

pub(crate) fn render_cached_css(settings_directory: &Path, install: &Path, data: &Value) -> String {
    let Some(root) = settings_directory.parent() else {
        return String::new();
    };
    let Ok(settings) = read_settings_at(root) else {
        return String::new();
    };
    let cache = load_cache(root);
    let allow_custom = provider_enabled(&settings, PROVIDER_CUSTOM)
        && data.pointer("/apiConnection/enabled") != Some(&Value::Bool(false))
        && cache
            .entries
            .values()
            .any(|e| e.provider == PROVIDER_CUSTOM)
        && api_access(install).is_some();
    let mut output = String::new();
    let mut count = 0;
    for (key, (target, urls)) in matched_variants(&cache.discovery.urls, &settings, allow_custom) {
        let Some(entry) = cache.entries.get(&key) else {
            continue;
        };
        let id = target.identity().0;
        let opts = options(&settings, id);
        if !entry.ok || entry.provider != id || entry.config != opts.to_string() {
            continue;
        }
        let Some(card) = entry
            .payload
            .as_ref()
            .and_then(|payload| payload.render(&cache, urls, opts, data))
        else {
            continue;
        };
        if output.len() + card.len() > 16 * 1024 * 1024 {
            continue;
        }
        output.push_str(&card);
        count += 1;
        if count >= css::MAX_EMBEDS {
            break;
        }
    }
    output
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

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "The Web Embeds task stopped unexpectedly.")?
}

#[tauri::command]
pub async fn web_embeds_status() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let mut settings = read_settings_at(&crate::settings_root_for_install(&install)?)?;
        settings["apiAvailable"] = json!(api_access(&install).is_some());
        Ok(settings)
    })
    .await
}

#[tauri::command]
pub async fn configure_web_embeds(settings: Value) -> Result<Value, String> {
    blocking(move || {
        let _guard =
            crate::wait_save_guard("Wait for the current save before changing Web Embeds.")?;
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let root = crate::settings_root_for_install(&install)?;
        // Validate every known provider before anything is written.
        let Some(providers) = settings.get("providers").and_then(Value::as_array) else {
            return Err("The Web Embeds settings draft is invalid.".into());
        };
        if providers.len() > 64 {
            return Err("The Web Embeds settings draft is unsupported.".into());
        }
        for provider in providers {
            if normalize_provider(provider).is_none() {
                return Err("The Web Embeds settings draft contains an invalid provider.".into());
            }
        }
        let normalized = read_settings_after_merge(&root, providers)?;
        write_settings_at(&root, &normalized)?;
        if let Err(error) = rebuild_custom_css(&install) {
            return Err(format!(
                "Web Embeds settings were saved, but custom.css could not be rebuilt: {error}"
            ));
        }
        let mut status = normalized;
        status["apiAvailable"] = json!(api_access(&install).is_some());
        Ok(status)
    })
    .await
}

fn read_settings_after_merge(settings_root: &Path, providers: &[Value]) -> Result<Value, String> {
    let current = read_settings_at(settings_root)?;
    let mut merged: Vec<Value> = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for provider in providers {
        if let Some(normalized) = normalize_provider(provider) {
            let id = normalized["id"].as_str().unwrap_or_default().to_string();
            if seen.insert(id) {
                merged.push(normalized);
            }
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
    merged.sort_by_key(|provider| {
        if provider["id"] == PROVIDER_GITHUB_ISSUES {
            0
        } else {
            1
        }
    });
    Ok(json!({"formatVersion": FORMAT_VERSION, "providers": merged}))
}

#[tauri::command]
pub async fn refresh_web_embeds() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let root = crate::settings_root_for_install(&install)?;
        let fetcher = PublicFetcher;
        // Network fetching must not hold the save lock: it can take minutes
        // and settings saves have to stay responsive. Only the final CSS
        // rebuild, which is local and fast, serializes with saves.
        let summary = refresh_cache_at(&root, &install, &fetcher)?;
        let css_error =
            crate::wait_save_guard("Wait for the current save before refreshing Web Embeds.")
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
    })
    .await
}

#[tauri::command]
pub async fn web_embeds_log() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let root = crate::settings_root_for_install(&install)?;
        let cache = load_cache(&root);
        let advanced_logs = crate::settings_store::advanced_logs_enabled(&root);
        let prefix = format!("we-{}-", crate::session_log::started_at());
        Ok(json!(cache
            .log
            .iter()
            .filter(|row| row.id.starts_with(&prefix))
            .filter(|row| advanced_logs || !custom_warning(&row.message))
            .map(|row| json!({
                "id": row.id,
                "at": row.at,
                "level": row.level,
                "message": row.message,
            }))
            .collect::<Vec<_>>()))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn x_reply_renders_without_cached_avatar_or_photo() {
        let url = "https://x.com/OpenAI/status/1932826480825815068";
        let reply = json!({
            "__typename":"Tweet", "id_str":"1932826480825815068",
            "in_reply_to_status_id_str":"1932826480825815067",
            "text":"Reply text", "possibly_sensitive":false,
            "user":{"name":"OpenAI","screen_name":"OpenAI",
                    "profile_image_url_https":"https://pbs.twimg.com/profile_images/1/a.jpg"},
            "mediaDetails":[{"type":"photo","media_url_https":"https://pbs.twimg.com/media/b.jpg"}]
        });
        let matched = social::match_x_url(url).unwrap();
        let post = social::validate_x_post(&reply, &matched, 1, NsfwFilter::DontRender).unwrap();
        let css = EmbedPayload::SocialPost(post)
            .render(&Cache::default(), vec![url.into()], &json!({}), &json!({}))
            .unwrap();
        assert!(css.contains("Reply text") && css.contains("@OpenAI"));
        assert!(!css.contains("pbs.twimg.com"));
    }

    fn fixture(name: &str) -> PathBuf {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(".test-run")
            .join(format!("web-embeds-{name}-{}", std::process::id()));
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
        fn get(
            &self,
            url: &str,
            _accept: &str,
            _cap: usize,
        ) -> Result<PublicHttpResponse, FetchFailure> {
            let number = url.rsplit('/').next().unwrap().parse().unwrap();
            self.calls.lock().unwrap().push(number);
            let value = self
                .issues
                .get(&number)
                .cloned()
                .unwrap_or(Err(FetchFailure::NotFound))?;
            Ok(PublicHttpResponse {
                status: 200,
                body: serde_json::to_vec(&value).unwrap(),
                headers: Default::default(),
                effective_url: url.into(),
            })
        }
        fn image(&self, _url: &str) -> Result<(String, Vec<u8>), String> {
            Err("no avatars in fixtures".into())
        }
    }

    fn write_install(root: &Path) -> PathBuf {
        let install = root.join("install");
        fs::create_dir_all(install.join("blob")).unwrap();
        let mut data = json!({"installDirectory": install});
        crate::apply_settings(&mut data, &install, &crate::SettingsDraft::default());
        fs::write(
            install.join("blob/data.json"),
            serde_json::to_vec(&data).unwrap(),
        )
        .unwrap();
        install
    }

    #[test]
    fn cached_warnings_distinguish_custom_sites_from_builtin_links() {
        assert!(custom_warning("Web Embeds keeps the standard bookmark for https://github.com: the page has no BlobUI metadata script"));
        assert!(custom_warning("Web Embeds keeps the standard bookmark for https://chatgpt.com: the Web Embed metadata request failed (exit code: 63)"));
        assert!(!custom_warning("Web Embeds keeps the standard bookmark for https://github.com/anyproto/anytype-ts/issues/404: not found"));
    }

    #[test]
    fn settings_normalize_defaults_and_merge_unknown_providers() {
        let root = fixture("settings");
        let settings = read_settings_at(&root).unwrap();
        let provider = provider_row(&settings, PROVIDER_GITHUB_ISSUES).unwrap();
        assert!(provider["enabled"] == true && provider["options"]["hoverPopup"] == true);
        write_settings_at(
            &root,
            &json!({"formatVersion":1,"providers":[
                {"id":"github-issues","enabled":false,"options":{"hoverPopup":false}},
                {"id":"future-provider","enabled":true,"options":{"future":true}}
            ]}),
        )
        .unwrap();
        let settings = read_settings_at(&root).unwrap();
        let provider = provider_row(&settings, PROVIDER_GITHUB_ISSUES).unwrap();
        assert!(provider["enabled"] == false && provider["options"]["hoverPopup"] == false);
        let future = settings["providers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == "future-provider")
            .unwrap();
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
                    DiscoveredUrl {
                        url: "https://github.com/anyproto/anytype-ts/issues/123".into(),
                        object_id: "a".into(),
                        space_id: "s".into(),
                    },
                    DiscoveredUrl {
                        url: "https://github.com/anyproto/anytype-ts/issues/123#issuecomment-1"
                            .into(),
                        object_id: "b".into(),
                        space_id: "s".into(),
                    },
                    DiscoveredUrl {
                        url: "https://github.com/anyproto/anytype-ts/issues/404".into(),
                        object_id: "c".into(),
                        space_id: "s".into(),
                    },
                    DiscoveredUrl {
                        url: "https://example.com/not-github".into(),
                        object_id: "d".into(),
                        space_id: "s".into(),
                    },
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
        assert!(cache.entries["https://github.com/anyproto/anytype-ts/issues/123"].ok);
        assert!(!cache.entries["https://github.com/anyproto/anytype-ts/issues/404"].ok);
        assert!(cache
            .log
            .iter()
            .any(|row| row.message.contains("issues/404")));
        // A second refresh within the TTL reuses the cache without new fetches.
        let calls = fetcher.calls.lock().unwrap().len();
        let summary = refresh_cache_at(&root, &install, &fetcher).unwrap();
        assert_eq!(fetcher.calls.lock().unwrap().len(), calls);
        assert_eq!(summary.reused, 2);

        let credential = root.join("Settings").join(crate::settings_store::GITHUB_CREDENTIAL_FILE);
        fs::create_dir_all(credential.parent().unwrap()).unwrap();
        fs::write(&credential, b"fixture").unwrap();
        assert_eq!(refresh_cache_at(&root, &install, &fetcher).unwrap().reused, 0);
        assert_eq!(refresh_cache_at(&root, &install, &fetcher).unwrap().reused, 2);
        fs::remove_file(credential).unwrap();
        assert!(load_cache(&root).entries.is_empty());
    }

    #[test]
    fn render_cached_css_targets_grouped_variants() {
        let root = fixture("render");
        let discovery = Cache {
            version: CACHE_VERSION,
            discovery: DiscoveryCache {
                at: 1,
                urls: vec![
                    DiscoveredUrl {
                        url: "https://github.com/anyproto/anytype-ts/issues/123".into(),
                        object_id: "a".into(),
                        space_id: "s".into(),
                    },
                    DiscoveredUrl {
                        url: "https://github.com/anyproto/anytype-ts/issues/123#issuecomment-1"
                            .into(),
                        object_id: "b".into(),
                        space_id: "s".into(),
                    },
                ],
            },
            ..Cache::default()
        };
        save_cache(&root, &discovery).unwrap();
        let mut cache = load_cache(&root);
        let issue = github::validate_issue(
            &complete_issue_json(123),
            &github::match_issue_url("https://github.com/anyproto/anytype-ts/issues/123").unwrap(),
            true,
        )
        .unwrap();
        cache.entries.insert(
            "https://github.com/anyproto/anytype-ts/issues/123".into(),
            MetadataEntry {
                at: 1,
                ok: true,
                provider: PROVIDER_GITHUB_ISSUES.into(),
                config: json!({"hoverPopup":true}).to_string(),
                payload: Some(EmbedPayload::Issue(issue)),
                reason: None,
                kind: None,
            },
        );
        save_cache(&root, &cache).unwrap();
        let settings_dir = root.join("Settings");
        fs::create_dir_all(&settings_dir).unwrap();
        let css = render_cached_css(&settings_dir, &root, &json!({}));
        assert!(css.contains("GitHub"));
        assert!(css.contains("data:image/svg+xml;base64,"));
        // The comment variant must appear in an attribute selector.
        assert!(
            css.contains("#issuecomment-1"),
            "the comment URL variant must be targeted too"
        );
        // Disabling the provider removes all generated CSS.
        write_settings_at(&root, &json!({"formatVersion":1,"providers":[{"id":"github-issues","enabled":false,"options":{"hoverPopup":true}}]})).unwrap();
        assert!(render_cached_css(&settings_dir, &root, &json!({})).is_empty());
    }

    #[test]
    #[ignore = "optional public network check, never contacts Anytype"]
    fn public_provider_smoke() {
        for url in [
            "https://github.com/anyproto/anytype-ts",
            "https://github.com/anyproto/anytype-ts/issues/2449",
            "https://github.com/anyproto/anytype-ts/pull/2453",
            "https://github.com/octocat/Hello-World/commit/7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
            "https://www.youtube.com/watch?v=jNQXAC9IVRw",
            "https://bsky.app/profile/bsky.app/post/3jy32vyofqb2s",
            "https://x.com/AnytypeLabs/status/1932826480825815068",
        ] {
            let target = Target::parse(url, false).unwrap();
            let id = target.identity().0;
            let provider = normalize_provider(&json!({"id":id})).unwrap();
            let opts = &provider["options"];
            match target.fetch(&PublicFetcher, opts) {
                Ok(payload) => {
                    for image in payload.images() {
                        if let Err(error) = PublicFetcher.image(image) {
                            println!("{id} image failed: {error}");
                        }
                    }
                    println!("{id} metadata validated");
                }
                Err(error) => println!("{id} native fallback: {}",error.describe()),
            }
        }
    }

    struct PublicFixtures;
    const SHA: &str = "1234567890abcdef1234567890abcdef12345678";
    impl Fetcher for PublicFixtures {
        fn get(
            &self,
            url: &str,
            _accept: &str,
            _cap: usize,
        ) -> Result<PublicHttpResponse, FetchFailure> {
            let mut headers = BTreeMap::new();
            let body = if url.ends_with("/repos/team/private") {
                json!({"private":true,"full_name":"team/private","name":"private","owner":{"login":"team","avatar_url":"https://avatars.githubusercontent.com/u/42"},"stargazers_count":0,"subscribers_count":1})
            } else if url.contains("/team/private/contributors?") {
                return Err(FetchFailure::NotFound);
            } else if url.contains("contributors?") {
                headers.insert("link".into(),vec!["<https://api.github.com/repositories/1/contributors?per_page=1&page=17>; rel=\"last\"".into()]);
                json!([{"login":"ada"}])
            } else if url.ends_with("/repos/team/project") {
                json!({"full_name":"team/project","name":"project","owner":{"login":"team","avatar_url":"https://avatars.githubusercontent.com/u/42"},"description":"Demo","stargazers_count":70,"watchers_count":70,"subscribers_count":4})
            } else if url.ends_with("/pulls/7") {
                let repo = url.split("/team/").nth(1).unwrap().split('/').next().unwrap();
                json!({"number":7,"html_url":format!("https://github.com/team/{repo}/pull/7"),"title":"Ship it","state":"open","merged":false,"draft":false,"user":{"login":"ada"},"created_at":"2026-01-04T10:30:00Z","head":{"sha":SHA,"ref":"topic"},"base":{"ref":"main"},"additions":20,"deletions":3,"review_comments":0,"body":"Details"})
            } else if url.contains("/team/private") && url.contains("/check-runs?") {
                return Err(FetchFailure::NotFound);
            } else if url.contains(&format!("/team/private-ci/actions/runs?head_sha={SHA}&")) {
                json!({"total_count":2,"workflow_runs":[
                    {"head_sha":SHA,"status":"completed","conclusion":"success"},
                    {"head_sha":SHA,"status":"in_progress","conclusion":null}
                ]})
            } else if url.contains("/check-runs?") {
                json!({"total_count":1,"check_runs":[{"status":"completed","conclusion":"success"}]})
            } else if url.contains("/status?") {
                json!({"total_count":1,"statuses":[{"state":"pending"}]})
            } else if url.ends_with("/branches-where-head") {
                json!([{"name":"main"},{"name":"dev"}])
            } else if url.ends_with(SHA) {
                json!({"sha":SHA,"html_url":format!("https://github.com/team/project/commit/{SHA}"),"commit":{"message":"Subject\n\nBody","author":{"name":"Ada","date":"2026-01-04T10:30:00Z"}}})
            } else if url.starts_with("https://example.com/") {
                headers.insert("content-type".into(), vec!["text/html".into()]);
                return Ok(PublicHttpResponse{status:200,body:br#"<link rel="icon" href="https://other.example/bad.png"><link rel="shortcut ICON" href="/icon.png"><script type="application/json" data-blobui-embed>{"version":1,"siteName":"Sample","title":"Field notes"}</script>"#.to_vec(),headers,effective_url:url.into()});
            } else {
                return Err(FetchFailure::RateLimited);
            };
            Ok(PublicHttpResponse {
                status: 200,
                body: serde_json::to_vec(&body).unwrap(),
                headers,
                effective_url: url.into(),
            })
        }
        fn image(&self, _url: &str) -> Result<(String, Vec<u8>), String> {
            Ok(("image/png".into(), b"\x89PNG\r\n\x1a\n".to_vec()))
        }
    }

    #[test]
    fn custom_title_uses_only_a_cached_same_origin_favicon() {
        let url = "https://example.com/post";
        let opts = json!({});
        let embed = Target::parse(url, true).unwrap().fetch(&PublicFixtures, &opts).unwrap();
        let render = |cache: &Cache| embed.render(cache, vec![url.into()], &opts, &json!({})).unwrap();
        let mut cache = Cache::default();
        let plain = render(&cache);
        assert!(plain.contains("Field notes"));
        assert!(!plain.contains(".name::before"));

        cache.avatars.insert("https://example.com/icon.png".into(), AvatarEntry {
            at: 1, failed: false, mime: Some("image/png".into()),
            data: Some("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL1WQAAAABJRU5ErkJggg==".into()),
        });
        let css = render(&cache);
        assert!(css.contains(".name::before"));
        assert!(css.contains("background: url(\"data:image/png;base64,"));
    }

    #[test]
    fn private_pull_falls_back_to_actions_for_its_head_commit() {
        let url = "https://github.com/team/private-ci/pull/7";
        let target = Target::Pull(github::match_pull_url(url).unwrap());
        let EmbedPayload::PullRequest(pr) = target.fetch(&PublicFixtures, &Value::Null).unwrap() else { panic!() };
        assert!(pr.checks.actions_only);
        assert_eq!((pr.checks.completed, pr.checks.total, pr.checks.state), (1, 2, github::CheckState::Pending));
    }

    #[test]
    fn private_pull_renders_without_check_runs() {
        let url = "https://github.com/team/private/pull/7";
        let target = Target::Pull(github::match_pull_url(url).unwrap());
        let payload = target.fetch(&PublicFixtures, &Value::Null).unwrap();
        assert!(matches!(&payload, EmbedPayload::PullRequest(pr) if pr.checks.state == github::CheckState::Unavailable));
        assert!(payload.render(&Cache::default(), vec![url.into()], &Value::Null, &Value::Null).is_some());
    }

    #[test]
    fn private_repository_renders_without_contributors_or_cached_avatar() {
        let url = "https://github.com/team/private";
        let target = Target::Repository(github::match_repository_url(url).unwrap());
        let payload = target.fetch(&PublicFixtures, &Value::Null).unwrap();
        assert!(matches!(&payload, EmbedPayload::Repository(repo) if repo.contributors.is_none()));
        let css = payload.render(&Cache::default(), vec![url.into()], &Value::Null, &Value::Null).unwrap();
        assert!(css.contains("private"));
    }

    #[test]
    fn refresh_mixed_bookmarks_and_change_layout_without_leaking_old_cards() {
        let root = fixture("mixed");
        let install = write_install(&root);
        let mut settings = read_settings_at(&root).unwrap();
        settings["providers"][2]["options"]["hoverPopup"] = json!(false);
        write_settings_at(&root, &settings).unwrap();
        let urls = [
            "https://github.com/team/project".into(),
            format!("https://github.com/team/project/commit/{SHA}"),
            "https://github.com/team/project/pull/7".into(),
            "https://example.com/private?query=secret".into(),
            "https://github.com/team/project/issues/42".into(),
        ]
        .into_iter()
        .map(|url| DiscoveredUrl {
            url,
            ..Default::default()
        })
        .collect();
        let cache = Cache {
            version: CACHE_VERSION,
            discovery: DiscoveryCache { at: 1, urls },
            ..Default::default()
        };
        save_cache(&root, &cache).unwrap();
        let result = refresh_cache_at(&root, &install, &PublicFixtures).unwrap();
        assert_eq!((result.matched, result.fetched, result.failed), (4, 3, 1));
        let cache = load_cache(&root);
        assert!(cache.backoff.contains_key(github::API_HOST));
        let payload = |url: &str| cache.entries[url].payload.as_ref().unwrap();
        let EmbedPayload::Repository(repo) = payload("https://github.com/team/project") else {
            panic!()
        };
        assert_eq!((repo.stars, repo.watchers, repo.contributors), (70, 4, Some(17)));
        let EmbedPayload::Commit(commit) =
            payload(&format!("https://github.com/team/project/commit/{SHA}"))
        else {
            panic!()
        };
        assert_eq!(commit.branch, None);
        let EmbedPayload::PullRequest(pull) = payload("https://github.com/team/project/pull/7")
        else {
            panic!()
        };
        assert_eq!((pull.checks.completed, pull.checks.total), (1, 2));
        let render = || render_cached_css(&root.join("Settings"), &install, &json!({}));
        let css = render();
        assert!(css.contains("Ship it") && css.contains("Subject") && css.contains("Demo"));
        assert!(!css.contains("secret"));
        settings["providers"][2]["options"]["hoverPopup"] = json!(true);
        write_settings_at(&root, &settings).unwrap();
        assert!(!render().contains("Ship it"));
        let custom = Target::parse("https://example.com/post", true).unwrap();
        let opts = options(&settings, PROVIDER_CUSTOM);
        let embed = custom.fetch(&PublicFixtures, opts).unwrap();
        assert!(embed
            .render(
                &cache,
                vec!["https://example.com/post".into()],
                opts,
                &json!({})
            )
            .unwrap()
            .contains("Field notes"));
    }

    #[test]
    fn unknown_or_partial_checks_never_appear_successful() {
        let workflows = json!({"total_count":1,"workflow_runs":[
            {"head_sha":SHA,"status":"completed","conclusion":"failure"}
        ]});
        assert!(github::validate_workflow_runs(&workflows, &"a".repeat(40)).is_err());
        assert_eq!(github::validate_workflow_runs(&workflows, SHA).unwrap().state, github::CheckState::Failure);
        for value in [
            json!({"total_count":2,"check_runs":[]}),
            json!({"total_count":1,"check_runs":[{"status":"completed"}]}),
            json!({"total_count":1,"check_runs":[{"status":"invalid"}]}),
        ] {
            assert!(github::validate_check_runs(&value).is_err());
        }
    }

    #[test]
    fn grouped_variants_keep_original_spellings() {
        let grouped = matched_variants(
            &[
                DiscoveredUrl {
                    url: "https://github.com/Owner/Repo/issues/5".into(),
                    object_id: "a".into(),
                    space_id: "s".into(),
                },
                DiscoveredUrl {
                    url: "https://github.com/owner/repo/issues/5/".into(),
                    object_id: "b".into(),
                    space_id: "s".into(),
                },
            ],
            &json!({}),
            false,
        );
        assert_eq!(grouped.len(), 1);
        let (_, variants) = grouped.values().next().unwrap();
        assert_eq!(variants.len(), 2);
    }
}
