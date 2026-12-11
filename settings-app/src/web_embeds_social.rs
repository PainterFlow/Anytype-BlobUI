//! YouTube, Bluesky, and X URL matching plus public-metadata validation.
//!
//! The validators distinguish verified public fields from unavailable fields.
//! Optional counters remain empty when a provider does not expose them; callers
//! decide whether the active layout can render without them. No credentials,
//! bot tokens, shared bearer tokens, or OAuth flows are used.

use crate::web_embeds_html::decode_entities;
use serde_json::Value;

const MAX_TEXT_CHARS: usize = 1000;
const MAX_TITLE_CHARS: usize = 512;
const MAX_NAME_CHARS: usize = 256;
const MAX_ATTACHMENTS: usize = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NsfwFilter {
    DontRender,
    Blur,
    NoFilter,
}

impl NsfwFilter {
    pub fn parse(value: &str) -> Self {
        match value {
            "blur" => Self::Blur,
            "none" | "noFilter" => Self::NoFilter,
            _ => Self::DontRender,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct YouTubeMatch {
    pub id: String,
    pub canonical: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct BlueskyMatch {
    pub handle: String,
    pub rkey: String,
    pub canonical: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct XMatch {
    pub username: String,
    pub id: String,
    pub canonical: String,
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

fn valid_youtube_id(value: &str) -> bool {
    value.len() == 11
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// Matches canonical watch, short, and youtu.be video permalinks. Query and
/// fragment variants share one canonical metadata entry, while their original
/// spellings stay available as exact CSS selectors.
pub fn match_youtube_url(value: &str) -> Option<YouTubeMatch> {
    let parsed = url::Url::parse(value.trim()).ok()?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    if parsed.port_or_known_default() != Some(443) {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let segments: Vec<&str> = parsed
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect();
    let id = if host == "youtu.be" {
        if segments.len() != 1 {
            return None;
        }
        segments[0].to_string()
    } else if matches!(
        host.as_str(),
        "youtube.com" | "www.youtube.com" | "m.youtube.com"
    ) {
        if segments.len() == 1 && segments[0] == "watch" {
            parsed
                .query_pairs()
                .find(|(key, _)| key == "v")?
                .1
                .to_string()
        } else if segments.len() == 2 && segments[0] == "shorts" {
            segments[1].to_string()
        } else {
            return None;
        }
    } else {
        return None;
    };
    if !valid_youtube_id(&id) {
        return None;
    }
    Some(YouTubeMatch {
        canonical: format!("https://www.youtube.com/watch?v={id}"),
        id,
    })
}

fn valid_bsky_handle(value: &str) -> bool {
    value.len() <= 253
        && value.contains('.')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
        && value
            .split('.')
            .all(|part| !part.is_empty() && !part.starts_with('-') && !part.ends_with('-'))
}

pub fn match_bluesky_url(value: &str) -> Option<BlueskyMatch> {
    let parsed = url::Url::parse(value.trim()).ok()?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    if parsed.port_or_known_default() != Some(443) {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host != "bsky.app" && host != "www.bsky.app" {
        return None;
    }
    let segments: Vec<&str> = parsed
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect();
    if segments.len() != 4 || segments[0] != "profile" || segments[2] != "post" {
        return None;
    }
    let handle = segments[1].to_ascii_lowercase();
    let rkey = segments[3].to_string();
    if !valid_bsky_handle(&handle)
        || rkey.is_empty()
        || rkey.len() > 32
        || !rkey.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return None;
    }
    Some(BlueskyMatch {
        canonical: format!("https://bsky.app/profile/{handle}/post/{rkey}"),
        handle,
        rkey,
    })
}

fn valid_x_username(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 20
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

pub fn match_x_url(value: &str) -> Option<XMatch> {
    let parsed = url::Url::parse(value.trim()).ok()?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    if parsed.port_or_known_default() != Some(443) {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !matches!(
        host.as_str(),
        "x.com" | "www.x.com" | "twitter.com" | "www.twitter.com" | "mobile.twitter.com"
    ) {
        return None;
    }
    let segments: Vec<&str> = parsed
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect();
    if segments.len() < 3 || segments.len() > 5 || segments[1] != "status" {
        return None;
    }
    if segments.len() == 4 && segments[3] != "photo" && segments[3] != "video" {
        return None;
    }
    if segments.len() == 5
        && (segments[3] != "photo" && segments[3] != "video"
            || segments[4].len() != 1
            || !segments[4].bytes().all(|byte| byte.is_ascii_digit()))
    {
        return None;
    }
    let username = segments[0].to_ascii_lowercase();
    let id = segments[2].to_string();
    if !valid_x_username(&username)
        || id.starts_with('0')
        || id.parse::<u64>().is_err()
        || !id.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    Some(XMatch {
        canonical: format!("https://x.com/{username}/status/{id}"),
        username,
        id,
    })
}

pub fn bluesky_endpoint(post: &BlueskyMatch) -> String {
    format!("https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=at%3A%2F%2F{}%2Fapp.bsky.feed.post%2F{}&depth=0&parentHeight=0", post.handle, post.rkey)
}

pub fn x_endpoint(post: &XMatch) -> String {
    format!(
        "https://cdn.syndication.twimg.com/tweet-result?id={}&lang=en&token={}",
        post.id,
        x_syndication_token(&post.id)
    )
}

// The public widget computes this query value from the post ID, without
// authentication. Match Number.toString(36) fractional rounding and remove
// zeros and the radix point as the widget does.
fn x_syndication_token(id: &str) -> String {
    let number = id.parse::<f64>().unwrap_or(0.0) / 1e15 * std::f64::consts::PI;
    let mut integer = number.trunc() as u64;
    let mut fraction = number.fract();
    let mut tolerance = (number.next_up() - number) / 2.0;
    let mut digits = Vec::new();
    while fraction > 0.0 && fraction >= tolerance {
        fraction *= 36.0;
        tolerance *= 36.0;
        let digit = fraction.trunc() as u32;
        digits.push(digit);
        fraction = fraction.fract();
        if (fraction > 0.5 || fraction == 0.5 && digit % 2 == 1) && fraction + tolerance > 1.0 {
            while digits.last() == Some(&35) {
                digits.pop();
            }
            if let Some(last) = digits.last_mut() {
                *last += 1;
            } else {
                integer += 1;
            }
            break;
        }
    }
    while integer > 0 {
        digits.insert(0, (integer % 36) as u32);
        integer /= 36;
    }
    digits
        .into_iter()
        .filter(|digit| *digit != 0)
        .filter_map(|digit| char::from_digit(digit, 36))
        .collect()
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct RichSegment {
    pub text: String,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub italic: bool,
    #[serde(default)]
    pub underline: bool,
    #[serde(default)]
    pub strike: bool,
    #[serde(default)]
    pub code: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct RichStyle {
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    code: bool,
}

fn markdown_tokens() -> [(&'static str, fn(RichStyle) -> RichStyle); 6] {
    [
        ("**", |mut style| {
            style.bold = !style.bold;
            style
        }),
        ("__", |mut style| {
            style.underline = !style.underline;
            style
        }),
        ("~~", |mut style| {
            style.strike = !style.strike;
            style
        }),
        ("++", |mut style| {
            style.underline = !style.underline;
            style
        }),
        ("*", |mut style| {
            style.italic = !style.italic;
            style
        }),
        ("_", |mut style| {
            style.italic = !style.italic;
            style
        }),
    ]
}

fn push_segment(output: &mut Vec<RichSegment>, text: &str, style: RichStyle) {
    if text.is_empty() {
        return;
    }
    output.push(RichSegment {
        text: text.into(),
        bold: style.bold,
        italic: style.italic,
        underline: style.underline,
        strike: style.strike,
        code: style.code,
    });
}

fn parse_markdown_level(
    input: &str,
    style: RichStyle,
    depth: usize,
    output: &mut Vec<RichSegment>,
) {
    if depth > 8 {
        push_segment(output, input, style);
        return;
    }
    let mut cursor = 0usize;
    while cursor < input.len() {
        let rest = &input[cursor..];
        if rest.starts_with("```") {
            if let Some(end) = rest[3..].find("```") {
                let body_start = cursor + 3;
                let body_end = body_start + end;
                let mut code_style = style;
                code_style.code = true;
                parse_plain_bounded(&input[body_start..body_end], code_style, output);
                cursor = body_end + 3;
                continue;
            }
        }
        let mut matched = false;
        for (token, update) in markdown_tokens() {
            if !rest.starts_with(token) {
                continue;
            }
            let inner_start = cursor + token.len();
            let Some(end) = input[inner_start..].find(token) else {
                continue;
            };
            if end == 0 {
                continue;
            }
            let inner_end = inner_start + end;
            let next = update(style);
            parse_markdown_level(&input[inner_start..inner_end], next, depth + 1, output);
            cursor = inner_end + token.len();
            matched = true;
            break;
        }
        if !matched {
            // Consume one Unicode scalar so multi-byte text is never split.
            let width = rest.chars().next().map(char::len_utf8).unwrap_or(1);
            let mut literal_end = cursor + width;
            while literal_end < input.len() {
                let candidate = &input[literal_end..];
                if candidate.starts_with("```")
                    || markdown_tokens().iter().any(|(token, _)| {
                        candidate.starts_with(token)
                            && input[literal_end + token.len()..].find(token).is_some()
                    })
                {
                    break;
                }
                literal_end += candidate.chars().next().map(char::len_utf8).unwrap_or(1);
            }
            push_segment(output, &input[cursor..literal_end], style);
            cursor = literal_end;
        }
    }
}

fn parse_plain_bounded(input: &str, style: RichStyle, output: &mut Vec<RichSegment>) {
    push_segment(output, &bounded(input, MAX_TEXT_CHARS), style);
}

pub fn parse_safe_markdown(input: &str) -> Vec<RichSegment> {
    let normalized = input.replace("\r\n", "\n").replace('\r', "\n");
    let bounded_input = bounded(normalized.trim(), MAX_TEXT_CHARS);
    let mut output = Vec::new();
    parse_markdown_level(&bounded_input, RichStyle::default(), 0, &mut output);
    if output.is_empty() && !bounded_input.is_empty() {
        push_segment(&mut output, &bounded_input, RichStyle::default());
    }
    output
}

pub fn rich_plain_text(segments: &[RichSegment]) -> String {
    segments
        .iter()
        .map(|segment| segment.text.as_str())
        .collect()
}

fn censor_word(word: &str) -> String {
    let chars: Vec<char> = word.chars().collect();
    if chars.len() <= 2 {
        return "*".repeat(chars.len());
    }
    format!(
        "{}{}{}",
        chars[0],
        "*".repeat(chars.len().saturating_sub(2)),
        chars[chars.len() - 1]
    )
}

// Mask after parsing so repeated asterisks stay literal in formatted runs.
fn post_text(text: &str, mask: bool) -> Vec<RichSegment> {
    let mut runs = parse_safe_markdown(text);
    if mask {
        for run in &mut runs {
            run.text = censor_naughty_words(&run.text);
        }
    }
    runs
}

fn censor_naughty_words(input: &str) -> String {
    const WORDS: [&str; 10] = [
        "fuck", "shit", "bitch", "cunt", "dick", "pussy", "whore", "slut", "nigger", "faggot",
    ];
    let mut output = String::with_capacity(input.len());
    let mut word = String::new();
    let flush = |word: &mut String, output: &mut String| {
        if word.is_empty() {
            return;
        }
        if WORDS.contains(&word.to_ascii_lowercase().as_str()) {
            output.push_str(&censor_word(word));
        } else {
            output.push_str(word);
        }
        word.clear();
    };
    for ch in input.chars() {
        if ch.is_alphanumeric() {
            word.push(ch);
        } else {
            flush(&mut word, &mut output);
            output.push(ch);
        }
    }
    flush(&mut word, &mut output);
    output
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedYouTubeVideo {
    pub id: String,
    pub title: String,
    pub channel: String,
    pub published_display: String,
    pub thumbnail_url: String,
    pub views: Option<u64>,
    pub likes: Option<u64>,
    pub comments: Option<u64>,
    pub dislikes: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NormalizedSocialPost {
    pub provider: String,
    pub display_name: String,
    pub username: String,
    pub avatar_url: String,
    pub text: Vec<RichSegment>,
    pub like_count: Option<u64>,
    pub reply_count: Option<u64>,
    pub repost_count: Option<u64>,
    pub view_count: Option<u64>,
    pub attachments: Vec<String>,
    pub video_count: u64,
    pub nsfw: bool,
    pub blur_attachments: bool,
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

fn youtube_player(html: &str) -> Option<Value> {
    // Parse the JSON assignment only. The rest of the script is never executed.
    html.match_indices("ytInitialPlayerResponse")
        .find_map(|(offset, key)| {
            let tail = &html[offset + key.len()..];
            let json = tail.trim_start().strip_prefix('=')?.trim_start();
            if !json.starts_with('{') {
                return None;
            }
            serde_json::Deserializer::from_str(json)
                .into_iter::<Value>()
                .next()?
                .ok()
        })
}

fn json_text(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|text| !text.trim().is_empty())
}

fn json_count(value: Option<&Value>) -> Option<u64> {
    match value {
        Some(Value::Number(number)) => number.as_u64(),
        Some(Value::String(text)) if text.bytes().all(|byte| byte.is_ascii_digit()) => {
            text.parse().ok()
        }
        _ => None,
    }
}

/// Extracts verified video metadata from the public watch page. YouTube does
/// not expose a public no-key API for all counters; absent counters remain
/// `None` instead of being inferred from unrelated page state.
pub fn validate_youtube_html(
    html: &str,
    expected: &YouTubeMatch,
) -> Result<NormalizedYouTubeVideo, String> {
    if html.len() > 3 * 1024 * 1024 {
        return Err("the YouTube watch page is larger than the supported metadata limit".into());
    }
    let player = youtube_player(html);
    if player
        .as_ref()
        .and_then(|item| item.pointer("/playabilityStatus/status"))
        .and_then(Value::as_str)
        != Some("OK")
    {
        return Err("YouTube did not return a playable public video".into());
    }
    let video_details = player.as_ref().and_then(|value| value.get("videoDetails"));
    if video_details
        .and_then(|details| details.get("isPrivate"))
        .and_then(Value::as_bool)
        == Some(true)
    {
        return Err("YouTube marked this video private".into());
    }
    let microformat = player
        .as_ref()
        .and_then(|value| value.pointer("/microformat/playerMicroformatRenderer"));
    let title = json_text(video_details.and_then(|value| value.get("title")))
        .or_else(|| microformat.and_then(|value| json_text(value.get("title"))))
        .ok_or_else(|| "the YouTube page has no verified video title".to_string())?;
    let channel = json_text(video_details.and_then(|value| value.get("author")))
        .or_else(|| microformat.and_then(|value| json_text(value.get("ownerChannelName"))))
        .ok_or_else(|| "the YouTube page has no verified channel name".to_string())?;
    let published = json_text(microformat.and_then(|value| value.get("publishDate")))
        .or_else(|| json_text(microformat.and_then(|value| value.get("uploadDate"))))
        .and_then(|value| parse_date_display(&value))
        .ok_or_else(|| "the YouTube page has no verified publication date".to_string())?;
    let external_id = json_text(video_details.and_then(|value| value.get("videoId")))
        .or_else(|| json_text(microformat.and_then(|value| value.get("externalVideoId"))));
    if external_id.as_deref() != Some(expected.id.as_str()) {
        return Err("the YouTube metadata was for a different video".into());
    }
    let views = json_count(video_details.and_then(|value| value.get("viewCount")));
    let likes = json_count(microformat.and_then(|value| value.get("likeCount")));
    let comments = json_count(microformat.and_then(|value| value.get("commentCount")))
        .or_else(|| json_count(video_details.and_then(|value| value.get("commentCount"))));
    Ok(NormalizedYouTubeVideo {
        id: expected.id.clone(),
        title: bounded(&title, MAX_TITLE_CHARS),
        channel: bounded(&channel, MAX_NAME_CHARS),
        published_display: published,
        thumbnail_url: format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", expected.id),
        views,
        likes,
        comments,
        dislikes: json_count(microformat.and_then(|value| value.get("dislikeCount"))),
    })
}

fn valid_cdn_url(value: &str, host: &str) -> Option<String> {
    let parsed = crate::web_embeds_http::validate_public_url(value).ok()?;
    if parsed.host_str()? != host {
        return None;
    }
    Some(parsed.to_string())
}

fn bluesky_media(embed: &Value, images: &mut Vec<String>, videos: &mut u64) -> Result<(), String> {
    let kind = embed
        .get("$type")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let media = if kind == "app.bsky.embed.recordWithMedia#view" {
        embed.get("media").unwrap_or(embed)
    } else {
        embed
    };
    let media_kind = media
        .get("$type")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if media_kind == "app.bsky.embed.images#view" {
        let rows = media
            .get("images")
            .and_then(Value::as_array)
            .ok_or_else(|| "the Bluesky image attachment list is invalid".to_string())?;
        if rows.len() > 4 {
            return Err(
                "the Bluesky post has more image attachments than the embed supports".into(),
            );
        }
        for row in rows {
            let url = row
                .get("thumb")
                .or_else(|| row.get("fullsize"))
                .and_then(Value::as_str)
                .and_then(|url| valid_cdn_url(url, "cdn.bsky.app"))
                .ok_or_else(|| "a Bluesky image attachment has no usable CDN URL".to_string())?;
            images.push(url);
        }
    } else if media_kind == "app.bsky.embed.video#view" {
        *videos += 1;
    } else if !matches!(
        media_kind,
        "app.bsky.embed.external#view" | "app.bsky.embed.record#view"
    ) {
        return Err("the Bluesky attachment type is unavailable or unsupported".into());
    }
    Ok(())
}

fn labels_include_nsfw(labels: &Value) -> Result<bool, String> {
    let rows = labels
        .as_array()
        .ok_or_else(|| "the post labels are unavailable".to_string())?;
    let mut sensitive = false;
    for row in rows {
        let Some(value) = row.get("val").and_then(Value::as_str) else {
            return Err("a post label is malformed".into());
        };
        if matches!(value, "!hide" | "!no-unauthenticated") {
            return Err("Bluesky has restricted public display of this post".into());
        }
        if matches!(
            value,
            "porn"
                | "sexual"
                | "nudity"
                | "graphic-media"
                | "gore"
                | "corpse"
                | "self-harm"
                | "!warn"
        ) {
            sensitive = true;
        }
    }
    Ok(sensitive)
}

/// Validates the documented public Bluesky post-thread response. Counts and
/// self labels must be explicit so filtering never infers sensitive content.
pub fn validate_bluesky_thread(
    value: &Value,
    expected: &BlueskyMatch,
    attachment_limit: usize,
    filter: NsfwFilter,
) -> Result<NormalizedSocialPost, String> {
    let post = value
        .pointer("/thread/post")
        .ok_or_else(|| "the Bluesky response has no post".to_string())?;
    let uri = post.get("uri").and_then(Value::as_str).unwrap_or_default();
    let did = post
        .pointer("/author/did")
        .and_then(Value::as_str)
        .filter(|id| id.starts_with("did:"))
        .ok_or_else(|| "the Bluesky response has no author identity".to_string())?;
    if uri != format!("at://{did}/app.bsky.feed.post/{}", expected.rkey) {
        return Err("the Bluesky response was for a different post".into());
    }
    let author = post
        .get("author")
        .ok_or_else(|| "the Bluesky post has no author".to_string())?;
    let handle = author
        .get("handle")
        .and_then(Value::as_str)
        .ok_or_else(|| "the Bluesky post has no author handle".to_string())?;
    if !handle.eq_ignore_ascii_case(&expected.handle) {
        return Err("the Bluesky response was for a different author".into());
    }
    let display_name = author
        .get("displayName")
        .and_then(Value::as_str)
        .unwrap_or(handle);
    let avatar_url = author
        .get("avatar")
        .and_then(Value::as_str)
        .and_then(|url| valid_cdn_url(url, "cdn.bsky.app"))
        .ok_or_else(|| "the Bluesky author has no usable avatar".to_string())?;
    let text = post
        .pointer("/record/text")
        .and_then(Value::as_str)
        .ok_or_else(|| "the Bluesky post text is unavailable".to_string())?;
    let like_count = json_count(post.get("likeCount"))
        .ok_or_else(|| "the Bluesky post has no verified like count".to_string())?;
    let reply_count = json_count(post.get("replyCount"))
        .ok_or_else(|| "the Bluesky post has no verified reply count".to_string())?;
    let repost_count = json_count(post.get("repostCount"))
        .ok_or_else(|| "the Bluesky post has no verified repost count".to_string())?;
    let labels = post
        .get("labels")
        .ok_or_else(|| "the Bluesky post labels are unavailable".to_string())?;
    let mut nsfw = labels_include_nsfw(labels)?;
    if let Some(labels) = author.get("labels") {
        nsfw |= labels_include_nsfw(labels)?;
    }
    if let Some(labels) = post.pointer("/record/labels") {
        nsfw |= labels_include_nsfw(&labels["values"])?;
    }
    if nsfw && filter == NsfwFilter::DontRender {
        return Err("the Bluesky post is labeled NSFW or harmful and the provider is configured not to render it".into());
    }
    let mut attachments = Vec::new();
    let mut videos = 0u64;
    if let Some(embed) = post.get("embed") {
        bluesky_media(embed, &mut attachments, &mut videos)?;
    } else if post.pointer("/record/embed").is_some() {
        return Err("the Bluesky post has media without verified attachment details".into());
    }
    attachments.truncate(attachment_limit.min(MAX_ATTACHMENTS));
    let blur_attachments = nsfw && filter == NsfwFilter::Blur;
    Ok(NormalizedSocialPost {
        provider: "Bluesky".into(),
        display_name: bounded(display_name, MAX_NAME_CHARS),
        username: format!("@{}", handle),
        avatar_url,
        text: post_text(text, blur_attachments),
        like_count: Some(like_count),
        reply_count: Some(reply_count),
        repost_count: Some(repost_count),
        view_count: None,
        attachments,
        video_count: videos,
        nsfw,
        blur_attachments,
    })
}

fn x_count(value: Option<&Value>, field: &str) -> Result<u64, String> {
    json_count(value)
        .or_else(|| {
            value
                .and_then(Value::as_object)
                .and_then(|object| json_count(object.get("count")))
        })
        .ok_or_else(|| format!("the X post has no verified {field}"))
}

fn remove_media_links(text: &str, value: &Value) -> String {
    let mut result = text.to_string();
    if let Some(media) = value.pointer("/entities/media").and_then(Value::as_array) {
        for row in media.iter().take(4) {
            if let Some(short) = row.get("url").and_then(Value::as_str) {
                result = result.replacen(short, "", 1);
            }
        }
    }
    result.trim_end().to_string()
}

/// Validates X's public embed syndication payload. Current responses often
/// omit reposts, views, or even the sensitivity flag. Those are hard errors:
/// the native bookmark stays visible rather than inventing numbers or privacy
/// state. The provider starts rendering automatically if the public embed
/// payload exposes complete fields again.
pub fn validate_x_post(
    value: &Value,
    expected: &XMatch,
    attachment_limit: usize,
    filter: NsfwFilter,
) -> Result<NormalizedSocialPost, String> {
    if value.get("__typename").and_then(Value::as_str) != Some("Tweet") {
        return Err("the X syndication response was not a public post".into());
    }
    if value.get("id_str").and_then(Value::as_str) != Some(expected.id.as_str()) {
        return Err("the X syndication response was for a different post".into());
    }
    let user = value
        .get("user")
        .ok_or_else(|| "the X post has no author".to_string())?;
    if user.get("protected").and_then(Value::as_bool) == Some(true) {
        return Err("X marked this account protected".into());
    }
    let screen_name = user
        .get("screen_name")
        .and_then(Value::as_str)
        .ok_or_else(|| "the X post has no author username".to_string())?;
    if !screen_name.eq_ignore_ascii_case(&expected.username) {
        return Err("the X syndication response was for a different author".into());
    }
    let name = user
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| "the X post has no author display name".to_string())?;
    let avatar = user
        .get("profile_image_url_https")
        .and_then(Value::as_str)
        .and_then(|url| valid_cdn_url(url, "pbs.twimg.com"))
        .ok_or_else(|| "the X author has no usable avatar".to_string())?;
    let sensitive = value
        .get("possibly_sensitive")
        .and_then(Value::as_bool)
        .ok_or_else(|| "the X post has no verified sensitive-content flag".to_string())?;
    if sensitive && filter == NsfwFilter::DontRender {
        return Err(
            "the X post is marked sensitive and the provider is configured not to render it".into(),
        );
    }
    let text = decode_entities(
        value
            .get("text")
            .and_then(Value::as_str)
            .ok_or_else(|| "the X post text is unavailable".to_string())?,
    );
    let text = remove_media_links(&bounded(&text, MAX_TEXT_CHARS), value);
    let favorites = x_count(value.get("favorite_count"), "like count")?;
    let replies = x_count(value.get("conversation_count"), "reply count")?;
    let reposts = x_count(value.get("retweet_count"), "repost count")?;
    let views = x_count(value.get("views"), "view count")?;
    let mut attachments = Vec::new();
    let mut videos = 0u64;
    if let Some(media) = value.get("mediaDetails") {
        let media = media
            .as_array()
            .ok_or_else(|| "the X media details are invalid".to_string())?;
        if media.len() > 4 {
            return Err("the X post has more media attachments than the embed supports".into());
        }
        for row in media {
            match row.get("type").and_then(Value::as_str) {
                Some("photo") => {
                    let url = row
                        .get("media_url_https")
                        .and_then(Value::as_str)
                        .and_then(|url| valid_cdn_url(url, "pbs.twimg.com"))
                        .ok_or_else(|| "an X image attachment has no usable CDN URL".to_string())?;
                    attachments.push(url);
                }
                Some("video" | "animated_gif") => videos += 1,
                Some(_) => return Err("an X attachment has an unsupported media type".into()),
                None => return Err("an X attachment has no media type".into()),
            }
        }
    } else if value.pointer("/entities/media").is_some()
        || value.get("video").is_some()
        || value.get("photos").is_some()
    {
        return Err("the X post has media without verified attachment details".into());
    }
    attachments.truncate(attachment_limit.min(MAX_ATTACHMENTS));
    let blur_attachments = sensitive && filter == NsfwFilter::Blur;
    Ok(NormalizedSocialPost {
        provider: "X".into(),
        display_name: bounded(name, MAX_NAME_CHARS),
        username: format!("@{}", screen_name),
        avatar_url: avatar,
        text: post_text(&text, blur_attachments),
        like_count: Some(favorites),
        reply_count: Some(replies),
        repost_count: Some(reposts),
        view_count: Some(views),
        attachments,
        video_count: videos,
        nsfw: sensitive,
        blur_attachments,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_supported_video_and_post_urls() {
        assert_eq!(
            match_youtube_url("https://youtu.be/3_7OcgHY49Y?t=5")
                .unwrap()
                .canonical,
            "https://www.youtube.com/watch?v=3_7OcgHY49Y"
        );
        assert!(match_youtube_url("https://www.youtube.com/watch?v=3_7OcgHY49Y").is_some());
        assert!(match_youtube_url("https://www.youtube.com/shorts/3_7OcgHY49Y").is_some());
        assert!(
            match_bluesky_url("https://bsky.app/profile/bsky.app/post/3jy32vyofqb2s").is_some()
        );
        assert!(
            match_x_url("https://twitter.com/AnytypeLabs/status/1932826480825815068/photo/1")
                .is_some()
        );
        assert!(
            match_x_url("https://evil.example/AnytypeLabs/status/1932826480825815068").is_none()
        );
    }

    #[test]
    fn x_token_matches_public_embed_shape() {
        assert_eq!(x_syndication_token("1932826480825815068"), "4oo5iwfex43");
        assert_eq!(x_syndication_token("20"), "6dq1a2xwd93");
    }

    #[test]
    fn parses_only_safe_markdown_styles() {
        assert_eq!(
            rich_plain_text(&post_text("**shit** shit", true)),
            "s**t s**t"
        );
        let segments =
            parse_safe_markdown("plain **bold** *italic* ~~gone~~\n```\n**literal**\n```");
        let plain = rich_plain_text(&segments);
        assert!(plain.contains("plain bold italic gone"));
        assert!(segments
            .iter()
            .any(|segment| segment.bold && segment.text == "bold"));
        assert!(segments
            .iter()
            .any(|segment| segment.italic && segment.text == "italic"));
        assert!(segments
            .iter()
            .any(|segment| segment.strike && segment.text == "gone"));
        assert!(segments
            .iter()
            .any(|segment| segment.code && segment.text.contains("**literal**")));
    }

    #[test]
    fn youtube_validates_the_watch_page_without_guessing_counts() {
        let video = match_youtube_url("https://youtu.be/3_7OcgHY49Y").unwrap();
        let response = json!({
            "playabilityStatus":{"status":"OK"},
            "videoDetails":{"videoId":video.id,"title":"JSON } with \"quotes\"","author":"Ada","viewCount":"12"},
            "microformat":{"playerMicroformatRenderer":{"publishDate":"2026-03-04"}}
        });
        let html = format!("<script>var ytInitialPlayerResponse = {response};</script>");
        let metadata = validate_youtube_html(&html, &video).unwrap();
        assert_eq!(metadata.views, Some(12));
        assert_eq!(metadata.dislikes, None);
        assert_eq!(metadata.published_display, "04/03/2026");
        assert!(validate_youtube_html(&html.replace(&video.id, "other"), &video).is_err());
        assert!(validate_youtube_html(&html.replace("OK", "LOGIN_REQUIRED"), &video).is_err());
    }

    #[test]
    fn bluesky_checks_labels_and_limits_images_separately_from_video_counts() {
        let target =
            match_bluesky_url("https://bsky.app/profile/bsky.app/post/3jy32vyofqb2s").unwrap();
        let mut response = json!({"thread":{"post":{
            "uri":"at://did:plc:abc/app.bsky.feed.post/3jy32vyofqb2s",
            "author":{"handle":"bsky.app","did":"did:plc:abc","avatar":"https://cdn.bsky.app/avatar"},
            "record":{"text":"Hello **world**","labels":{"values":[{"val":"sexual"}]}},
            "likeCount":0,"replyCount":2,"repostCount":3,"labels":[],
            "embed":{"$type":"app.bsky.embed.images#view","images":[
                {"thumb":"https://cdn.bsky.app/1"},{"thumb":"https://cdn.bsky.app/2"}
            ]}
        }}});
        assert!(validate_bluesky_thread(&response, &target, 1, NsfwFilter::DontRender).is_err());
        let blurred = validate_bluesky_thread(&response, &target, 1, NsfwFilter::Blur).unwrap();
        assert!(blurred.blur_attachments);
        assert_eq!(blurred.attachments, ["https://cdn.bsky.app/1"]);
        let post = &mut response["thread"]["post"];
        post["record"]["labels"]["values"] = json!([]);
        post["embed"] = json!({"$type":"app.bsky.embed.video#view"});
        let video = validate_bluesky_thread(&response, &target, 0, NsfwFilter::DontRender).unwrap();
        assert!(video.attachments.is_empty());
        assert_eq!(video.video_count, 1);
        response["thread"]["post"]["labels"] = Value::Null;
        assert!(validate_bluesky_thread(&response, &target, 1, NsfwFilter::NoFilter).is_err());
    }

    #[test]
    fn validates_complete_x_fixture_but_not_missing_counts() {
        let base = json!({
            "__typename":"Tweet","id_str":"1932826480825815068","text":"hello",
            "favorite_count":1,"conversation_count":2,"retweet_count":3,"views":{"count":"4"},
            "possibly_sensitive":false,"created_at":"2025-06-11T15:45:17.000Z",
            "user":{"name":"Anytype","screen_name":"AnytypeLabs","profile_image_url_https":"https://pbs.twimg.com/profile_images/1/a.png"}
        });
        let matched = match_x_url("https://x.com/AnytypeLabs/status/1932826480825815068").unwrap();
        let post = validate_x_post(&base, &matched, 1, NsfwFilter::DontRender).unwrap();
        assert_eq!(post.view_count, Some(4));
        let mut missing = base.clone();
        missing.as_object_mut().unwrap().remove("views");
        assert!(validate_x_post(&missing, &matched, 1, NsfwFilter::DontRender).is_err());
        let mut sensitive = base.clone();
        sensitive["possibly_sensitive"] = Value::Null;
        assert!(validate_x_post(&sensitive, &matched, 0, NsfwFilter::NoFilter).is_err());
        sensitive["possibly_sensitive"] = json!(true);
        sensitive["mediaDetails"] = json!([
            {"type":"video"}, {"type":"photo","media_url_https":"https://pbs.twimg.com/photo.jpg"}
        ]);
        assert!(validate_x_post(&sensitive, &matched, 1, NsfwFilter::DontRender).is_err());
        let post = validate_x_post(&sensitive, &matched, 0, NsfwFilter::Blur).unwrap();
        assert_eq!(post.video_count, 1);
        assert!(post.attachments.is_empty());
    }
}
