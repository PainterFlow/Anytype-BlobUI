//! Custom website embed metadata validation.
//!
//! Websites opt in with one explicit JSON metadata script embedded in the
//! final HTML document itself. All presentation strings are treated as plain
//! text, image references must resolve to the final document's exact origin,
//! and no JavaScript, HTML, remote metadata document, or executable SVG is ever
//! accepted.

use crate::web_embeds_html::metadata_script;
use crate::web_embeds_http::validate_public_url;
use serde_json::Value;
use url::Url;

const MAX_HTML_BYTES: usize = 768 * 1024;
const MAX_TEXT_CHARS: usize = 1000;
const MAX_TITLE_CHARS: usize = 512;
const MAX_NAME_CHARS: usize = 256;
const MAX_ATTACHMENTS: usize = 3;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct CustomMatch {
    pub canonical: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedCustomEmbed {
    pub final_url: String,
    #[serde(default)]
    pub favicon_url: Option<String>,
    pub site_name: String,
    pub title: String,
    pub description: String,
    pub author: String,
    pub author_avatar_url: Option<String>,
    pub published_display: String,
    pub attachments: Vec<String>,
}

/// Matches any syntactically public HTTPS URL. The caller gives built-in
/// providers precedence; this matcher only supplies the canonical grouping key.
pub fn match_custom_url(value: &str) -> Option<CustomMatch> {
    let mut parsed = validate_public_url(value.trim()).ok()?;
    parsed.set_fragment(None);
    Some(CustomMatch {
        canonical: parsed.as_str().to_string(),
    })
}

fn strip_controls(value: &str) -> String {
    value
        .chars()
        .filter(|ch| !ch.is_control() || *ch == '\n')
        .collect()
}

fn bounded(value: &str, max: usize) -> String {
    let clean = strip_controls(value);
    if clean.chars().count() <= max {
        return clean;
    }
    clean.chars().take(max).collect()
}

fn required_string<'a>(value: &'a Value, key: &str, field: &str) -> Result<&'a str, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("the custom embed metadata has no usable {field}"))
}

fn optional_string(value: &Value, key: &str, field: &str, max: usize) -> Result<String, String> {
    match value.get(key) {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::String(text)) => Ok(bounded(text, max)),
        _ => Err(format!("the custom embed metadata {field} is not text")),
    }
}

fn parse_date_display(value: &str) -> Option<String> {
    if let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(value) {
        let local: chrono::DateTime<chrono::Local> = parsed.with_timezone(&chrono::Local);
        return Some(local.format("%d/%m/%Y").to_string());
    }
    if let Ok(date) = chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d") {
        return Some(date.format("%d/%m/%Y").to_string());
    }
    None
}

fn same_origin_url(base: &Url, raw: &str, field: &str) -> Result<String, String> {
    if raw.trim().is_empty() || raw.contains('\\') || raw.chars().any(char::is_control) {
        return Err(format!("the custom embed metadata {field} URL is invalid"));
    }
    if raw.len() > 2048 {
        return Err(format!("the custom embed metadata {field} URL is too long"));
    }
    let joined = base
        .join(raw)
        .map_err(|_| format!("the custom embed metadata {field} URL is invalid"))?;
    let validated = validate_public_url(joined.as_str())
        .map_err(|_| format!("the custom embed metadata {field} URL is not a public HTTPS URL"))?;
    if validated.origin() != base.origin() {
        return Err(format!(
            "the custom embed metadata {field} URL must stay on the page's origin"
        ));
    }
    Ok(validated.as_str().to_string())
}

/// Validates the final HTML response and its one explicit metadata script.
/// Validate every URL, even when the current viewer hides attachments.
pub fn validate_custom_html(
    html: &str,
    final_url: &str,
    attachment_limit: usize,
) -> Result<NormalizedCustomEmbed, String> {
    if html.len() > MAX_HTML_BYTES {
        return Err("the custom website response exceeds the metadata payload limit".into());
    }
    let final_parsed = validate_public_url(final_url)?;
    let (script, icons) = metadata_script(html)?;
    let value: Value = serde_json::from_str(&script)
        .map_err(|_| "the BlobUI embed metadata is not valid JSON".to_string())?;
    if value.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("the BlobUI embed metadata has an unsupported version".into());
    }
    let site_name = bounded(
        required_string(&value, "siteName", "site name")?,
        MAX_NAME_CHARS,
    );
    let title = bounded(required_string(&value, "title", "title")?, MAX_TITLE_CHARS);
    if site_name.trim().is_empty() || title.trim().is_empty() {
        return Err("the custom embed metadata has an empty site name or title".into());
    }
    let description = optional_string(&value, "description", "description", MAX_TEXT_CHARS)?;
    let (author, author_avatar_url) = match value.get("author") {
        None | Some(Value::Null) => (String::new(), None),
        Some(Value::Object(object)) => {
            let name = object
                .get("name")
                .and_then(Value::as_str)
                .filter(|name| !name.trim().is_empty())
                .ok_or_else(|| "the custom embed author has no name".to_string())?;
            let name = bounded(name, MAX_NAME_CHARS);
            let avatar = match object.get("avatar") {
                None | Some(Value::Null) => None,
                Some(Value::String(raw)) => {
                    Some(same_origin_url(&final_parsed, raw, "author avatar")?)
                }
                _ => return Err("the custom embed metadata author avatar is not a URL".into()),
            };
            (name, avatar)
        }
        _ => return Err("the custom embed metadata author is invalid".into()),
    };
    let published_display = match value.get("publishedAt") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(raw)) => parse_date_display(raw)
            .ok_or_else(|| "the custom embed metadata publication date is invalid".to_string())?,
        _ => return Err("the custom embed metadata publication date is invalid".into()),
    };
    let mut attachments = Vec::new();
    match value.get("attachments") {
        None | Some(Value::Null) => {}
        Some(Value::Array(rows)) => {
            if rows.len() > MAX_ATTACHMENTS {
                return Err(
                    "the custom embed metadata contains more than three attachments".into(),
                );
            }
            for row in rows {
                if row.get("type").and_then(Value::as_str) != Some("image") {
                    return Err(
                        "only image attachments are supported in custom website embeds".into(),
                    );
                }
                let raw = row
                    .get("url")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "a custom website attachment has no URL".to_string())?;
                attachments.push(same_origin_url(&final_parsed, raw, "attachment")?);
            }
        }
        _ => return Err("the custom embed metadata attachments are invalid".into()),
    }
    attachments.truncate(attachment_limit.min(MAX_ATTACHMENTS));
    Ok(NormalizedCustomEmbed {
        final_url: final_parsed.as_str().to_string(),
        favicon_url: icons.iter().filter_map(|href| same_origin_url(&final_parsed, href, "favicon").ok())
            .find(|url| {
                let path = url.split(['?', '#']).next().unwrap_or_default().to_ascii_lowercase();
                !path.ends_with(".svg") && !path.ends_with(".ico")
            }),
        site_name,
        title,
        description,
        author,
        author_avatar_url,
        published_display,
        attachments,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn html(metadata: &str) -> String {
        format!("<!doctype html><html><head><script type=\"application/json\" data-blobui-embed>{metadata}</script></head><body>page</body></html>")
    }

    #[test]
    fn validates_same_origin_structured_metadata() {
        let page = html(
            r#"{"version":1,"siteName":"Example","title":"Hello","description":"World","author":{"name":"Ada","avatar":"/a.png"},"publishedAt":"2026-01-04","attachments":[{"type":"image","url":"/image.png"}]}"#,
        );
        let embed = validate_custom_html(&page, "https://example.com/articles/hello", 1).unwrap();
        assert_eq!(embed.site_name, "Example");
        assert_eq!(embed.attachments, vec!["https://example.com/image.png"]);
        assert!(embed.author_avatar_url.is_some());
        assert!(validate_custom_html(&page, "https://example.com/a", 0)
            .unwrap()
            .attachments
            .is_empty());
        assert!(validate_custom_html(
            &page.replace("2026-01-04", "2026-01-04garbage"),
            "https://example.com/a",
            1
        )
        .is_err());
    }

    #[test]
    fn rejects_remote_attachments_multiple_scripts_and_executable_urls() {
        let remote = html(
            r#"{"version":1,"siteName":"Example","title":"Hello","attachments":[{"type":"image","url":"https://evil.example/x.png"}]}"#,
        );
        assert!(validate_custom_html(&remote, "https://example.com/a", 1).is_err());
        assert!(validate_custom_html(&remote, "https://example.com/a", 0).is_err());
        let js = html(
            r#"{"version":1,"siteName":"Example","title":"Hello","author":{"name":"A","avatar":"javascript:alert(1)"}}"#,
        );
        assert!(validate_custom_html(&js, "https://example.com/a", 1).is_err());
        let two = format!(
            "{}{}",
            html(r#"{"version":1,"siteName":"A","title":"A"}"#),
            html(r#"{"version":1,"siteName":"A","title":"B"}"#)
        );
        assert!(validate_custom_html(&two, "https://example.com/a", 1).is_err());
    }
}
