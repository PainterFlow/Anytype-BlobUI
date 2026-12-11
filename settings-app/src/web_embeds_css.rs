//! CSS generation for Web Embeds. Everything is scoped to exact bookmark URLs
//! with fail-closed attribute selectors: when Anytype's markup or the saved URL
//! does not match exactly, the native bookmark simply stays visible.

use crate::web_embeds_github::NormalizedIssue;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::BTreeMap;
use std::fmt::Write as _;

pub const MAX_EMBEDS: usize = 200;
pub const MAX_URL_VARIANTS: usize = 16;
const MAX_CSS_BYTES: usize = 2 * 1024 * 1024;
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

pub struct EmbedEntry {
    /// Original bookmark URL spellings exactly as Anytype stores them.
    pub urls: Vec<String>,
    pub issue: NormalizedIssue,
    /// avatar URL -> data URI (image/png or image/jpeg), fetched and validated upstream.
    pub avatars: BTreeMap<String, String>,
    pub hover: bool,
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
const ISSUE_NOT_PLANNED: &str = "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm4.72 2.53 6.5-6.5m-9.44 3.44 6.5 6.5";
const MILESTONE_ICON: &str = "M7.75 0a.75.75 0 0 1 .75.75V3h3.634c.414 0 .814.147 1.13.414l2.07 1.75a1.75 1.75 0 0 1 0 2.672l-2.07 1.75a1.75 1.75 0 0 1-1.13.414H8.5v5.25a.75.75 0 0 1-1.5 0V10H2.75A1.75 1.75 0 0 1 1 8.25v-3.5C1 3.784 1.784 3 2.75 3H7V.75A.75.75 0 0 1 7.75 0Z";

fn mask_icon(path: &str) -> String {
    let svg = format!(
        "<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'><path fill='black' d='{path}'/></svg>"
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
            if let Some(data_uri) = avatars.get(&assignee.avatar_url) {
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

fn popup_svg(issue: &NormalizedIssue, avatars: &BTreeMap<String, String>, palette: &'static Palette, dark: bool) -> (String, u32) {
    let layout = popup_layout(issue, avatars, palette, dark);
    let width = POPUP_WIDTH;
    let height = layout.svg_height;
    let svg = format!(
        "<svg xmlns='http://www.w3.org/2000/svg' width='{width}' height='{height}' viewBox='0 0 {width} {height}'><rect width='{width}' height='{height}' rx='12' fill='{}' stroke='{}' stroke-width='1'/><g font-family='Inter,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif'>{}</g></svg>",
        palette.panel, palette.border, layout.body
    );
    (svg, height)
}

fn github_issue_selector(prefix: &str, urls: &[String], suffix: &str) -> String {
    // Every URL variant must receive the full suffix: in a comma-joined
    // selector list a trailing descendant applies to the last selector only.
    urls.iter().map(|url| {
        format!(
            "{prefix}.block.blockBookmark.withContent .focusable > a.inner[href={}][data-href={}]{suffix}",
            quote(url), quote(url)
        )
    }).collect::<Vec<_>>().join(",\n")
}

fn render_entry(entry: &EmbedEntry) -> Result<String, String> {
    if entry.urls.is_empty() || entry.urls.len() > MAX_URL_VARIANTS {
        return Err("A GitHub issue embed has an unsupported number of URL spellings.".into());
    }
    for url in &entry.urls {
        if url.len() > 2048 || !url.starts_with("https://") {
            return Err("A GitHub issue embed URL is unsupported.".into());
        }
    }
    let issue = &entry.issue;
    let sel = |suffix: &str| github_issue_selector("", &entry.urls, suffix);
    let dark_sel = |suffix: &str| github_issue_selector("html.themeDark ", &entry.urls, suffix);
    let mut css = String::new();
    let newline = "\n";

    let provider = format!("GitHub • {}", issue.repo_full);
    let author_line = format!("{} • {}", issue.author, issue.created_display);
    let title_line = format!("{} • #{}", issue.title, issue.number);
    let (status_path, status_color) = status_visual(issue);

    // Hide the native link/favicon/name/description rendering inside the matched
    // card only. The anchor, its href, focus ring, and keyboard behavior are untouched.
    css.push_str(&format!("{newline}{} {{ position: relative; }}{newline}", sel("")));
    css.push_str(&format!("{newline}{} {{ display: flex; flex-direction: column; width: 100%; min-width: 0; padding: 12px 44px 12px 16px; }}{newline}", sel(" .side.left")));
    css.push_str(&format!("{} {{ position: absolute; top: 8px; right: 8px; width: 28px; height: 28px; min-height: 0; aspect-ratio: auto; padding: 0; border-radius: 6px; display: flex; align-items: center; justify-content: center; overflow: visible; z-index: 3; }}{newline}", sel(" .side.right")));
    css.push_str(&format!("{}, {} {{ display: none; }}{newline}", sel(" .side.right .img"), sel(" .fav")));
    css.push_str(&format!("{}, {}, {} {{ font-size: 0; line-height: 0; height: auto; margin: 0; padding: 0; -webkit-line-clamp: unset; display: block; overflow: visible; }}{newline}", sel(" .link"), sel(" .name"), sel(" .descr")));
    // Row order: provider, author/date, title, body. Anytype's archived tag,
    // when present, stays last instead of floating above the provider line.
    css.push_str(&format!("{} {{ order: 1; }}{newline}{} {{ order: 2; }}{newline}{} {{ order: 3; margin-top: 4px; }}{newline}{} {{ order: 4; }}{newline}{} {{ order: 5; }}{newline}",
        sel(" .link"), sel(" .side.left::before"), sel(" .name"), sel(" .descr"), sel(" .side.left .tagItem")));
    css.push_str(&format!(
        "{} {{ content: {}; display: block; font-size: 12px; line-height: 18px; font-weight: 600; color: var(--color-text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}{newline}",
        sel(" .link::before"), quote(&provider)
    ));
    css.push_str(&format!(
        "{} {{ content: {}; display: block; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--color-text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}{newline}",
        sel(" .side.left::before"), quote(&author_line)
    ));
    let status_mask = mask_icon(status_path);
    css.push_str(&format!(
        "{} {{ position: relative; }}{newline}{} {{ content: ''; position: absolute; left: 0; top: 5px; width: 17px; height: 17px; background-color: {}; -webkit-mask-image: {status_mask}; mask-image: {status_mask}; -webkit-mask-size: contain; mask-size: contain; -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat; }}{newline}",
        sel(" .name"), sel(" .name::before"), status_color(&LIGHT),
    ));
    css.push_str(&format!(
        "{} {{ content: {}; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; padding-left: 25px; font-size: 17px; line-height: 24px; font-weight: 600; color: var(--color-text-primary); overflow-wrap: anywhere; }}{newline}",
        sel(" .name::after"), quote(&title_line)
    ));
    if issue.body.is_empty() {
        css.push_str(&format!("{} {{ display: none; }}{newline}", sel(" .descr")));
    } else {
        css.push_str(&format!(
            "{} {{ content: {}; display: block; margin-top: 6px; font-size: 13px; line-height: 20px; font-weight: 400; color: var(--color-text-primary); white-space: pre-line; overflow-wrap: anywhere; }}{newline}",
            sel(" .descr::before"), quote(&issue.body)
        ));
    }
    // The native right side becomes the dedicated info-icon hit region.
    css.push_str(&format!(
        "{} {{ content: ''; width: 16px; height: 16px; background-color: var(--color-text-tertiary); -webkit-mask-image: {}; mask-image: {}; -webkit-mask-size: contain; mask-size: contain; -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat; }}{newline}",
        sel(" .side.right::before"), mask_icon(INFO_ICON), mask_icon(INFO_ICON)
    ));
    css.push_str(&format!("{} {{ background: var(--color-shape-highlight-medium); }}{newline}{} {{ background-color: var(--color-text-primary); }}{newline}",
        sel(" .side.right:hover"), sel(" .side.right:hover::before")));

    // GitHub's semantic status colors differ per theme.
    css.push_str(&format!("{} {{ background-color: {}; }}{newline}", dark_sel(" .name::before"), status_color(&DARK)));

    if entry.hover {
        let (light_svg, light_height) = popup_svg(issue, &entry.avatars, &LIGHT, false);
        let (dark_svg, dark_height) = popup_svg(issue, &entry.avatars, &DARK, true);
        let height = light_height.max(dark_height);
        css.push_str(&format!(
            "{} {{ content: ''; position: absolute; top: 30px; right: -4px; width: {POPUP_WIDTH}px; height: {height}px; display: none; background-image: {}; background-repeat: no-repeat; background-size: {POPUP_WIDTH}px {height}px; border-radius: 12px; box-shadow: 0 8px 24px rgba(0,0,0,0.28); z-index: 40; }}{newline}",
            sel(" .side.right::after"), svg_data_uri(&light_svg)
        ));
        css.push_str(&format!("{} {{ background-image: {}; }}{newline}", dark_sel(" .side.right::after"), svg_data_uri(&dark_svg)));
        css.push_str(&format!("{}, {} {{ display: block; }}{newline}", sel(" .side.right:hover::after"), sel(" .side.right:active::after")));
        css.push_str(&format!("{} {{ overflow: visible; z-index: 32; }}{newline}", sel(":has(.side.right:hover)")));
    }
    Ok(css)
}

/// Renders all validated embed entries. Total output is bounded; too many
/// embeds is a hard failure so a partial stylesheet never ships silently.
pub fn render(entries: &[EmbedEntry]) -> Result<String, String> {
    if entries.len() > MAX_EMBEDS {
        return Err("There are more GitHub issue bookmarks than Web Embeds can render safely.".into());
    }
    let mut css = String::new();
    css.push_str("\n/* BlobUI Web Embeds: GitHub issues */\n");
    for entry in entries {
        css.push_str(&render_entry(entry)?);
        if css.len() > MAX_CSS_BYTES {
            return Err("The Web Embeds stylesheet is too large to publish safely.".into());
        }
    }
    if entries.is_empty() {
        return Ok(String::new());
    }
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
        assert!(!css.contains("a.inner {") && !css.contains("pointer-events: none"));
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
        let (svg, height) = popup_svg(&heavy, &BTreeMap::new(), &DARK, true);
        assert!(height <= MAX_POPUP_HEIGHT);
        assert!(svg.len() < 512 * 1024);
        assert!(svg.contains("more labels"));
    }

    #[test]
    fn empty_body_hides_description_row() {
        let mut sparse = entry(true);
        sparse.issue.body = String::new();
        sparse.issue.labels.clear();
        sparse.issue.assignees.clear();
        sparse.issue.milestone = None;
        let css = render(&[sparse]).unwrap();
        assert!(css.contains(".descr { display: none; }"));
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
        let css = render(&[entry(true)]).unwrap();
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures");
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("web-embeds-github.css");
        let existing = std::fs::read(&path).unwrap_or_default();
        if existing != css.as_bytes() {
            std::fs::write(&path, css).unwrap();
        }
    }
}
