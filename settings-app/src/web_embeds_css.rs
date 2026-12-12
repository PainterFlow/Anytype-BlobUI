//! CSS generation for Web Embeds. Everything is scoped to exact bookmark URLs
//! with fail-closed attribute selectors: when Anytype's markup or the saved URL
//! does not match exactly, the native bookmark simply stays visible.

use crate::web_embeds_custom::NormalizedCustomEmbed;
use crate::web_embeds_github::{CheckState, NormalizedCommit, NormalizedIssue, NormalizedPullRequest, NormalizedRepository};
use crate::web_embeds_social::{NormalizedSocialPost, NormalizedYouTubeVideo, RichSegment};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::BTreeMap;
use std::fmt::Write as _;

pub const MAX_EMBEDS: usize = 200;
pub const MAX_URL_VARIANTS: usize = 16;
const MAX_CSS_BYTES: usize = 10 * 1024 * 1024;
const MAX_POPUP_HEIGHT: u32 = 560;
const POPUP_WIDTH: u32 = 320;
const MAX_LABEL_ROWS: usize = 12;
const MAX_ASSIGNEE_ROWS: usize = 8;
const MAX_FIELD_ROWS: usize = 24;

/// CSS string escaping: only the characters CSS strings cannot carry verbatim
/// are escaped. `<` and `>` are hex-escaped as well so generated content can
/// never terminate a host `<style>` element if the stylesheet is inlined into
/// HTML rather than loaded as a file.
fn quote(value: &str) -> String {
    let mut result = String::from("\"");
    for ch in value.chars() {
        match ch {
            '"' => result.push_str("\\\""),
            '\\' => result.push_str("\\\\"),
            '<' | '>' => { let _ = write!(result, "\\{:x} ", ch as u32); }
            ch if ch.is_control() => { let _ = write!(result, "\\{:x} ", ch as u32); }
            ch => result.push(ch),
        }
    }
    result.push('"');
    result
}

fn xml_escape(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&apos;"),
            ch if ch.is_control() => {}
            ch => escaped.push(ch),
        }
    }
    escaped
}

/// Approximate width of a lowercase-heavy Latin string in a humanist sans font
/// (Inter-like metrics). Used only for visual layout inside generated SVGs; the
/// estimate errs on the wide side so pills keep slack around their text.
fn text_width(value: &str, size: f64) -> f64 {
    let units: f64 = value.chars().map(|ch| {
        match ch {
            ' ' => 0.30,
            'i' | 'j' | 'l' | 'I' | 't' | 'f' | 'r' | '\'' | '.' | ',' | ':' | ';' | '!' | '|' => 0.36,
            'm' | 'w' | 'M' | 'W' | '@' | '%' => 0.88,
            '0'..='9' => 0.58,
            'A'..='Z' => 0.68,
            'a'..='z' => 0.53,
            '-' | '_' | '+' | '=' | '(' | ')' | '[' | ']' | '{' | '}' | '/' | '\\' => 0.44,
            '·' | '•' | '—' | '–' => 0.65,
            '…' => 0.85,
            '#' => 0.62,
            ch if (ch as u32) > 0x2E7F => 1.0,
            _ => 0.55,
        }
    }).sum();
    units * size * 1.08
}

fn truncate_to_width(value: &str, size: f64, max_width: f64) -> String {
    if text_width(value, size) <= max_width { return value.to_string(); }
    let mut result = String::new();
    for ch in value.chars() {
        if text_width(&result, size) + text_width(&ch.to_string(), size) + text_width("…", size) > max_width { break; }
        result.push(ch);
    }
    format!("{}…", result.trim_end())
}

/// Converts a six-digit hex color into an sRGB luminance-based contrasting
/// foreground, like GitHub's label rendering.
fn contrast_text(hex: &str, dark: bool) -> &'static str {
    let channel = |index: usize| u8::from_str_radix(hex.get(index..index + 2).unwrap_or("00"), 16).unwrap_or(0) as f64 / 255.0;
    let linear = |value: f64| if value <= 0.04045 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) };
    let luminance = 0.2126 * linear(channel(0)) + 0.7152 * linear(channel(2)) + 0.0722 * linear(channel(4));
    if dark {
        if luminance > 0.32 { "#1f2328" } else { "#f0f3f6" }
    } else if luminance > 0.32 {
        "#1f2328"
    } else {
        "#ffffff"
    }
}

#[derive(Clone)]
pub struct EmbedEntry {
    /// Original bookmark URL spellings exactly as Anytype stores them.
    pub urls: Vec<String>,
    pub issue: NormalizedIssue,
    /// Avatar URL to validated PNG, JPEG or WebP data URI.
    pub avatars: BTreeMap<String, String>,
    pub hover: bool,
}

fn svg_font_family(value: &str) -> String {
    let clean: String = value.chars().filter(|ch| !ch.is_control()).take(240).collect();
    let clean = clean.trim();
    if clean.is_empty() {
        "Inter,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif".into()
    } else {
        format!("{},-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif", quote(clean))
    }
}

pub struct CommitEmbedEntry {
    pub urls: Vec<String>,
    pub commit: NormalizedCommit,
}

pub struct PullEmbedEntry {
    pub urls: Vec<String>,
    pub pull: NormalizedPullRequest,
    pub avatars: BTreeMap<String, String>,
    pub hover: bool,
}

pub struct RepositoryEmbedEntry {
    pub urls: Vec<String>,
    pub repository: NormalizedRepository,
    pub owner_avatar: Option<String>,
}

pub struct YouTubeEmbedEntry {
    pub urls: Vec<String>,
    pub video: NormalizedYouTubeVideo,
    pub thumbnail: Option<String>,
    pub simplified: bool,
}

pub struct SocialEmbedEntry {
    pub urls: Vec<String>,
    pub post: NormalizedSocialPost,
    pub avatar: Option<String>,
    /// attachment URL -> data URI. Only validated raster images reach this map.
    pub attachments: BTreeMap<String, String>,
}

pub struct CustomEmbedEntry {
    pub urls: Vec<String>,
    pub embed: NormalizedCustomEmbed,
    pub author_avatar: Option<String>,
    pub attachments: BTreeMap<String, String>,
}

#[derive(Default)]
pub struct EmbedBatch {
    pub reduced_motion: bool,
    pub font_family: String,
    pub issues: Vec<EmbedEntry>,
    pub commits: Vec<CommitEmbedEntry>,
    pub pulls: Vec<PullEmbedEntry>,
    pub repositories: Vec<RepositoryEmbedEntry>,
    pub videos: Vec<YouTubeEmbedEntry>,
    pub posts: Vec<SocialEmbedEntry>,
    pub customs: Vec<CustomEmbedEntry>,
}

struct Palette {
    panel: &'static str,
    border: &'static str,
    caption: &'static str,
    text: &'static str,
    secondary: &'static str,
    progress_track: &'static str,
    progress_fill: &'static str,
    open: &'static str,
    closed: &'static str,
    muted: &'static str,
}

const DARK: Palette = Palette {
    panel: "#262624",
    border: "#464643",
    caption: "#9c9c96",
    text: "#ededeb",
    secondary: "#b6b6b0",
    progress_track: "#464643",
    progress_fill: "#3fb950",
    open: "#3fb950",
    closed: "#a371f7",
    muted: "#9198a1",
};

const LIGHT: Palette = Palette {
    panel: "#ffffff",
    border: "#d8d8d4",
    caption: "#65655f",
    text: "#252523",
    secondary: "#55554f",
    progress_track: "#e2e2de",
    progress_fill: "#2da44e",
    open: "#1a7f37",
    closed: "#8250df",
    muted: "#59636e",
};

const INFO_ICON: &str = "M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z";
const ISSUE_OPENED: &str = "M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z";
const ISSUE_CLOSED: &str = "M11.28 6.78a.75.75 0 0 0-1.06-1.06L7.25 8.69 5.78 7.22a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0l3.5-3.5ZM16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0Zm-1.5 0a6.5 6.5 0 1 0-13 0 6.5 6.5 0 0 0 13 0Z";
const ISSUE_NOT_PLANNED: &str = "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0ZM2.6 12.34l9.74-9.74 1.06 1.06-9.74 9.74Z";
const MILESTONE_ICON: &str = "M7.75 0a.75.75 0 0 1 .75.75V3h3.634c.414 0 .814.147 1.13.414l2.07 1.75a1.75 1.75 0 0 1 0 2.672l-2.07 1.75a1.75 1.75 0 0 1-1.13.414H8.5v5.25a.75.75 0 0 1-1.5 0V10H2.75A1.75 1.75 0 0 1 1 8.25v-3.5C1 3.784 1.784 3 2.75 3H7V.75A.75.75 0 0 1 7.75 0Z";

fn mask_icon(path: &str) -> String {
    let paint = match path {
        PR_ICON | PR_MERGED_ICON | PR_CLOSED_ICON => "fill='none' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'",
        _ => "fill='black'",
    };
    let svg = format!(
        "<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'><path {paint} d='{path}'/></svg>"
    );
    format!("url(\"data:image/svg+xml;base64,{}\")", STANDARD.encode(svg))
}

fn svg_data_uri(svg: &str) -> String {
    format!("url(\"data:image/svg+xml;base64,{}\")", STANDARD.encode(svg))
}

fn status_visual(issue: &NormalizedIssue) -> (&'static str, fn(&Palette) -> &'static str) {
    if issue.state == "closed" {
        match issue.state_reason.as_str() {
            "not_planned" => (ISSUE_NOT_PLANNED, |palette| palette.muted),
            // Legacy closed issues have a null reason and read as completed.
            _ => (ISSUE_CLOSED, |palette| palette.closed),
        }
    } else {
        (ISSUE_OPENED, |palette| palette.open)
    }
}

fn state_label(issue: &NormalizedIssue) -> &'static str {
    match issue.state.as_str() {
        "merged" => return "Merged",
        "draft" => return "Draft",
        "closed" if issue.state_reason == "pull_request" => return "Closed",
        _ => {}
    }
    if issue.state == "closed" {
        match issue.state_reason.as_str() {
            "not_planned" => "Closed as not planned",
            "duplicate" => "Closed as duplicate",
            _ => "Closed as completed",
        }
    } else if issue.state_reason == "reopened" {
        "Reopened"
    } else {
        "Open"
    }
}

struct SvgBuilder {
    content: String,
    y: f64,
    palette: &'static Palette,
    clips: u32,
}

impl SvgBuilder {
    fn caption(&mut self, x: f64, label: &str) {
        let y = self.y + 12.0;
        let _ = write!(self.content, "<text x='{x}' y='{y}' font-size='11' font-weight='600' letter-spacing='0.4' fill='{}'>{}</text>", self.palette.caption, xml_escape(&label.to_uppercase()));
    }

    fn row_text(&mut self, x: f64, baseline: f64, size: u32, weight: &str, fill: &str, value: &str) {
        let _ = write!(self.content, "<text x='{x}' y='{baseline}' font-size='{size}' font-weight='{weight}' fill='{fill}'>{}</text>", xml_escape(value));
    }

    fn pill(&mut self, x: f64, y: f64, width: f64, height: f64, color: &str, label: &str, dark: bool) {
        let radius = height / 2.0;
        let foreground = contrast_text(color, dark);
        let color = if color.len() == 6 && color.bytes().all(|v| v.is_ascii_hexdigit()) { color } else { "888888" };
        let _ = write!(self.content,
            "<rect x='{x}' y='{y}' width='{width}' height='{height}' rx='{radius}' fill='#{color}'/><text x='{}' y='{}' font-size='11' font-weight='500' fill='{foreground}'>{}</text>",
            x + 9.0, y + height / 2.0 + 4.0, xml_escape(label));
    }

    fn next_clip(&mut self) -> String {
        self.clips += 1;
        format!("a{}", self.clips)
    }
}

struct PopupLayout {
    svg_height: u32,
    body: String,
}

fn popup_layout(issue: &NormalizedIssue, avatars: &BTreeMap<String, String>, palette: &'static Palette, dark: bool) -> PopupLayout {
    let mut svg = SvgBuilder { content: String::new(), y: 0.0, palette, clips: 0 };
    let width = POPUP_WIDTH as f64;
    let pad = 12.0;
    let inner_width = width - pad * 2.0;

    // Labels first, in the field order given by the brief.
    svg.y = 10.0;
    svg.caption(pad, "Labels");
    svg.y += 20.0;
    if issue.labels.is_empty() {
        svg.row_text(pad, svg.y + 10.0, 12, "400", palette.secondary, "No labels");
        svg.y += 18.0;
    } else {
        for label in issue.labels.iter().take(MAX_LABEL_ROWS) {
            let label_text = truncate_to_width(&label.name, 11.0, inner_width - 30.0);
            let pill_width = (text_width(&label_text, 11.0) + 20.0).min(inner_width).max(28.0);
            svg.pill(pad, svg.y, pill_width, 18.0, &label.color, &label_text, dark);
            svg.y += 23.0;
        }
        if issue.labels.len() > MAX_LABEL_ROWS {
            let more = format!("…and {} more labels", issue.labels.len() - MAX_LABEL_ROWS);
            svg.row_text(pad, svg.y + 9.0, 11, "400", palette.secondary, &more);
            svg.y += 17.0;
        }
    }
    svg.y += 6.0;

    // Scalar issue fields.
    svg.caption(pad, "Fields");
    svg.y += 20.0;
    let mut fields: Vec<(String, String)> = vec![("Status".into(), state_label(issue).into())];
    if !issue.workflow_status.trim().is_empty() { fields.push(("Workflow".into(), issue.workflow_status.clone())); }
    if !issue.issue_type.trim().is_empty() { fields.push(("Type".into(), issue.issue_type.clone())); }
    for field in issue.custom_fields.iter() {
        fields.push((field.name.clone(), field.value.clone()));
    }
    fields.push(("Comments".into(), issue.comments.to_string()));
    fields.push(("Updated".into(), issue.updated_display.clone()));
    if let Some(closed) = &issue.closed_display { fields.push(("Closed".into(), closed.clone())); }
    if issue.locked {
        fields.push(("Locked".into(), if issue.lock_reason.trim().is_empty() { "Yes".into() } else { issue.lock_reason.clone() }));
    }
    let column = pad + 96.0;
    let value_width = width - column - pad;
    for (name, value) in fields.iter().take(MAX_FIELD_ROWS) {
        let name = truncate_to_width(name, 12.0, 88.0);
        let value = truncate_to_width(value, 12.0, value_width);
        svg.row_text(pad, svg.y + 10.0, 12, "400", palette.secondary, &name);
        svg.row_text(column, svg.y + 10.0, 12, "500", palette.text, &value);
        svg.y += 17.0;
    }
    svg.y += 6.0;

    // Milestone; GitHub issues have at most one.
    svg.caption(pad, "Milestone");
    svg.y += 20.0;
    match &issue.milestone {
        None => {
            svg.row_text(pad, svg.y + 10.0, 12, "400", palette.secondary, "No milestone");
            svg.y += 18.0;
        }
        Some(milestone) => {
            let icon = format!("<svg x='{pad}' y='{}' width='14' height='14' viewBox='0 0 16 16'><path fill='{}' d='{MILESTONE_ICON}'/></svg>", svg.y - 1.0, palette.secondary);
            svg.content.push_str(&icon);
            let title = truncate_to_width(&milestone.title, 12.0, inner_width - 22.0);
            svg.row_text(pad + 20.0, svg.y + 10.0, 12, "600", palette.text, &title);
            svg.y += 18.0;
            let bar_y = svg.y + 2.0;
            let fill_width = (inner_width * milestone.percent as f64 / 100.0).max(if milestone.percent > 0 { 4.0 } else { 0.0 });
            let _ = write!(svg.content, "<rect x='{pad}' y='{bar_y}' width='{inner_width}' height='6' rx='3' fill='{}'/>", palette.progress_track);
            if milestone.percent > 0 {
                let _ = write!(svg.content, "<rect x='{pad}' y='{bar_y}' width='{fill_width}' height='6' rx='3' fill='{}'/>", palette.progress_fill);
            }
            svg.y += 12.0;
            let mut meta = format!("{}% complete", milestone.percent);
            if let Some(due) = &milestone.due_display { meta.push_str(&format!(" · due {due}")); }
            if milestone.state == "closed" { meta.push_str(" · closed"); }
            svg.row_text(pad, svg.y + 9.0, 11, "400", palette.secondary, &meta);
            svg.y += 17.0;
        }
    }
    svg.y += 6.0;

    // Assignees last, each with the profile picture at the left of the name.
    svg.caption(pad, "Assignees");
    svg.y += 20.0;
    if issue.assignees.is_empty() {
        svg.row_text(pad, svg.y + 10.0, 12, "400", palette.secondary, "No assignees");
        svg.y += 18.0;
    } else {
        for assignee in issue.assignees.iter().take(MAX_ASSIGNEE_ROWS) {
            let center_y = svg.y + 9.0;
            if let Some(data_uri) = avatars.get(&assignee.avatar_url).filter(|data| valid_embed_image_data(data)) {
                let clip = svg.next_clip();
                let _ = write!(svg.content,
                    "<clipPath id='{clip}'><circle cx='{}' cy='{center_y}' r='8'/></clipPath><image x='{}' y='{}' width='16' height='16' href='{}' clip-path='url(#{clip})'/>",
                    pad + 8.0, pad, center_y - 8.0, xml_escape(data_uri));
            } else {
                // Without validated avatar bytes a colored initial keeps the row shape.
                let initial: String = assignee.login.chars().next().map(|ch| ch.to_uppercase().collect()).unwrap_or_default();
                let _ = write!(svg.content, "<circle cx='{}' cy='{center_y}' r='8' fill='{}'/>", pad + 8.0, palette.muted);
                svg.row_text(pad + 8.0 - text_width(&initial, 9.0) / 2.0 / 1.08, center_y + 3.5, 9, "600", "#ffffff", &initial);
            }
            let name = truncate_to_width(&assignee.login, 12.0, inner_width - 26.0);
            svg.row_text(pad + 22.0, center_y + 4.0, 12, "500", palette.text, &name);
            svg.y += 21.0;
        }
        if issue.assignees.len() > MAX_ASSIGNEE_ROWS {
            let more = format!("…and {} more assignees", issue.assignees.len() - MAX_ASSIGNEE_ROWS);
            svg.row_text(pad, svg.y + 9.0, 11, "400", palette.secondary, &more);
            svg.y += 16.0;
        }
    }
    svg.y += 10.0;

    let height = svg.y.ceil() as u32;
    PopupLayout { svg_height: height.min(MAX_POPUP_HEIGHT), body: svg.content }
}

fn popup_svg(issue: &NormalizedIssue, avatars: &BTreeMap<String, String>, palette: &'static Palette, dark: bool, font_family: &str) -> (String, u32) {
    let layout = popup_layout(issue, avatars, palette, dark);
    let width = POPUP_WIDTH;
    let height = layout.svg_height;
    let font = xml_escape(&svg_font_family(font_family));
    let svg = format!(
        "<svg xmlns='http://www.w3.org/2000/svg' width='{width}' height='{height}' viewBox='0 0 {width} {height}'><rect width='{width}' height='{height}' rx='12' fill='{}' stroke='{}' stroke-width='1'/><g font-family='{font}'>{}</g></svg>",
        palette.panel, palette.border, layout.body
    );
    (svg, height)
}

fn bookmark_selector(prefix: &str, urls: &[String], suffix: &str) -> String {
    // Every URL variant must receive the full suffix: in a comma-joined
    // selector list a trailing descendant applies to the last selector only.
    urls.iter().map(|url| {
        format!(
            "{prefix}.block.blockBookmark.withContent .focusable > a.inner[href={}][data-href={}]:has(> .side.left > .link):has(> .side.left > .name):has(> .side.right){suffix}",
            quote(url), quote(url)
        )
    }).collect::<Vec<_>>().join(",\n")
}

const COMMIT_ICON: &str = "M8 4.75A3.25 3.25 0 1 1 4.75 8 3.25 3.25 0 0 1 8 4.75Zm0 1.5A1.75 1.75 0 1 0 9.75 8 1.75 1.75 0 0 0 8 6.25ZM2.5 7.25a.75.75 0 0 0 0 1.5h1.2a3.99 3.99 0 0 1 0-1.5Zm8.6 0a3.99 3.99 0 0 1 0 1.5h2.4a.75.75 0 0 0 0-1.5Z";
const PR_ICON: &str = "M2 3a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M3.5 4.5v7M2 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M11 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M12.5 11.5V6Q12.5 3 9.5 3H8M10 1 8 3l2 2";
const PR_CLOSED_ICON: &str = "M2 3a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M3.5 4.5v7M2 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M11 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M12.5 11.5V8M10 1.5l4.5 4.5M14.5 1.5 10 6";
const PR_MERGED_ICON: &str = "M2 3a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M3.5 4.5v7M2 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M3.5 4.5Q4 10 10.5 10M10.5 10a1.75 1.75 0 1 0 3.5 0a1.75 1.75 0 1 0-3.5 0";
const CHECK_ICON: &str = "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0Zm3.78 5.28a.75.75 0 0 0-1.06-1.06L7 7.94 5.78 6.72a.75.75 0 0 0-1.06 1.06l1.75 1.75a.75.75 0 0 0 1.06 0Z";
const PENDING_ICON: &str = "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0Zm0 2.5a.75.75 0 0 1 .75.75V8h2.75a.75.75 0 0 1 0 1.5H8a.75.75 0 0 1-.75-.75V3.25A.75.75 0 0 1 8 2.5Z";
const CROSS_ICON: &str = "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0Zm3.53 4.47a.75.75 0 0 0-1.06 0L8 6.94 5.53 4.47a.75.75 0 0 0-1.06 1.06L6.94 8l-2.47 2.47a.75.75 0 1 0 1.06 1.06L8 9.06l2.47 2.47a.75.75 0 0 0 1.06-1.06L9.06 8l2.47-2.47a.75.75 0 0 0 0-1.06Z";
const STAR_ICON: &str = "M8 .75l2.14 4.34 4.79.7-3.46 3.37.82 4.76L8 11.7l-4.29 2.25.82-4.76L1.07 5.79l4.79-.7Z";
const EYE_ICON: &str = "M8 2.5c3.22 0 6.2 1.9 7.75 5.1a.75.75 0 0 1 0 .8C14.2 11.6 11.22 13.5 8 13.5S1.8 11.6.25 8.4a.75.75 0 0 1 0-.8C1.8 4.4 4.78 2.5 8 2.5Zm0 1.5C5.35 4 3.05 5.42 1.78 8 3.05 10.58 5.35 12 8 12s4.95-1.42 6.22-4C12.95 5.42 10.65 4 8 4Zm0 1.5A2.5 2.5 0 1 1 5.5 8 2.5 2.5 0 0 1 8 5.5Z";
const PERSON_ICON: &str = "M8 1.5a3.25 3.25 0 1 1 0 6.5 3.25 3.25 0 0 1 0-6.5Zm0 7.5c2.9 0 5.5 1.45 5.5 3.5v1.25a.75.75 0 0 1-.75.75H3.25a.75.75 0 0 1-.75-.75V12.5C2.5 10.45 5.1 9 8 9Z";
const HEART_ICON: &str = "M8 14.7a.75.75 0 0 1-.53-.22L2.1 9.1a4.25 4.25 0 0 1 6-6h-.1a4.25 4.25 0 0 1 6 6l-5.37 5.38a.75.75 0 0 1-.53.22Z";
const COMMENT_ICON: &str = "M2 2.75A1.75 1.75 0 0 1 3.75 1h8.5A1.75 1.75 0 0 1 14 2.75v6.5A1.75 1.75 0 0 1 12.25 11H8l-3.72 3.1a.75.75 0 0 1-1.28-.56V11h-.25A1.75 1.75 0 0 1 1 9.25Z";
const REPOST_ICON: &str = "M0 6 3.5 2.5 7 6H4.4v4a1 1 0 0 0 1 1H9v1.8H5.4A2.8 2.8 0 0 1 2.6 10V6ZM16 10l-3.5 3.5L9 10h2.6V6a1 1 0 0 0-1-1H7V3.2h3.6A2.8 2.8 0 0 1 13.4 6v4Z";
const VIDEO_ICON: &str = "M2.75 2h7.5A2.75 2.75 0 0 1 13 4.75v1.18l2.15-1.43a.5.5 0 0 1 .77.42v6.16a.5.5 0 0 1-.77.42L13 10.07v1.18A2.75 2.75 0 0 1 10.25 14h-7.5A2.75 2.75 0 0 1 0 11.25v-6.5A2.75 2.75 0 0 1 2.75 2Z";
const YOUTUBE_LOGO: &str = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 28 20'><path fill='#ff0033' d='M27.4 3.1A3.5 3.5 0 0 0 25 .6C22.8 0 14 0 14 0S5.2 0 3 .6A3.5 3.5 0 0 0 .6 3.1C0 5.3 0 10 0 10s0 4.7.6 6.9A3.5 3.5 0 0 0 3 19.4c2.2.6 11 .6 11 .6s8.8 0 11-.6a3.5 3.5 0 0 0 2.4-2.5C28 14.7 28 10 28 10s0-4.7-.6-6.9Z'/><path fill='white' d='M11.2 5.7v8.6l7.4-4.3Z'/></svg>";
const GLOBE_ICON: &str = "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0Zm5.94 6H11.8a12.7 12.7 0 0 1 0 4h2.14a6.51 6.51 0 0 0 0-4ZM8 1.58A6.3 6.3 0 0 0 5.76 6h4.48A6.3 6.3 0 0 0 8 1.58Zm-2.24 8.42A6.3 6.3 0 0 0 8 14.42a6.3 6.3 0 0 0 2.24-4.42Zm-3.7 0h-2A6.5 6.5 0 0 0 4.7 13.1 13.87 13.87 0 0 1 4.2 10Zm2.14 0h7.6a11.2 11.2 0 0 0 0-4H4.2a11.2 11.2 0 0 0 0 4Zm-2.14-4h-2a6.51 6.51 0 0 0 0 4h2.14a12.7 12.7 0 0 1 0-4Zm2.64-3.1A6.5 6.5 0 0 0 2.06 6h2.14a13.87 13.87 0 0 1 1.5-3.1Z";

#[derive(Clone, Copy)]
enum StripTone { Secondary, Green, Red, Yellow, Muted }

struct StripItem {
    icon: Option<&'static str>,
    text: String,
    tone: StripTone,
}

fn strip_tone_color(tone: StripTone, palette: &Palette) -> &'static str {
    match tone {
        StripTone::Secondary => palette.secondary,
        StripTone::Green => palette.open,
        StripTone::Red if palette.panel == "#262624" => "#f85149",
        StripTone::Red => "#cf222e",
        StripTone::Yellow if palette.panel == "#262624" => "#d29922",
        StripTone::Yellow => "#9a6700",
        StripTone::Muted => palette.muted,
    }
}

fn strip_svg(items: &[StripItem], palette: &Palette, font_family: &str) -> String {
    const WIDTH: u32 = 680;
    const HEIGHT: u32 = 22;
    let mut x = 2.0f64;
    let mut body = String::new();
    for item in items {
        if item.text.trim().is_empty() { continue; }
        let item_width = text_width(&item.text, 12.0) + if item.icon.is_some() { 22.0 } else { 4.0 };
        if x + item_width > WIDTH as f64 - 4.0 { break; }
        let color = strip_tone_color(item.tone, palette);
        if let Some(icon) = item.icon {
            let _ = write!(body, "<g transform='translate({x:.1},3)'><path fill='{color}' fill-rule='evenodd' transform='scale(0.875)' d='{icon}'/></g>");
            x += 19.0;
        }
        let _ = write!(body, "<text x='{x:.1}' y='15' font-size='12' fill='{color}'>{}</text>", xml_escape(&item.text));
        x += text_width(&item.text, 12.0) + if item.icon.is_none() { 5.0 } else { 17.0 };
    }
    let font = xml_escape(&svg_font_family(font_family));
    let width = x.ceil() as u32;
    format!("<svg xmlns='http://www.w3.org/2000/svg' width='{width}' height='{HEIGHT}' viewBox='0 0 {width} {HEIGHT}'><g font-family='{font}'>{body}</g></svg>")
}

fn strip_pair(items: &[StripItem], font_family: &str) -> (String, String) {
    (svg_data_uri(&strip_svg(items, &LIGHT, font_family)), svg_data_uri(&strip_svg(items, &DARK, font_family)))
}

fn valid_embed_image_data(value: &str) -> bool {
    (value.starts_with("data:image/png;base64,") || value.starts_with("data:image/jpeg;base64,") || value.starts_with("data:image/webp;base64,"))
        && value.len() <= 2 * 1024 * 1024
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=' | b':' | b';' | b','))
}

fn collage_svg(images: &[String], blur: bool) -> String {
    const WIDTH: u32 = 700;
    const HEIGHT: u32 = 300;
    let boxes: &[(u32, u32, u32, u32)] = match images.len() {
        1 => &[(0, 0, WIDTH, HEIGHT)],
        2 => &[(0, 0, 348, HEIGHT), (352, 0, 348, HEIGHT)],
        _ => &[(0, 0, 348, HEIGHT), (352, 0, 348, 148), (352, 152, 348, 148)],
    };
    let filter = if blur { " filter='url(#blur)'" } else { "" };
    let mut defs = String::new();
    if blur { defs.push_str("<filter id='blur'><feGaussianBlur stdDeviation='18'/></filter>"); }
    let mut body = String::new();
    for (index, ((x, y, width, height), image)) in boxes.iter().zip(images.iter()).enumerate() {
        let _ = write!(defs, "<clipPath id='clip{index}'><rect x='{x}' y='{y}' width='{width}' height='{height}' rx='12'/></clipPath>");
        let _ = write!(body, "<image href='{}' x='{x}' y='{y}' width='{width}' height='{height}' preserveAspectRatio='xMidYMid slice' clip-path='url(#clip{index})'{filter}/>", xml_escape(image));
    }
    format!("<svg xmlns='http://www.w3.org/2000/svg' width='{WIDTH}' height='{HEIGHT}' viewBox='0 0 {WIDTH} {HEIGHT}'><defs>{defs}</defs><rect width='{WIDTH}' height='{HEIGHT}' rx='12' fill='#242422'/>{body}</svg>")
}

fn valid_url_list(urls: &[String]) -> Result<(), String> {
    if urls.is_empty() || urls.len() > MAX_URL_VARIANTS { return Err("invalid bookmark URL variant list".into()); }
    if urls.iter().any(|url| !url.starts_with("https://") || url.len() > 2048) { return Err("invalid bookmark URL".into()); }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RightVisual { None, Info, Media }

/// Anytype omits .descr entirely for bookmarks with no native description.
/// Use the stable left side, link and name for all generated rows. Leave the
/// anchor and both focus targets intact in horizontal and vertical layouts.
struct Card<'a> {
    urls: &'a [String],
    css: String,
}

impl<'a> Card<'a> {
    fn new(urls: &'a [String], provider: &str, right: RightVisual) -> Result<Self, String> {
        valid_url_list(urls)?;
        let mut card = Self { urls, css: String::new() };
        card.rule("", "position: relative;");
        card.rule(" > .side.left", "display: flex; flex-direction: column; align-items: stretch; justify-content: flex-start; gap: 0; font-size: 0; line-height: 0; width: 100%; min-width: 0; padding: 12px 16px; box-sizing: border-box;");
        card.rule(" .link", "display: contents; font-size: 0 !important; line-height: 0 !important;");
        card.rule(" .link > *", "display: none;");
        card.rule(" .name > *", "display: none;");
        card.rule(" .descr", "display: none;");
        card.rule(" .side.right .img", "display: none;");
        card.rule(" .link::before", &format!("content: {}; order: 1; display: block; font-size: 12px; line-height: 18px; font-weight: 600; color: var(--color-text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;", quote(provider)));
        match right {
            RightVisual::None => card.rule(" > .side.right", "display: none;"),
            RightVisual::Info => {
                // Keep overflow visible during fade-out too.
                card.rule("", "overflow: visible;");
                card.rule(" > .side.left", "padding-right: 44px;");
                card.rule(" > .side.right", "position: absolute; top: 8px; right: 8px; width: 28px; height: 28px; min-height: 0; aspect-ratio: auto; padding: 0; border-radius: 6px; display: flex; align-items: center; justify-content: center; overflow: visible; z-index: 3;");
                card.rule(" .side.right::before", &format!("content: ''; width: 16px; height: 16px; background-color: var(--color-text-tertiary); mask: {} center / contain no-repeat;", mask_icon(INFO_ICON)));
                card.rule(" .side.right:hover", "background: var(--color-shape-highlight-medium);");
                card.rule(" .side.right:hover::before", "background-color: var(--color-text-primary);");
            }
            RightVisual::Media => {
                card.rule("", "flex-direction: column;");
                card.rule(" > .side.right", "display: flex; flex-direction: column; align-items: stretch; width: 100%; min-height: 0; aspect-ratio: auto; padding: 0 16px 14px; box-sizing: border-box;");
            }
        }
        Ok(card)
    }

    fn rule(&mut self, suffix: &str, declarations: &str) {
        let _ = writeln!(self.css, "{} {{ {declarations} }}", bookmark_selector("", self.urls, suffix));
    }

    fn dark(&mut self, suffix: &str, declarations: &str) {
        let _ = writeln!(self.css, "{} {{ {declarations} }}", bookmark_selector("html.themeDark ", self.urls, suffix));
    }

    fn author(&mut self, text: &str, avatar: Option<&str>) {
        if text.trim().is_empty() { return; }
        self.rule(" .side.left::before", &format!("content: {}; order: 2; display: block; font-size: 12px; line-height: 20px; font-weight: 500; color: var(--color-text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;", quote(text)));
        if let Some(data) = avatar {
            let svg = format!("<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20'><clipPath id='c'><circle cx='10' cy='10' r='10'/></clipPath><image href='{}' width='20' height='20' preserveAspectRatio='xMidYMid slice' clip-path='url(#c)'/></svg>", xml_escape(data));
            self.rule(" .side.left::before", &format!("padding-left: 26px; background: {} left center / 20px 20px no-repeat;", svg_data_uri(&svg)));
        }
    }

    fn title(&mut self, title: &str, icon: Option<(&str, &str, &str)>) {
        // Trim the outer leading to the active font's cap and baseline. Flex
        // then centers the icon against the entire one- or two-line headline.
        self.rule(" .name", "order: 3; margin: 4px 0 0; padding: 0; display: flex; align-items: center; gap: 8px; min-height: 24px; height: auto; line-height: 0; font-size: 0; overflow: visible; -webkit-line-clamp: unset;");
        if let Some((path, light, dark)) = icon {
            self.rule(" .name::before", &format!("content: ''; flex: 0 0 17px; width: 17px; height: 17px; background-color: {light}; mask: {} center / contain no-repeat;", mask_icon(path)));
            self.dark(" .name::before", &format!("background-color: {dark};"));
        }
        // Keep descenders and accents outside the trimmed line box visible.
        self.rule(" .name::after", &format!("content: {}; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; flex: 1 1 auto; min-width: 0; max-height: 48px; overflow: clip; overflow-clip-margin: 4px; font-family: inherit; font-size: 17px; line-height: 24px; font-weight: 600; color: var(--color-text-primary); white-space: normal; overflow-wrap: anywhere; text-box: trim-both cap alphabetic;", quote(title)));
    }

    fn body(&mut self, body: &str) {
        if body.trim().is_empty() { return; }
        self.rule(" .side.left::after", &format!("content: {}; order: 4; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; max-height: 72px; overflow: hidden; font-size: 13px; line-height: 18px; font-weight: 400; color: var(--color-text-primary); white-space: pre-wrap; overflow-wrap: anywhere; margin-top: 4px;", quote(&compact_lines(body))));
    }

    fn stats(&mut self, items: &[StripItem], font: &str, footer: &str) {
        if items.is_empty() { return; }
        let (light, dark) = strip_pair(items, font);
        let size = if footer.is_empty() { "contain" } else { "auto 22px" };
        self.rule(" .link::after", &format!("content: {}; order: 5; display: block; padding-top: 22px; margin-top: 6px; font-size: 12px; line-height: 18px; color: var(--color-text-secondary); white-space: normal; overflow-wrap: anywhere; background: {light} left top / {size} no-repeat;", quote(footer)));
        self.dark(" .link::after", &format!("background-image: {dark};"));
    }

    fn media(&mut self, image: &str, ratio: &str) {
        self.rule(" .side.right::before", &format!("content: ''; display: block; width: 100%; aspect-ratio: {ratio}; background: {image} center / cover no-repeat; border-radius: 10px; box-sizing: border-box;"));
    }

    fn popup(&mut self, issue: &NormalizedIssue, avatars: &BTreeMap<String, String>, batch: &EmbedBatch) {
        let (light, height) = popup_svg(issue, avatars, &LIGHT, false, &batch.font_family);
        let (dark, _) = popup_svg(issue, avatars, &DARK, true, &batch.font_family);
        self.rule(" .side.right::after", &format!("content: ''; display: block; position: absolute; top: 0; right: -4px; box-sizing: content-box; border-top: 34px solid transparent; width: min({POPUP_WIDTH}px, 90vw); aspect-ratio: {POPUP_WIDTH} / {height}; background: {} center / contain no-repeat content-box; filter: drop-shadow(0 8px 12px rgba(0,0,0,0.28)); z-index: 40; opacity: 0; visibility: hidden; pointer-events: none;", svg_data_uri(&light)));
        self.dark(" .side.right::after", &format!("background-image: {};", svg_data_uri(&dark)));
        self.rule(" .side.right:hover::after", "opacity: 1; visibility: visible; pointer-events: auto;");
        self.rule(":has(.side.right:hover)", "z-index: 32;");
        if !batch.reduced_motion {
            self.css.push_str("@media (prefers-reduced-motion: no-preference) {\n");
            self.rule(" .side.right::after", "transition: opacity 120ms ease, visibility 0s linear 120ms;");
            self.rule(" .side.right:hover::after", "transition-delay: 0s;");
            self.css.push_str("}\n");
        }
    }
}

fn compact_lines(text: &str) -> String {
    compact_run(text, &mut true)
}

fn compact_run(text: &str, at_line_start: &mut bool) -> String {
    text.chars().filter(|&ch| {
        if ch == '\r' || (ch == '\n' && *at_line_start) { return false; }
        *at_line_start = ch == '\n';
        true
    }).collect()
}

fn render_entry(entry: &EmbedEntry, batch: &EmbedBatch) -> Result<String, String> {
    let issue = &entry.issue;
    let mut card = Card::new(&entry.urls, &format!("GitHub • {}", issue.repo_full), RightVisual::Info)?;
    card.author(&format!("{} • {}", issue.author, issue.created_display), None);
    let (path, color) = status_visual(issue);
    card.title(&format!("{} • #{}", issue.title, issue.number), Some((path, color(&LIGHT), color(&DARK))));
    card.body(&issue.body);
    if entry.hover { card.popup(issue, &entry.avatars, batch); }
    Ok(card.css)
}

fn count_text(count: u64) -> String {
    if count >= 1_000_000 { format!("{:.1}m", count as f64 / 1_000_000.0).replace(".0m", "m") }
    else if count >= 1_000 { format!("{:.1}k", count as f64 / 1_000.0).replace(".0k", "k") }
    else { count.to_string() }
}

fn render_commit(entry: &CommitEmbedEntry) -> Result<String, String> {
    let commit = &entry.commit;
    let mut card = Card::new(&entry.urls, &format!("GitHub • {}", commit.repo_full), RightVisual::None)?;
    let mut author = format!("{} • {}", commit.author, commit.created_display);
    if let Some(branch) = &commit.branch { let _ = write!(author, " • {branch}"); }
    card.author(&author, None);
    card.title(&format!("{} • {}", commit.title, commit.short_sha), Some((COMMIT_ICON, "#59636e", "#9198a1")));
    card.body(&commit.body);
    Ok(card.css)
}

fn pull_visual(pull: &NormalizedPullRequest) -> (&'static str, &'static str, &'static str) {
    match pull.state.as_str() {
        "merged" => (PR_MERGED_ICON, "#8250df", "#a371f7"),
        "closed" => (PR_CLOSED_ICON, "#cf222e", "#f85149"),
        "draft" => (PR_ICON, "#59636e", "#9198a1"),
        _ => (PR_ICON, "#1a7f37", "#3fb950"),
    }
}

fn render_pull(entry: &PullEmbedEntry, batch: &EmbedBatch) -> Result<String, String> {
    let pull = &entry.pull;
    let right = if entry.hover { RightVisual::Info } else { RightVisual::None };
    let mut card = Card::new(&entry.urls, &format!("GitHub • {}", pull.repo_full), right)?;
    card.author(&format!("{} • {} • {}", pull.author, pull.created_display, pull.state), None);
    card.title(&format!("{} • #{}", pull.title, pull.number), Some(pull_visual(pull)));
    card.body(&pull.body);
    let label = if pull.checks.actions_only { "Actions" } else { "Checks" };
    let count = format!("{label} {}/{}", pull.checks.completed, pull.checks.total);
    let check_item = match pull.checks.state {
        CheckState::Unavailable => StripItem { icon: None, text: "Checks unavailable".into(), tone: StripTone::Muted },
        CheckState::None if pull.checks.actions_only => StripItem { icon: None, text: "No Actions runs".into(), tone: StripTone::Muted },
        CheckState::None => StripItem { icon: Some(PENDING_ICON), text: "No checks".into(), tone: StripTone::Muted },
        CheckState::Success => StripItem { icon: Some(CHECK_ICON), text: count, tone: StripTone::Green },
        CheckState::Pending => StripItem { icon: Some(PENDING_ICON), text: count, tone: StripTone::Yellow },
        CheckState::Failure => StripItem { icon: Some(CROSS_ICON), text: count, tone: StripTone::Red },
    };
    card.stats(&[
        check_item,
        StripItem { icon: None, text: format!("+{}", pull.additions), tone: StripTone::Green },
        StripItem { icon: None, text: format!("-{}", pull.deletions), tone: StripTone::Red },
    ], &batch.font_family, &format!("{} → {}", pull.source_branch, pull.target_branch));
    if entry.hover {
        let popup = NormalizedIssue {
            state: pull.state.clone(),
            state_reason: "pull_request".into(),
            labels: pull.labels.clone(),
            assignees: pull.assignees.clone(),
            milestone: pull.milestone.clone(),
            comments: pull.comments,
            updated_display: pull.updated_display.clone(),
            closed_display: pull.closed_display.clone(),
            locked: pull.locked,
            lock_reason: pull.lock_reason.clone(),
            ..Default::default()
        };
        card.popup(&popup, &entry.avatars, batch);
    }
    Ok(card.css)
}

fn render_repository(entry: &RepositoryEmbedEntry, font_family: &str) -> Result<String, String> {
    let repository = &entry.repository;
    let mut card = Card::new(&entry.urls, "GitHub repository", RightVisual::None)?;
    let avatar = entry.owner_avatar.as_deref().filter(|value| valid_embed_image_data(value));
    card.author(&repository.owner, avatar);
    card.title(&repository.name, None);
    card.body(&repository.description);
    let mut stats = vec![
        StripItem { icon: Some(STAR_ICON), text: count_text(repository.stars), tone: StripTone::Secondary },
        StripItem { icon: Some(EYE_ICON), text: count_text(repository.watchers), tone: StripTone::Secondary },
    ];
    if let Some(count) = repository.contributors {
        stats.push(StripItem { icon: Some(PERSON_ICON), text: count_text(count), tone: StripTone::Secondary });
    }
    card.stats(&stats, font_family, "");
    Ok(card.css)
}

fn render_youtube(entry: &YouTubeEmbedEntry, font_family: &str) -> Result<String, String> {
    let thumbnail = entry.thumbnail.as_deref().filter(|value| valid_embed_image_data(value))
        .ok_or_else(|| "missing validated YouTube thumbnail".to_string())?;
    let mut card = Card::new(&entry.urls, "YouTube", RightVisual::Media)?;
    card.author(&entry.video.channel, None);
    card.title(&entry.video.title, None);
    card.rule(" .name::before", &format!("content: ''; flex: 0 0 21px; height: 15px; background: {} center / contain no-repeat;", svg_data_uri(YOUTUBE_LOGO)));
    if !entry.simplified {
        let video = &entry.video;
        let (Some(views), Some(likes), Some(comments), Some(dislikes)) = (video.views, video.likes, video.comments, video.dislikes) else {
            return Err("missing required expanded YouTube counts".into());
        };
        card.stats(&[
            StripItem { icon: Some(EYE_ICON), text: count_text(views), tone: StripTone::Secondary },
            StripItem { icon: Some(HEART_ICON), text: count_text(likes), tone: StripTone::Secondary },
            StripItem { icon: None, text: format!("{} dislikes", count_text(dislikes)), tone: StripTone::Secondary },
            StripItem { icon: Some(COMMENT_ICON), text: count_text(comments), tone: StripTone::Secondary },
        ], font_family, "");
    }
    card.media(&format!("url({})", quote(thumbnail)), "16 / 9");
    card.rule(" .side.right::after", &format!("content: {}; font-size: 12px; line-height: 18px; margin-top: 6px; color: var(--color-text-secondary);", quote(&entry.video.published_display)));
    Ok(card.css)
}

// A CSS content string cannot style separate runs. Use an inert SVG image
// with fixed spans for wrapping. No provider HTML, URLs, or styles are copied.
fn rich_body(segments: &[RichSegment], palette: &Palette, font_family: &str) -> String {
    let font = xml_escape(&quote(font_family));
    let mut spans = String::new();
    let mut at_line_start = true;
    for run in segments {
        let mut style = String::new();
        if run.bold { style.push_str("font-weight:700;"); }
        if run.italic { style.push_str("font-style:italic;"); }
        if run.code { style.push_str("font-family:monospace;"); }
        if run.underline || run.strike {
            style.push_str("text-decoration:");
            if run.underline { style.push_str(" underline"); }
            if run.strike { style.push_str(" line-through"); }
        }
        let text = compact_run(&run.text, &mut at_line_start).split('\n').map(xml_escape).collect::<Vec<_>>().join("<br/>");
        let _ = write!(spans, "<span style='{style}'>{text}</span>");
    }
    svg_data_uri(&format!("<svg xmlns='http://www.w3.org/2000/svg' width='100%' height='100%'><foreignObject width='100%' height='100%'><div xmlns='http://www.w3.org/1999/xhtml' style='font:13px/18px {font},sans-serif;color:{};white-space:pre-wrap;overflow-wrap:anywhere'>{spans}</div></foreignObject></svg>", palette.text))
}

fn render_social(entry: &SocialEmbedEntry, font_family: &str) -> Result<String, String> {
    let post = &entry.post;
    let valid_attachments: Vec<String> = post.attachments.iter()
        .filter_map(|url| entry.attachments.get(url).filter(|value| valid_embed_image_data(value)).cloned())
        .collect();
    if post.provider != "X" && valid_attachments.len() != post.attachments.len() {
        return Err("missing validated social attachment image".into());
    }
    let avatar = entry.avatar.as_deref().filter(|value| valid_embed_image_data(value));
    if post.provider != "X" && avatar.is_none() {
        return Err("missing validated social author avatar".into());
    }
    let right = if valid_attachments.is_empty() { RightVisual::None } else { RightVisual::Media };
    let provider = format!("{} post", post.provider);
    let mut card = Card::new(&entry.urls, &provider, right)?;
    card.author(&format!("{} ({})", post.display_name, post.username), avatar);
    card.rule(" .name", "display: none;");
    let plain = crate::web_embeds_social::rich_plain_text(&post.text);
    card.body(&plain);
    if post.text.iter().any(|run| run.bold || run.italic || run.code || run.underline || run.strike) {
        let light = rich_body(&post.text, &LIGHT, font_family);
        let dark = rich_body(&post.text, &DARK, font_family);
        card.rule(" .side.left::after", &format!("color: transparent; background: {light} top left / 100% 100% no-repeat;"));
        card.dark(" .side.left::after", &format!("background-image: {dark};"));
    }
    let mut items = Vec::new();
    if let Some(likes) = post.like_count { items.push(StripItem { icon: Some(HEART_ICON), text: count_text(likes), tone: StripTone::Secondary }); }
    if let Some(replies) = post.reply_count { items.push(StripItem { icon: Some(COMMENT_ICON), text: count_text(replies), tone: StripTone::Secondary }); }
    if let Some(reposts) = post.repost_count { items.push(StripItem { icon: Some(REPOST_ICON), text: count_text(reposts), tone: StripTone::Secondary }); }
    if let Some(views) = post.view_count { items.push(StripItem { icon: Some(EYE_ICON), text: count_text(views), tone: StripTone::Secondary }); }
    if post.video_count > 0 { items.push(StripItem { icon: Some(VIDEO_ICON), text: count_text(post.video_count), tone: StripTone::Secondary }); }
    card.stats(&items, font_family, "");
    if !valid_attachments.is_empty() {
        let collage = svg_data_uri(&collage_svg(&valid_attachments, post.blur_attachments));
        card.media(&collage, "7 / 3");
    }
    Ok(card.css)
}

fn render_custom(entry: &CustomEmbedEntry) -> Result<String, String> {
    let embed = &entry.embed;
    let valid_attachments: Vec<String> = embed.attachments.iter()
        .filter_map(|url| entry.attachments.get(url).filter(|value| valid_embed_image_data(value)).cloned())
        .collect();
    if valid_attachments.len() != embed.attachments.len() && !embed.attachments.is_empty() {
        return Err("missing validated custom website attachment image".into());
    }
    let right = if valid_attachments.is_empty() { RightVisual::None } else { RightVisual::Media };
    let mut card = Card::new(&entry.urls, &embed.site_name, right)?;
    let avatar = entry.author_avatar.as_deref().filter(|value| valid_embed_image_data(value));
    if embed.author_avatar_url.is_some() && avatar.is_none() {
        return Err("missing validated custom website author avatar".into());
    }
    let byline = [embed.author.as_str(), embed.published_display.as_str()].into_iter()
        .filter(|text| !text.is_empty()).collect::<Vec<_>>().join(" • ");
    card.author(&byline, avatar);
    card.title(&embed.title, Some((GLOBE_ICON, "#59636e", "#9198a1")));
    card.body(&embed.description);
    if !valid_attachments.is_empty() {
        let collage = svg_data_uri(&collage_svg(&valid_attachments, false));
        card.media(&collage, "7 / 3");
    }
    Ok(card.css)
}

#[cfg(test)]
pub fn render(entries: &[EmbedEntry]) -> Result<String, String> {
    render_batch(&EmbedBatch { issues: entries.to_vec(), ..Default::default() })
}

/// Renders one atomic stylesheet for all providers. A validation failure in
/// one entry fails the whole render so publication never silently omits a
/// successful cache record; upstream orchestration drops invalid entries and
/// records their precise fallback reason before calling this.
pub fn render_batch(batch: &EmbedBatch) -> Result<String, String> {
    let embed_count = batch.issues.len() + batch.commits.len() + batch.pulls.len()
        + batch.repositories.len() + batch.videos.len() + batch.posts.len() + batch.customs.len();
    if embed_count > MAX_EMBEDS { return Err("There are more bookmarks than Web Embeds can render safely.".into()); }
    if embed_count == 0 { return Ok(String::new()); }
    let font = batch.font_family.as_str();
    let mut css = String::from("\n/* BlobUI Web Embeds */\n");
    for entry in &batch.issues { css.push_str(&render_entry(entry, batch)?); }
    for entry in &batch.commits { css.push_str(&render_commit(entry)?); }
    for entry in &batch.pulls { css.push_str(&render_pull(entry, batch)?); }
    for entry in &batch.repositories { css.push_str(&render_repository(entry, font)?); }
    for entry in &batch.videos { css.push_str(&render_youtube(entry, font)?); }
    for entry in &batch.posts { css.push_str(&render_social(entry, font)?); }
    for entry in &batch.customs { css.push_str(&render_custom(entry)?); }
    if css.len() > MAX_CSS_BYTES { return Err("The Web Embeds stylesheet is too large to publish safely.".into()); }
    Ok(css)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::web_embeds_github::validate_issue;
    use crate::web_embeds_github::match_issue_url;
    use serde_json::json;

    fn issue() -> NormalizedIssue {
        let value = json!({
            "number": 123,
            "html_url": "https://github.com/anyproto/anytype-ts/issues/123",
            "title": "Bookmarks \"lose\" their preview</style>",
            "state": "open",
            "state_reason": null,
            "user": {"login": "octocat"},
            "created_at": "2026-01-04T10:30:00Z",
            "updated_at": "2026-01-05T11:00:00Z",
            "closed_at": null,
            "comments": 2,
            "locked": false,
            "active_lock_reason": null,
            "body_text": "Line one\n\nLine two with `code` and 'quotes'",
            "labels": [{"name": "bug", "color": "D73A4A"}, {"name": "ui", "color": "ffffff"}],
            "assignees": [{"login": "octocat", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4"}],
            "milestone": {"title":"v1.0","state":"open","open_issues":1,"closed_issues":3,"due_on":null},
            "status": {"name":"In progress"},
            "type": {"name":"Bug"}
        });
        validate_issue(&value, &match_issue_url("https://github.com/anyproto/anytype-ts/issues/123").unwrap(), true).unwrap()
    }

    fn entry(hover: bool) -> EmbedEntry {
        EmbedEntry {
            urls: vec![
                "https://github.com/anyproto/anytype-ts/issues/123".into(),
                "https://github.com/anyproto/anytype-ts/issues/123#issuecomment-9".into(),
            ],
            issue: issue(),
            avatars: BTreeMap::new(),
            hover,
        }
    }

    #[test]
    fn generated_css_targets_exact_urls_and_escapes_everything() {
        let css = render(&[entry(true)]).unwrap();
        assert!(css.contains("a.inner[href="));
        assert!(css.contains("[data-href="));
        assert!(css.contains("\\\"lose\\\""), "quotes inside content strings must be escaped");
        assert!(!css.contains("</style>"), "markup-like metadata must never reach CSS verbatim");
        // Both URL spellings are targeted.
        assert!(css.contains("#issuecomment-9"), "the comment URL variant must be targeted too");
        assert!(css.contains("data:image/svg+xml;base64,"));
        assert!(css.contains("html.themeDark"));
        assert!(css.contains(":has(.side.right:hover)"));
        // The original anchor is never hidden or re-linked.
        assert!(!css.contains("a.inner {"));
        assert_eq!(css.matches("pointer-events: none").count(), 1);
    }

    #[test]
    fn popup_uses_the_saved_font_and_disables_motion_on_request() {
        let batch = EmbedBatch {
            issues: vec![entry(true)],
            reduced_motion: true,
            font_family: "Georgia".into(),
            ..Default::default()
        };
        let css = render_batch(&batch).unwrap();
        assert!(!css.contains("transition:"));
        assert!(css.contains(":hover::after"));
        let (popup, _) = popup_svg(&issue(), &BTreeMap::new(), &DARK, true, &batch.font_family);
        assert!(popup.contains("font-family='&quot;Georgia&quot;,"));
        assert_eq!(popup.matches("font-family").count(), 1);
    }

    #[test]
    fn styled_text_never_embeds_provider_markup() {
        let segments = crate::web_embeds_social::parse_safe_markdown("**bold** <img src='unsafe'/>");
        let body = rich_body(&segments, &DARK, "Georgia");
        let encoded = body.split_once("base64,").unwrap().1.trim_end_matches("\")");
        let svg = String::from_utf8(STANDARD.decode(encoded).unwrap()).unwrap();
        assert!(svg.contains("font-weight:700;"));
        assert!(svg.contains("&lt;img"));
        assert!(!svg.contains("<img"));
    }

    #[test]
    fn youtube_requires_the_thumbnail_and_every_requested_count() {
        let mut entry = YouTubeEmbedEntry {
            urls: vec!["https://www.youtube.com/watch?v=abcdefghijk".into()],
            video: NormalizedYouTubeVideo {
                id: "abcdefghijk".into(), title: "Video title".into(), channel: "Test channel".into(),
                published_display: "10/12/2026".into(), thumbnail_url: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg".into(),
                views: Some(200), likes: Some(10), comments: Some(0), dislikes: None,
            },
            thumbnail: None,
            simplified: true,
        };
        assert!(render_youtube(&entry, "Georgia").is_err());
        entry.thumbnail = Some("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL1WQAAAABJRU5ErkJggg==".into());
        let simple = render_youtube(&entry, "Georgia").unwrap();
        assert!(simple.contains("10/12/2026") && simple.contains("Video title"));
        assert!(!simple.contains(".link::after"));
        entry.simplified = false;
        assert!(render_youtube(&entry, "Georgia").is_err());
        entry.video.dislikes = Some(0);
        assert!(render_youtube(&entry, "Georgia").unwrap().contains(".link::after"));
    }

    #[test]
    fn hover_disabled_omits_popup_and_info_icon_stays() {
        let css = render(&[entry(false)]).unwrap();
        assert!(!css.contains(".side.right::after"));
        assert!(css.contains(".side.right::before"));
    }

    #[test]
    fn popup_layout_is_bounded_for_large_inputs() {
        let mut heavy = issue();
        heavy.labels = (0..64).map(|index| crate::web_embeds_github::NormalizedLabel { name: format!("label-{index}"), color: "ffaa00".into() }).collect();
        heavy.assignees = (0..32).map(|index| crate::web_embeds_github::NormalizedAssignee { login: format!("user{index}"), avatar_url: "https://avatars.githubusercontent.com/u/1?v=4".into() }).collect();
        let (svg, height) = popup_svg(&heavy, &BTreeMap::new(), &DARK, true, "Inter");
        assert!(height <= MAX_POPUP_HEIGHT);
        assert!(svg.len() < 512 * 1024);
        assert!(svg.contains("more labels"));
    }

    #[test]
    fn empty_body_omits_generated_excerpt() {
        let mut sparse = entry(true);
        sparse.issue.body = String::new();
        sparse.issue.labels.clear();
        sparse.issue.assignees.clear();
        sparse.issue.milestone = None;
        let css = render(&[sparse]).unwrap();
        assert!(css.contains(".descr { display: none; }"));
        assert!(!css.contains(".side.left::after"));
    }

    #[test]
    fn rejects_missing_or_excessive_urls() {
        let mut bad = entry(true);
        bad.urls = Vec::new();
        assert!(render(&[bad]).is_err());
        let mut bad = entry(true);
        bad.urls = vec!["http://insecure.test/x".into()];
        assert!(render(&[bad]).is_err());
        let mut bad = entry(true);
        bad.urls = (0..20).map(|index| format!("https://github.com/a/b/issues/{index}")).collect();
        assert!(render(&[bad]).is_err());
    }

    #[test]
    fn contrast_and_truncation_helpers_are_safe() {
        assert_eq!(contrast_text("ffffff", true), "#1f2328");
        assert_eq!(contrast_text("000000", true), "#f0f3f6");
        assert!(truncate_to_width("averyverylonglabelname", 11.0, 40.0).ends_with('…'));
        assert!(!xml_escape("a<b&c\"d").contains('<'));
    }

    /// Publishes the generated CSS for the node-side DOM fixture tests. The
    /// fixture proves the emitted selectors really match Anytype's inline
    /// bookmark markup and refuse unsafe partial structures.
    #[test]
    fn export_dom_fixture() {
        let css = render_batch(&EmbedBatch {
            issues: vec![entry(true)],
            font_family: "Georgia".into(),
            ..Default::default()
        }).unwrap();
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures");
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("web-embeds-github.css");
        let existing = std::fs::read(&path).unwrap_or_default();
        if existing != css.as_bytes() {
            std::fs::write(&path, css).unwrap();
        }
    }
}
