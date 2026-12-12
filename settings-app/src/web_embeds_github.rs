//! GitHub issue URL matching, metadata fetching, and validation for Web Embeds.
//!
//! Every display string produced here is normalized and bounded before it reaches
//! CSS generation. Missing or malformed required data is a hard failure so the
//! native Anytype bookmark stays in place.

use serde_json::Value;

pub const API_HOST: &str = "api.github.com";
pub const AVATAR_HOST: &str = "avatars.githubusercontent.com";
pub const API_VERSION: &str = "2022-11-28";
pub const ACCEPT_FULL: &str = "application/vnd.github.full+json";
const MAX_BODY_CHARS: usize = 1000;
const MAX_TITLE_CHARS: usize = 512;
const MAX_NAME_CHARS: usize = 256;
const MAX_LABELS: usize = 64;
const MAX_ASSIGNEES: usize = 32;
const MAX_CUSTOM_FIELDS: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct IssueMatch {
    pub owner: String,
    pub repo: String,
    pub number: u64,
    pub canonical: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct CommitMatch {
    pub owner: String,
    pub repo: String,
    pub sha: String,
    pub canonical: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PullMatch {
    pub owner: String,
    pub repo: String,
    pub number: u64,
    pub canonical: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct RepositoryMatch {
    pub owner: String,
    pub repo: String,
    pub canonical: String,
}

fn valid_owner(value: &str) -> bool {
    !value.is_empty() && value.len() <= 39
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        && !value.starts_with('-') && !value.ends_with('-')
}

fn valid_repo(value: &str) -> bool {
    !value.is_empty() && value.len() <= 100
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
        && value != "." && value != ".."
}

/// Matches `https://github.com/{owner}/{repo}/issues/{number}` with any query
/// or fragment. The canonical form lowercases host, owner, and repo and drops
/// the query, fragment, and trailing slash so differently spelled bookmarks
/// share one metadata fetch.
pub fn match_issue_url(value: &str) -> Option<IssueMatch> {
    let (owner, repo, segments) = github_path(value)?;
    if segments.len() != 2 || segments[0] != "issues" { return None; }
    let number = positive_number(&segments[1])?;
    let owner_lower = owner.to_ascii_lowercase();
    let repo_lower = repo.to_ascii_lowercase();
    Some(IssueMatch {
        canonical: format!("https://github.com/{owner_lower}/{repo_lower}/issues/{number}"),
        owner: owner.into(),
        repo: repo.into(),
        number,
    })
}

fn positive_number(segment: &str) -> Option<u64> {
    if segment.len() > 12 || !segment.bytes().all(|byte| byte.is_ascii_digit()) { return None; }
    let number: u64 = segment.parse().ok()?;
    (number > 0).then_some(number)
}

fn github_path(value: &str) -> Option<(String, String, Vec<String>)> {
    let value = value.trim();
    if value.len() > 2048 || value.is_empty() { return None; }
    let parsed = url::Url::parse(value).ok()?;
    if parsed.scheme() != "https" { return None; }
    if !parsed.username().is_empty() || parsed.password().is_some() { return None; }
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host != "github.com" && host != "www.github.com" { return None; }
    if parsed.port_or_known_default() != Some(443) { return None; }
    let segments: Vec<String> = parsed.path_segments()?.filter(|segment| !segment.is_empty()).map(str::to_string).collect();
    if segments.len() < 2 { return None; }
    let owner = segments[0].clone();
    let repo = segments[1].clone();
    if !valid_owner(&owner) || !valid_repo(&repo) { return None; }
    Some((owner, repo, segments.into_iter().skip(2).collect()))
}

/// Matches the canonical full-SHA commit permalink. Short hashes are not
/// accepted because they can become ambiguous and cannot be deduplicated
/// safely without contacting the API first.
pub fn match_commit_url(value: &str) -> Option<CommitMatch> {
    let (owner, repo, segments) = github_path(value)?;
    if segments.len() != 2 || segments[0] != "commit" { return None; }
    let sha = segments[1].as_str();
    if sha.len() != 40 || !sha.bytes().all(|byte| byte.is_ascii_hexdigit()) { return None; }
    let sha = sha.to_ascii_lowercase();
    let owner_lower = owner.to_ascii_lowercase();
    let repo_lower = repo.to_ascii_lowercase();
    Some(CommitMatch {
        canonical: format!("https://github.com/{owner_lower}/{repo_lower}/commit/{sha}"),
        owner: owner.into(),
        repo: repo.into(),
        sha,
    })
}

pub fn match_pull_url(value: &str) -> Option<PullMatch> {
    let (owner, repo, segments) = github_path(value)?;
    if segments.len() != 2 || segments[0] != "pull" { return None; }
    let number = positive_number(&segments[1])?;
    let owner_lower = owner.to_ascii_lowercase();
    let repo_lower = repo.to_ascii_lowercase();
    Some(PullMatch {
        canonical: format!("https://github.com/{owner_lower}/{repo_lower}/pull/{number}"),
        owner: owner.into(),
        repo: repo.into(),
        number,
    })
}

/// Matches only the repository root, not nested tabs or file paths.
pub fn match_repository_url(value: &str) -> Option<RepositoryMatch> {
    let (owner, repo, segments) = github_path(value)?;
    if !segments.is_empty() { return None; }
    let owner_lower = owner.to_ascii_lowercase();
    let repo_lower = repo.to_ascii_lowercase();
    Some(RepositoryMatch {
        canonical: format!("https://github.com/{owner_lower}/{repo_lower}"),
        owner: owner.into(),
        repo: repo.into(),
    })
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum FetchFailure {
    /// 403/429 rate limiting; retrying soon will keep failing.
    RateLimited,
    /// 404/410 or the URL resolves to a pull request; retrying is pointless until the target changes.
    NotFound,
    /// Network, validation, or server failure. Worth retrying later.
    Transient(String),
}

impl FetchFailure {
    pub fn describe(&self) -> String {
        match self {
            FetchFailure::RateLimited => "the unauthenticated metadata request was rate-limited".into(),
            FetchFailure::NotFound => "the bookmarked content could not be found or is inaccessible".into(),
            FetchFailure::Transient(reason) => reason.clone(),
        }
    }
}

fn strip_controls(value: &str) -> String {
    value.chars().filter(|ch| !ch.is_control() || *ch == '\n').collect()
}

fn bounded(value: &str, max: usize) -> String {
    let cleaned = strip_controls(value);
    if cleaned.chars().count() <= max { return cleaned; }
    cleaned.chars().take(max).collect()
}

fn required_string<'a>(value: &'a Value, key: &str, field: &str) -> Result<&'a str, String> {
    value.get(key).and_then(Value::as_str)
        .ok_or_else(|| format!("the issue response has no usable {field}"))
}

fn required_key<'a>(value: &'a Value, key: &str, field: &str) -> Result<&'a Value, String> {
    if !value.as_object().is_some_and(|object| object.contains_key(key)) {
        return Err(format!("the issue response has no usable {field}"));
    }
    Ok(value.get(key).unwrap_or(&Value::Null))
}

fn parse_timestamp(value: &str, field: &str) -> Result<chrono::DateTime<chrono::Utc>, String> {
    chrono::DateTime::parse_from_rfc3339(value)
        .map(|parsed| parsed.with_timezone(&chrono::Utc))
        .map_err(|_| format!("the issue response has no usable {field}"))
}

fn format_date(utc: chrono::DateTime<chrono::Utc>) -> String {
    let local: chrono::DateTime<chrono::Local> = utc.with_timezone(&chrono::Local);
    local.format("%d/%m/%Y").to_string()
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedLabel {
    pub name: String,
    /// Six lowercase hex digits, no leading '#'.
    pub color: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedAssignee {
    pub login: String,
    pub avatar_url: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedMilestone {
    pub title: String,
    pub percent: u64,
    pub due_display: Option<String>,
    pub state: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedCustomField {
    pub name: String,
    pub value: String,
    /// Hex colors for select options, in display order, when GitHub reports them.
    pub colors: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedIssue {
    pub repo_full: String,
    pub number: u64,
    pub title: String,
    pub state: String,
    /// `completed`, `not_planned`, `reopened`, `duplicate`, or empty for open/legacy closed.
    pub state_reason: String,
    pub author: String,
    pub created_display: String,
    pub body: String,
    pub labels: Vec<NormalizedLabel>,
    pub assignees: Vec<NormalizedAssignee>,
    pub milestone: Option<NormalizedMilestone>,
    pub comments: u64,
    pub updated_display: String,
    pub closed_display: Option<String>,
    pub locked: bool,
    pub lock_reason: String,
    pub issue_type: String,
    pub workflow_status: String,
    pub custom_fields: Vec<NormalizedCustomField>,
    /// Entries in `issue_field_values` were recognized; unrecognized shapes drop the section.
    pub custom_fields_complete: bool,
}

fn valid_hex_color(value: &str) -> Option<String> {
    let digits = value.strip_prefix('#').unwrap_or(value);
    if digits.len() == 6 && digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Some(digits.to_ascii_lowercase())
    } else {
        None
    }
}

fn normalize_body(raw: Option<&str>) -> String {
    let Some(raw) = raw else { return String::new() };
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut collapsed = String::with_capacity(normalized.len());
    let mut newlines = 0usize;
    for ch in normalized.chars() {
        if ch == '\n' {
            newlines += 1;
            if newlines > 2 { continue; }
        } else if ch.is_control() {
            continue;
        } else {
            newlines = 0;
        }
        collapsed.push(ch);
    }
    let trimmed = collapsed.trim();
    if trimmed.chars().count() <= MAX_BODY_CHARS { return trimmed.to_string(); }
    let truncated: String = trimmed.chars().take(MAX_BODY_CHARS).collect();
    format!("{}…", truncated.trim_end())
}

fn normalize_labels(value: &Value) -> Result<Vec<NormalizedLabel>, String> {
    let rows = required_key(value, "labels", "labels")?
        .as_array().ok_or_else(|| "the issue response has no usable labels".to_string())?;
    if rows.len() > MAX_LABELS { return Err("the issue has more labels than the embed supports".into()); }
    let mut labels = Vec::new();
    for row in rows {
        // GitHub occasionally emits plain string labels in legacy payloads; those
        // have no color, which the label styling requires.
        let name = row.get("name").and_then(Value::as_str)
            .ok_or_else(|| "an issue label is missing its name".to_string())?;
        let color = row.get("color").and_then(Value::as_str).and_then(valid_hex_color)
            .ok_or_else(|| format!("the issue label '{}' has no usable color", bounded(name, 32)))?;
        let name = bounded(name, MAX_NAME_CHARS);
        if name.trim().is_empty() { return Err("an issue label has an empty name".into()); }
        labels.push(NormalizedLabel { name, color });
    }
    Ok(labels)
}

fn valid_avatar_url(value: &str) -> Option<String> {
    let parsed = url::Url::parse(value).ok()?;
    if parsed.scheme() != "https" || parsed.host_str()? != AVATAR_HOST { return None; }
    if !parsed.username().is_empty() || parsed.password().is_some() { return None; }
    Some(value.to_string())
}

fn normalize_assignees(value: &Value) -> Result<Vec<NormalizedAssignee>, String> {
    let rows = required_key(value, "assignees", "assignees")?
        .as_array().ok_or_else(|| "the issue response has no usable assignees".to_string())?;
    if rows.len() > MAX_ASSIGNEES { return Err("the issue has more assignees than the embed supports".into()); }
    let mut assignees = Vec::new();
    for row in rows {
        let login = row.get("login").and_then(Value::as_str)
            .ok_or_else(|| "an issue assignee is missing its login".to_string())?;
        let login = bounded(login, 39);
        if login.trim().is_empty() { return Err("an issue assignee has an empty login".into()); }
        let avatar = row.get("avatar_url").and_then(Value::as_str).and_then(valid_avatar_url)
            .ok_or_else(|| format!("the assignee '{login}' has no usable avatar"))?;
        assignees.push(NormalizedAssignee { login, avatar_url: avatar });
    }
    Ok(assignees)
}

fn normalize_milestone(value: &Value) -> Result<Option<NormalizedMilestone>, String> {
    let raw = required_key(value, "milestone", "milestone")?;
    if raw.is_null() { return Ok(None); }
    let title = required_string(raw, "title", "milestone title")?;
    let title = bounded(title, MAX_NAME_CHARS);
    if title.trim().is_empty() { return Err("the issue milestone has an empty title".into()); }
    let open = raw.get("open_issues").and_then(Value::as_u64)
        .ok_or_else(|| "the issue milestone is missing its open issue count".to_string())?;
    let closed = raw.get("closed_issues").and_then(Value::as_u64)
        .ok_or_else(|| "the issue milestone is missing its closed issue count".to_string())?;
    let total = open.saturating_add(closed);
    let percent = if total == 0 { 0 } else { closed.saturating_mul(100) / total };
    let due_display = match raw.get("due_on") {
        Some(Value::Null) | None => None,
        Some(value) => {
            let text = value.as_str().ok_or_else(|| "the issue milestone has no usable due date".to_string())?;
            Some(format_date(parse_timestamp(text, "milestone due date")?))
        }
    };
    let state = raw.get("state").and_then(Value::as_str).unwrap_or("open").to_string();
    if state != "open" && state != "closed" { return Err("the issue milestone has an unsupported state".into()); }
    Ok(Some(NormalizedMilestone { title, percent, due_display, state }))
}

fn normalize_status(value: &Value) -> Result<String, String> {
    // The workflow status is a preview-era addition: its absence means the
    // repository does not use it, which is a confirmed empty value rather
    // than a failure. A present but malformed value still fails closed.
    let Some(raw) = value.get("status") else { return Ok(String::new()); };
    if raw.is_null() { return Ok(String::new()); }
    // Issue statuses are in public preview: tolerate either a plain string or
    // the documented object shape with a name.
    if let Some(text) = raw.as_str() { return Ok(bounded(text, MAX_NAME_CHARS)); }
    let name = raw.get("name").and_then(Value::as_str)
        .ok_or_else(|| "the issue workflow status is missing its name".to_string())?;
    Ok(bounded(name, MAX_NAME_CHARS))
}

fn normalize_type(value: &Value) -> Result<String, String> {
    let Some(raw) = value.get("type") else { return Ok(String::new()); };
    if raw.is_null() { return Ok(String::new()); }
    if let Some(text) = raw.as_str() { return Ok(bounded(text, MAX_NAME_CHARS)); }
    let name = raw.get("name").and_then(Value::as_str)
        .ok_or_else(|| "the issue type is missing its name".to_string())?;
    Ok(bounded(name, MAX_NAME_CHARS))
}

fn normalize_custom_fields(value: &Value) -> (Vec<NormalizedCustomField>, bool) {
    // Repository custom issue fields are a young API surface. Recognized scalar
    // rows are displayed; anything unrecognized drops the whole section rather
    // than showing half of it. Absence of the key means the repository does not
    // use the feature.
    let Some(raw) = value.get("issue_field_values") else { return (Vec::new(), true); };
    let Some(rows) = raw.as_array() else { return (Vec::new(), false); };
    if rows.len() > MAX_CUSTOM_FIELDS { return (Vec::new(), false); }
    let mut fields = Vec::new();
    for row in rows {
        let Some(name) = row.get("field_name").or_else(|| row.get("name")).and_then(Value::as_str) else {
            return (Vec::new(), false);
        };
        let name = bounded(name, MAX_NAME_CHARS);
        if name.trim().is_empty() { return (Vec::new(), false); }
        let data_type = row.get("data_type").and_then(Value::as_str).unwrap_or("");
        let render_scalar = |value: Option<&Value>| -> Option<String> {
            match value {
                None | Some(Value::Null) => Some(String::new()),
                Some(Value::String(text)) => Some(bounded(text, MAX_NAME_CHARS)),
                Some(Value::Number(number)) => Some(number.to_string()),
                Some(Value::Bool(flag)) => Some(if *flag { "Yes".into() } else { "No".into() }),
                _ => None,
            }
        };
        let (display, colors) = match data_type {
            "single_select" | "multi_select" => {
                let raw_value = row.get("value").cloned().unwrap_or(Value::Null);
                let options: Vec<&Value> = match &raw_value {
                    Value::Null => Vec::new(),
                    Value::Array(items) => items.iter().collect(),
                    value @ Value::Object(_) => vec![value],
                    _ => return (Vec::new(), false),
                };
                let mut names = Vec::new();
                let mut option_colors = Vec::new();
                for option in options {
                    let Some(option_name) = option.get("name").or_else(|| option.get("title")).and_then(Value::as_str) else {
                        return (Vec::new(), false);
                    };
                    names.push(bounded(option_name, MAX_NAME_CHARS));
                    if let Some(color) = option.get("color").and_then(Value::as_str).and_then(valid_hex_color) {
                        option_colors.push(color);
                    }
                }
                (names.join(", "), option_colors)
            }
            "date" => {
                let Some(value) = render_scalar(row.get("value")) else { return (Vec::new(), false); };
                let display = if value.is_empty() { value } else {
                    match chrono::DateTime::parse_from_rfc3339(&value) {
                        Ok(parsed) => format_date(parsed.with_timezone(&chrono::Utc)),
                        Err(_) => {
                            // Plain dates without a time component arrive as yyyy-mm-dd.
                            match chrono::NaiveDate::parse_from_str(&value, "%Y-%m-%d") {
                                Ok(date) => date.format("%d/%m/%Y").to_string(),
                                Err(_) => value,
                            }
                        }
                    }
                };
                (display, Vec::new())
            }
            "text" | "number" | "" => {
                let Some(value) = render_scalar(row.get("value")) else { return (Vec::new(), false); };
                (value, Vec::new())
            }
            _ => return (Vec::new(), false),
        };
        if display.trim().is_empty() { continue; }
        fields.push(NormalizedCustomField { name, value: display, colors });
    }
    (fields, true)
}

/// Validates the complete issue payload against everything the active layouts
/// display. Hover-only fields are validated here as well; callers that render
/// without the hover popup still benefit because GitHub includes them in the
/// same response at no extra cost.
pub fn validate_issue(value: &Value, expected: &IssueMatch, hover: bool) -> Result<NormalizedIssue, String> {
    let object = value.as_object().ok_or_else(|| "the GitHub issue response was not an object".to_string())?;
    if object.contains_key("pull_request") {
        return Err("the bookmarked issue URL resolves to a pull request".into());
    }
    let number = value.get("number").and_then(Value::as_u64)
        .ok_or_else(|| "the issue response has no usable number".to_string())?;
    if number != expected.number {
        return Err("the GitHub issue response was for a different issue".into());
    }
    let html_url = required_string(value, "html_url", "issue URL")?;
    match_issue_url(html_url).ok_or_else(|| "the issue response has an invalid html_url".to_string())?;
    let title = bounded(required_string(value, "title", "issue title")?, MAX_TITLE_CHARS);
    if title.trim().is_empty() { return Err("the issue has an empty title".into()); }
    let state = required_string(value, "state", "issue state")?;
    if state != "open" && state != "closed" { return Err("the issue state is unsupported".into()); }
    let state_reason = match required_key(value, "state_reason", "issue state reason")? {
        Value::Null => String::new(),
        Value::String(reason) => {
            if !matches!(reason.as_str(), "completed" | "not_planned" | "reopened" | "duplicate") {
                return Err("the issue state reason is unsupported".into());
            }
            reason.clone()
        }
        _ => return Err("the issue state reason is unsupported".into()),
    };
    if state == "open" && !state_reason.is_empty() && state_reason != "reopened" {
        return Err("an open issue has a conflicting state reason".into());
    }
    let author = value.get("user").and_then(|user| user.get("login")).and_then(Value::as_str)
        .ok_or_else(|| "the issue response has no usable author".to_string())?;
    let author = bounded(author, 39);
    if author.trim().is_empty() { return Err("the issue author is empty".into()); }
    let created = parse_timestamp(required_string(value, "created_at", "creation date")?, "creation date")?;
    // body_text is the plain-text rendering requested through the full media type.
    // A missing or null body is a valid empty post; a present body must be text.
    let body = match value.get("body_text") {
        None | Some(Value::Null) => {
            match value.get("body") {
                None | Some(Value::Null) => String::new(),
                Some(Value::String(text)) => normalize_body(Some(text)),
                _ => return Err("the issue body is not text".into()),
            }
        }
        Some(Value::String(text)) => normalize_body(Some(text)),
        _ => return Err("the issue body is not text".into()),
    };
    // Hover-only fields are outside the card layout's requirements when the
    // popup is disabled: they are neither validated nor stored in that mode.
    let mut updated_display = String::new();
    let mut closed_display = None;
    let mut comments = 0;
    let mut locked = false;
    let mut lock_reason = String::new();
    let mut labels = Vec::new();
    let mut assignees = Vec::new();
    let mut milestone = None;
    let mut workflow_status = String::new();
    let mut issue_type = String::new();
    let mut custom_fields = Vec::new();
    let mut custom_fields_complete = true;
    if hover {
        updated_display = format_date(parse_timestamp(required_string(value, "updated_at", "update date")?, "update date")?);
        closed_display = match required_key(value, "closed_at", "closing date")? {
            Value::Null => {
                if state == "closed" { return Err("a closed issue has no closing date".into()); }
                None
            }
            Value::String(text) => Some(format_date(parse_timestamp(text, "closing date")?)),
            _ => return Err("the issue closing date is invalid".into()),
        };
        comments = value.get("comments").and_then(Value::as_u64)
            .ok_or_else(|| "the issue response has no usable comment count".to_string())?;
        locked = value.get("locked").and_then(Value::as_bool)
            .ok_or_else(|| "the issue response has no usable locked state".to_string())?;
        lock_reason = match required_key(value, "active_lock_reason", "lock reason")? {
            Value::Null => String::new(),
            Value::String(reason) => bounded(reason, MAX_NAME_CHARS),
            _ => return Err("the issue lock reason is invalid".into()),
        };
        labels = normalize_labels(value)?;
        assignees = normalize_assignees(value)?;
        milestone = normalize_milestone(value)?;
        workflow_status = normalize_status(value)?;
        issue_type = normalize_type(value)?;
        (custom_fields, custom_fields_complete) = normalize_custom_fields(value);
    }
    Ok(NormalizedIssue {
        repo_full: format!("{}/{}", expected.owner, expected.repo),
        number,
        title,
        state: state.into(),
        state_reason,
        author,
        created_display: format_date(created),
        body,
        labels,
        assignees,
        milestone,
        comments,
        updated_display,
        closed_display,
        locked,
        lock_reason,
        issue_type,
        workflow_status,
        custom_fields,
        custom_fields_complete,
    })
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedCommit {
    pub repo_full: String,
    pub sha: String,
    pub short_sha: String,
    pub title: String,
    pub body: String,
    pub author: String,
    pub created_display: String,
    /// Present only when GitHub proves the commit is the head of exactly one branch.
    pub branch: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    Unavailable,
    None,
    Pending,
    Failure,
    Success,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct CheckSummary {
    #[serde(default)]
    pub actions_only: bool,
    pub completed: u64,
    pub total: u64,
    pub state: CheckState,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedPullRequest {
    pub repo_full: String,
    pub number: u64,
    pub title: String,
    /// `open`, `closed`, `merged`, or `draft`.
    pub state: String,
    pub author: String,
    pub created_display: String,
    pub body: String,
    pub source_branch: String,
    pub target_branch: String,
    pub additions: u64,
    pub deletions: u64,
    pub checks: CheckSummary,
    pub labels: Vec<NormalizedLabel>,
    pub assignees: Vec<NormalizedAssignee>,
    pub milestone: Option<NormalizedMilestone>,
    pub comments: u64,
    pub updated_display: String,
    pub closed_display: Option<String>,
    pub locked: bool,
    pub lock_reason: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedRepository {
    pub owner: String,
    pub owner_avatar_url: String,
    pub name: String,
    pub description: String,
    pub stars: u64,
    pub watchers: u64,
    pub contributors: Option<u64>,
}

fn valid_branch_name(value: &str) -> Option<String> {
    let value = bounded(value, 256);
    if value.trim().is_empty() || value.contains("..") || value.starts_with('/') || value.ends_with('/')
        || value.bytes().any(|byte| byte.is_ascii_control() || matches!(byte, b' ' | b'~' | b'^' | b':' | b'?' | b'*' | b'[' | b'\\')) {
        return None;
    }
    Some(value)
}

/// The branches-where-head endpoint proves containment only for branch heads.
/// Exactly one result is therefore a reliable branch label; zero and multiple
/// results are both left empty instead of guessing the author's source branch.
pub fn validate_branch_heads(value: &Value) -> Result<Option<String>, String> {
    let rows = value.as_array().ok_or_else(|| "the branch response was not an array".to_string())?;
    if rows.len() != 1 { return Ok(None); }
    let name = rows[0].get("name").and_then(Value::as_str)
        .and_then(valid_branch_name)
        .ok_or_else(|| "the branch response has no usable branch name".to_string())?;
    Ok(Some(name))
}

pub fn validate_commit(value: &Value, expected: &CommitMatch, branch: Option<String>) -> Result<NormalizedCommit, String> {
    let sha = required_string(value, "sha", "commit SHA")?.to_ascii_lowercase();
    if sha != expected.sha { return Err("the GitHub commit response was for a different commit".into()); }
    let html_url = required_string(value, "html_url", "commit URL")?;
    if match_commit_url(html_url).is_none_or(|m| m.canonical != expected.canonical) { return Err("the commit response has an invalid html_url".into()); }
    let commit = value.get("commit").ok_or_else(|| "the commit response has no commit object".to_string())?;
    let message = required_string(commit, "message", "commit message")?;
    let normalized = message.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines = normalized.splitn(2, '\n');
    let title = bounded(lines.next().unwrap_or_default(), MAX_TITLE_CHARS);
    if title.trim().is_empty() { return Err("the commit has an empty title".into()); }
    let body = normalize_body(lines.next());
    let author = commit.get("author").ok_or_else(|| "the commit response has no author object".to_string())?;
    let author_name = bounded(required_string(author, "name", "commit author")?, MAX_NAME_CHARS);
    if author_name.trim().is_empty() { return Err("the commit author is empty".into()); }
    let created = parse_timestamp(required_string(author, "date", "commit date")?, "commit date")?;
    Ok(NormalizedCommit {
        repo_full: format!("{}/{}", expected.owner, expected.repo),
        short_sha: sha.chars().take(7).collect(),
        sha,
        title,
        body,
        author: author_name,
        created_display: format_date(created),
        branch,
    })
}

fn check_parts(total: u64, pending: u64, failed: u64) -> CheckSummary {
    let completed = total.saturating_sub(pending);
    let state = if total == 0 { CheckState::None } else if failed > 0 { CheckState::Failure } else if pending > 0 { CheckState::Pending } else { CheckState::Success };
    CheckSummary { completed, total, state, actions_only: false }
}

/// Validates the documented check-runs response. The whole first page must be
/// complete; silently extrapolating a larger total would invent check results.
pub fn validate_check_runs(value: &Value) -> Result<CheckSummary, String> {
    validate_runs(value, "check_runs", None)
}

pub fn validate_workflow_runs(value: &Value, sha: &str) -> Result<CheckSummary, String> {
    let mut summary = validate_runs(value, "workflow_runs", Some(sha))?;
    summary.actions_only = true;
    Ok(summary)
}

fn validate_runs(value: &Value, key: &str, head: Option<&str>) -> Result<CheckSummary, String> {
    let total = value.get("total_count").and_then(Value::as_u64)
        .ok_or_else(|| "the check-runs response has no usable total count".to_string())?;
    let rows = value.get(key).and_then(Value::as_array)
        .ok_or_else(|| "the check-runs response has no usable check list".to_string())?;
    if rows.len() as u64 != total {
        return Err("the repository has more checks than can be verified in one public response".into());
    }
    let mut pending = 0u64;
    let mut failed = 0u64;
    for row in rows {
        if let Some(sha) = head {
            if row["head_sha"].as_str().is_none_or(|s| !s.eq_ignore_ascii_case(sha)) {
                return Err("workflow run belongs to a different commit".into());
            }
        }
        let status = row.get("status").and_then(Value::as_str)
            .ok_or_else(|| "a check run has no usable status".to_string())?;
        if status != "completed" {
            if !matches!(status, "queued" | "in_progress" | "requested" | "waiting" | "pending") {
                return Err("a check run has an unsupported status".into());
            }
            pending += 1;
            continue;
        }
        let conclusion = row.get("conclusion").and_then(Value::as_str).unwrap_or("");
        if matches!(conclusion, "failure" | "cancelled" | "timed_out" | "action_required" | "startup_failure") {
            failed += 1;
        } else if !matches!(conclusion, "success" | "neutral" | "skipped") {
            return Err("a check run has an unsupported conclusion".into());
        }
    }
    Ok(check_parts(total, pending, failed))
}

/// Validates legacy commit statuses, which are separate from check runs but
/// still appear in GitHub's public pull-request check summary.
pub fn validate_commit_statuses(value: &Value) -> Result<CheckSummary, String> {
    let total = value.get("total_count").and_then(Value::as_u64)
        .ok_or_else(|| "the commit status response has no usable total count".to_string())?;
    let rows = value.get("statuses").and_then(Value::as_array)
        .ok_or_else(|| "the commit status response has no usable status list".to_string())?;
    if rows.len() as u64 != total {
        return Err("the repository has more commit statuses than can be verified in one public response".into());
    }
    let mut pending = 0u64;
    let mut failed = 0u64;
    for row in rows {
        match row.get("state").and_then(Value::as_str) {
            Some("pending") => pending += 1,
            Some("failure" | "error") => failed += 1,
            Some("success") => {}
            _ => return Err("a commit status has an unsupported state".into()),
        }
    }
    Ok(check_parts(total, pending, failed))
}

pub fn combine_checks(check_runs: CheckSummary, statuses: CheckSummary) -> CheckSummary {
    let total = check_runs.total.saturating_add(statuses.total);
    let completed = check_runs.completed.saturating_add(statuses.completed);
    let state = if total == 0 { CheckState::None }
        else if matches!(check_runs.state, CheckState::Failure) || matches!(statuses.state, CheckState::Failure) { CheckState::Failure }
        else if completed < total { CheckState::Pending }
        else { CheckState::Success };
    CheckSummary { completed, total, state, actions_only: false }
}

fn normalize_pull_body(value: &Value) -> Result<String, String> {
    match value.get("body") {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::String(text)) => Ok(normalize_body(Some(text))),
        _ => Err("the pull request body is not text".into()),
    }
}

pub fn validate_pull_request(value: &Value, expected: &PullMatch, checks: CheckSummary, hover: bool) -> Result<NormalizedPullRequest, String> {
    let number = value.get("number").and_then(Value::as_u64)
        .ok_or_else(|| "the pull request response has no usable number".to_string())?;
    if number != expected.number { return Err("the GitHub pull request response was for a different pull request".into()); }
    let html_url = required_string(value, "html_url", "pull request URL")?;
    if match_pull_url(html_url).is_none_or(|m| m.canonical != expected.canonical) { return Err("the pull request response has an invalid html_url".into()); }
    let title = bounded(required_string(value, "title", "pull request title")?, MAX_TITLE_CHARS);
    if title.trim().is_empty() { return Err("the pull request has an empty title".into()); }
    let state_raw = required_string(value, "state", "pull request state")?;
    if state_raw != "open" && state_raw != "closed" { return Err("the pull request state is unsupported".into()); }
    let merged = value.get("merged").and_then(Value::as_bool)
        .ok_or_else(|| "the pull request response has no usable merged state".to_string())?;
    let draft = value.get("draft").and_then(Value::as_bool)
        .ok_or_else(|| "the pull request response has no usable draft state".to_string())?;
    if merged && state_raw != "closed" { return Err("an open pull request is marked merged".into()); }
    let state = if merged { "merged" } else if draft && state_raw == "open" { "draft" } else { state_raw }.to_string();
    let author = value.get("user").and_then(|user| user.get("login")).and_then(Value::as_str)
        .ok_or_else(|| "the pull request response has no usable author".to_string())?;
    let author = bounded(author, 39);
    if author.trim().is_empty() { return Err("the pull request author is empty".into()); }
    let created = parse_timestamp(required_string(value, "created_at", "creation date")?, "creation date")?;
    let head_ref = value.pointer("/head/ref").and_then(Value::as_str).and_then(valid_branch_name)
        .ok_or_else(|| "the pull request response has no usable source branch".to_string())?;
    let base_ref = value.pointer("/base/ref").and_then(Value::as_str).and_then(valid_branch_name)
        .ok_or_else(|| "the pull request response has no usable target branch".to_string())?;
    let additions = value.get("additions").and_then(Value::as_u64)
        .ok_or_else(|| "the pull request response has no usable added-line count".to_string())?;
    let deletions = value.get("deletions").and_then(Value::as_u64)
        .ok_or_else(|| "the pull request response has no usable removed-line count".to_string())?;
    let review_comments = value.get("review_comments").and_then(Value::as_u64)
        .ok_or_else(|| "the pull request response has no usable review comment count".to_string())?;
    // GitHub exposes review comment counts, not resolved/unresolved review-issue
    // counts, through the unauthenticated REST API. When any exist, the brief's
    // completed/total row cannot be verified and the native bookmark must stay.
    if review_comments > 0 {
        return Err("GitHub does not expose resolved and total review issue counts for this pull request publicly".into());
    }
    let body = normalize_pull_body(value)?;

    let mut updated_display = String::new();
    let mut closed_display = None;
    let mut comments = 0;
    let mut locked = false;
    let mut lock_reason = String::new();
    let mut labels = Vec::new();
    let mut assignees = Vec::new();
    let mut milestone = None;
    if hover {
        updated_display = format_date(parse_timestamp(required_string(value, "updated_at", "update date")?, "update date")?);
        closed_display = match required_key(value, "closed_at", "closing date")? {
            Value::Null => {
                if state_raw == "closed" { return Err("a closed pull request has no closing date".into()); }
                None
            }
            Value::String(text) => Some(format_date(parse_timestamp(text, "closing date")?)),
            _ => return Err("the pull request closing date is invalid".into()),
        };
        comments = value.get("comments").and_then(Value::as_u64)
            .ok_or_else(|| "the pull request response has no usable comment count".to_string())?;
        locked = value.get("locked").and_then(Value::as_bool)
            .ok_or_else(|| "the pull request response has no usable locked state".to_string())?;
        lock_reason = match required_key(value, "active_lock_reason", "lock reason")? {
            Value::Null => String::new(),
            Value::String(reason) => bounded(reason, MAX_NAME_CHARS),
            _ => return Err("the pull request lock reason is invalid".into()),
        };
        labels = normalize_labels(value)?;
        assignees = normalize_assignees(value)?;
        milestone = normalize_milestone(value)?;
    }
    Ok(NormalizedPullRequest {
        repo_full: format!("{}/{}", expected.owner, expected.repo),
        number,
        title,
        state,
        author,
        created_display: format_date(created),
        body,
        source_branch: head_ref,
        target_branch: base_ref,
        additions,
        deletions,
        checks,
        labels,
        assignees,
        milestone,
        comments,
        updated_display,
        closed_display,
        locked,
        lock_reason,
    })
}

pub fn validate_repository(value: &Value, expected: &RepositoryMatch, contributors: Option<u64>) -> Result<NormalizedRepository, String> {
    let full_name = required_string(value, "full_name", "repository name")?;
    let expected_full = format!("{}/{}", expected.owner, expected.repo);
    if !full_name.eq_ignore_ascii_case(&expected_full) { return Err("the GitHub repository response was for a different repository".into()); }
    let name = bounded(required_string(value, "name", "repository title")?, MAX_NAME_CHARS);
    if name.trim().is_empty() { return Err("the repository title is empty".into()); }
    let owner_value = value.get("owner").ok_or_else(|| "the repository response has no owner".to_string())?;
    let owner = bounded(required_string(owner_value, "login", "repository owner")?, 39);
    if owner.trim().is_empty() { return Err("the repository owner is empty".into()); }
    let owner_avatar_url = owner_value.get("avatar_url").and_then(Value::as_str).and_then(valid_avatar_url)
        .ok_or_else(|| "the repository owner has no usable avatar".to_string())?;
    let description = match value.get("description") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) => bounded(text, MAX_BODY_CHARS),
        _ => return Err("the repository description is not text".into()),
    };
    let stars = value.get("stargazers_count").and_then(Value::as_u64)
        .ok_or_else(|| "the repository response has no usable star count".to_string())?;
    // watchers_count is a legacy alias for stars in current GitHub responses;
    // subscribers_count is the distinct watcher count shown by the eye icon.
    let watchers = value.get("subscribers_count").and_then(Value::as_u64)
        .ok_or_else(|| "the repository response has no verified watcher count".to_string())?;
    Ok(NormalizedRepository { owner, owner_avatar_url, name, description, stars, watchers, contributors })
}

pub fn issue_api_path(owner: &str, repo: &str, number: u64) -> String {
    format!("/repos/{owner}/{repo}/issues/{number}")
}

pub fn commit_api_path(owner: &str, repo: &str, sha: &str) -> String {
    format!("/repos/{owner}/{repo}/commits/{sha}")
}

pub fn commit_branch_heads_api_path(owner: &str, repo: &str, sha: &str) -> String {
    format!("/repos/{owner}/{repo}/commits/{sha}/branches-where-head")
}

pub fn pull_api_path(owner: &str, repo: &str, number: u64) -> String {
    format!("/repos/{owner}/{repo}/pulls/{number}")
}

pub fn check_runs_api_path(owner: &str, repo: &str, sha: &str) -> String {
    format!("/repos/{owner}/{repo}/commits/{sha}/check-runs?per_page=100")
}

pub fn workflow_runs_api_path(owner: &str, repo: &str, sha: &str) -> String {
    format!("/repos/{owner}/{repo}/actions/runs?head_sha={sha}&per_page=100&exclude_pull_requests=true")
}

pub fn commit_status_api_path(owner: &str, repo: &str, sha: &str) -> String {
    format!("/repos/{owner}/{repo}/commits/{sha}/status?per_page=100")
}

pub fn repository_api_path(owner: &str, repo: &str) -> String {
    format!("/repos/{owner}/{repo}")
}

pub fn contributors_api_path(owner: &str, repo: &str) -> String {
    format!("/repos/{owner}/{repo}/contributors?per_page=1&anon=true")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn complete_issue() -> Value {
        json!({
            "number": 123,
            "html_url": "https://github.com/anyproto/anytype-ts/issues/123",
            "title": "Bookmarks lose their preview",
            "state": "open",
            "state_reason": null,
            "user": {"login": "octocat"},
            "created_at": "2026-01-04T10:30:00Z",
            "updated_at": "2026-01-05T11:00:00Z",
            "closed_at": null,
            "comments": 0,
            "locked": false,
            "active_lock_reason": null,
            "body": "First line\n\nSecond line",
            "body_text": "First line\n\nSecond line",
            "labels": [{"name": "bug", "color": "D73A4A"}],
            "assignees": [{"login": "octocat", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4"}],
            "milestone": null,
            "status": null,
            "type": null
        })
    }

    fn expected() -> IssueMatch {
        match_issue_url("https://github.com/anyproto/anytype-ts/issues/123").unwrap()
    }

    #[test]
    fn matches_exact_issue_urls_and_canonicalizes() {
        let matched = match_issue_url("https://github.com/Anyproto/Anytype-Ts/issues/123?notification_referrer_id=1#issuecomment-5").unwrap();
        assert_eq!(matched.canonical, "https://github.com/anyproto/anytype-ts/issues/123");
        assert_eq!(matched.number, 123);
        assert_eq!(match_issue_url("https://github.com/anyproto/anytype-ts/issues/123/").unwrap().canonical, matched.canonical);
        assert_eq!(match_issue_url("https://www.github.com/anyproto/anytype-ts/issues/123").unwrap().canonical, matched.canonical);
        for rejected in [
            "https://github.com/anyproto/anytype-ts/issues/1234extra",
            "https://github.com/anyproto/anytype-ts/issues/0",
            "https://github.com/anyproto/anytype-ts/issues/",
            "https://github.com/anyproto/anytype-ts/pull/123",
            "https://github.com/anyproto/anytype-ts/issues/123/tasks",
            "https://evil.github.com/anyproto/anytype-ts/issues/123",
            "https://github.com.evil.test/anyproto/anytype-ts/issues/123",
            "https://user:pw@github.com/anyproto/anytype-ts/issues/123",
            "http://github.com/anyproto/anytype-ts/issues/123",
            "https://github.com:444/anyproto/anytype-ts/issues/123",
            "ftp://github.com/anyproto/anytype-ts/issues/123",
            "https://github.com/-bad/anytype-ts/issues/123",
            "https://github.com/anyproto/a b/issues/123",
        ] {
            assert!(match_issue_url(rejected).is_none(), "accepted {rejected}");
        }
    }

    #[test]
    fn validates_complete_issue_and_empty_collections() {
        let issue = validate_issue(&complete_issue(), &expected(), true).unwrap();
        assert_eq!(issue.repo_full, "anyproto/anytype-ts");
        assert_eq!(issue.title, "Bookmarks lose their preview");
        assert_eq!(issue.body, "First line\n\nSecond line");
        assert_eq!(issue.labels.len(), 1);
        assert_eq!(issue.labels[0].color, "d73a4a");
        assert_eq!(issue.comments, 0);
        assert!(issue.created_display.matches('/').count() == 2 && issue.created_display.len() == 10);
    }

    #[test]
    fn rejects_missing_required_fields_and_pull_requests() {
        for (mutate, reason) in [
            (Box::new(|value: &mut Value| { value.as_object_mut().unwrap().remove("title"); }) as Box<dyn Fn(&mut Value)>, "title"),
            (Box::new(|value: &mut Value| { value["state"] = json!("triaged"); }), "state"),
            (Box::new(|value: &mut Value| { value["labels"] = json!([{"name":"bug"}]); }), "labels"),
            (Box::new(|value: &mut Value| { value["assignees"] = json!([{"login":"octocat","avatar_url":"https://evil.test/x.png"}]); }), "assignees"),
            (Box::new(|value: &mut Value| { value["user"] = json!(null); }), "author"),
            (Box::new(|value: &mut Value| { value["comments"] = json!(-1); }), "comments"),
        ] {
            let mut value = complete_issue();
            mutate(&mut value);
            let error = validate_issue(&value, &expected(), true).unwrap_err();
            assert!(!error.is_empty(), "missing validation for {reason}");
        }
        let mut pr = complete_issue();
        pr["pull_request"] = json!({"url": "x"});
        assert!(validate_issue(&pr, &expected(), true).unwrap_err().contains("pull request"));
        let mut wrong = complete_issue();
        wrong["number"] = json!(124);
        assert!(validate_issue(&wrong, &expected(), true).unwrap_err().contains("different issue"));
    }

    #[test]
    fn accepts_closed_states_zero_counts_and_empty_body() {
        let mut value = complete_issue();
        value["state"] = json!("closed");
        value["state_reason"] = json!("not_planned");
        value["closed_at"] = json!("2026-01-06T12:00:00Z");
        value["body"] = json!(null);
        value["body_text"] = json!(null);
        value["labels"] = json!([]);
        value["assignees"] = json!([]);
        value["milestone"] = json!({"title":"v1.0","state":"open","open_issues":3,"closed_issues":2,"due_on":"2026-12-31T00:00:00Z"});
        let issue = validate_issue(&value, &expected(), true).unwrap();
        assert_eq!(issue.state_reason, "not_planned");
        assert!(issue.body.is_empty());
        assert!(issue.labels.is_empty() && issue.assignees.is_empty());
        assert_eq!(issue.milestone.as_ref().unwrap().percent, 40);
        assert_eq!(issue.milestone.as_ref().unwrap().due_display.as_deref().map(str::len), Some(10));
    }

    #[test]
    fn truncates_body_at_character_boundary_with_ellipsis() {
        let long = "ä".repeat(1200);
        let mut value = complete_issue();
        value["body_text"] = json!(long);
        let issue = validate_issue(&value, &expected(), true).unwrap();
        assert!(issue.body.ends_with('…'));
        assert!(issue.body.chars().count() <= 1001);
        let mut lines = complete_issue();
        lines["body_text"] = json!("a\n\n\n\n\nb");
        assert_eq!(validate_issue(&lines, &expected(), true).unwrap().body, "a\n\nb");
    }

    #[test]
    fn custom_fields_are_best_effort() {
        let mut value = complete_issue();
        value["issue_field_values"] = json!([
            {"field_name":"Priority","data_type":"single_select","value":{"name":"High","color":"ffaa00"}},
            {"field_name":"Estimate","data_type":"number","value":5},
            {"field_name":"Notes","data_type":"text","value":"hello"},
            {"field_name":"Empty","data_type":"text","value":null}
        ]);
        let issue = validate_issue(&value, &expected(), true).unwrap();
        assert!(issue.custom_fields_complete);
        assert_eq!(issue.custom_fields.len(), 3);
        assert_eq!(issue.custom_fields[0].value, "High");
        assert_eq!(issue.custom_fields[0].colors, vec!["ffaa00"]);
        assert_eq!(issue.custom_fields[1].value, "5");
        value["issue_field_values"] = json!([{"unexpected": true}]);
        let issue = validate_issue(&value, &expected(), true).unwrap();
        assert!(!issue.custom_fields_complete && issue.custom_fields.is_empty());
        value.as_object_mut().unwrap().remove("issue_field_values");
        assert!(validate_issue(&value, &expected(), true).unwrap().custom_fields_complete);
    }

    #[test]
    fn absent_preview_keys_are_confirmed_empty_not_failures() {
        let mut value = complete_issue();
        value.as_object_mut().unwrap().remove("status");
        value.as_object_mut().unwrap().remove("type");
        let issue = validate_issue(&value, &expected(), true).unwrap();
        assert!(issue.workflow_status.is_empty() && issue.issue_type.is_empty());
        // A present but malformed status still fails closed.
        value["status"] = json!({"unexpected": true});
        assert!(validate_issue(&value, &expected(), true).is_err());
    }

    #[test]
    fn hover_disabled_skips_hover_only_requirements() {
        // Without the hover layout, missing labels/assignees/milestone/comments
        // and the other popup fields are outside the requirements entirely.
        let mut value = complete_issue();
        let object = value.as_object_mut().unwrap();
        for key in ["labels", "assignees", "milestone", "comments", "updated_at", "closed_at", "locked", "active_lock_reason", "status", "type"] {
            object.remove(key);
        }
        let issue = validate_issue(&value, &expected(), false).unwrap();
        assert!(issue.labels.is_empty() && issue.milestone.is_none() && issue.updated_display.is_empty());
        // With the hover layout the same response fails closed instead.
        assert!(validate_issue(&value, &expected(), true).is_err());
    }

    #[test]
    fn real_github_response_validates_in_both_layouts() {
        // Captured from the live unauthenticated REST API (anytype-ts#2449)
        // with the full media type. Guards against schema drift between the
        // documented response shape and what GitHub actually returns.
        let bytes = std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests").join("fixtures").join("real-github-issue.json")).unwrap();
        let value: Value = serde_json::from_slice(&bytes).unwrap();
        let matched = match_issue_url("https://github.com/anyproto/anytype-ts/issues/2449").unwrap();
        let full = validate_issue(&value, &matched, true).unwrap();
        assert_eq!(full.number, 2449);
        assert_eq!(full.repo_full, "anyproto/anytype-ts");
        assert!(!full.title.is_empty() && !full.author.is_empty());
        assert_eq!(full.labels.len(), 1);
        assert_eq!(full.labels[0].name, "bug");
        assert_eq!(full.workflow_status, "Backlog");
        assert!(validate_issue(&value, &matched, false).is_ok());
        // The response is complete enough for a full render with the hover layout.
        let entry = crate::web_embeds_css::EmbedEntry {
            urls: vec!["https://github.com/anyproto/anytype-ts/issues/2449".into()],
            issue: full,
            avatars: std::collections::BTreeMap::new(),
            hover: true,
        };
        let css = crate::web_embeds_css::render(&[entry]).unwrap();
        assert!(css.contains("GitHub"));
    }
}
