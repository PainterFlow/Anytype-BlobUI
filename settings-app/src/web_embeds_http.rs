//! Defensive HTTPS fetching for Web Embeds metadata.
//!
//! Unlike the updater's fixed-host helper, custom website embeds can target
//! public sites chosen by the user's bookmarks. Every hop is therefore checked
//! before use: HTTPS only, no credentials, no local/reserved DNS results, a
//! small redirect budget, a hard time budget, and a hard in-memory payload cap.
//! Redirects are followed manually so each destination is validated before it
//! is contacted. curl is invoked without a shell and with proxies disabled;
//! the validated DNS answer is pinned for the request.

use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use url::Url;

const MAX_REDIRECTS: usize = 4;
const MAX_WRITEOUT_BYTES: usize = 256 * 1024;
const CONNECT_TIMEOUT_SECS: &str = "5";
const REQUEST_BUDGET: Duration = Duration::from_secs(12);
const MAX_IMAGE_BYTES: usize = 1024 * 1024;
// Record separator is escaped inside header JSON. Avoid line separators at the
// body boundary so Windows line endings cannot add a byte to a binary image.
const META_MARKER: &str = "\x1eBLOBUI_CURL_META:";

#[derive(Clone, Debug)]
pub struct PublicHttpResponse {
    pub status: u32,
    pub headers: BTreeMap<String, Vec<String>>,
    pub body: Vec<u8>,
    pub effective_url: String,
}

fn ipv4_public(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    if ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_unspecified()
        || ip.is_multicast()
    {
        return false;
    }
    // RFC 6890 special-purpose ranges with no public unicast destination.
    if octets[0] == 0 || octets[0] >= 240 {
        return false;
    }
    if octets[0] == 100 && (64..=127).contains(&octets[1]) {
        return false;
    }
    if octets[0] == 192 && matches!((octets[1], octets[2]), (0, 0 | 2) | (88, 99)) {
        return false;
    }
    if octets[0] == 198 && octets[1] == 51 && octets[2] == 100 {
        return false;
    }
    if octets[0] == 203 && octets[1] == 0 && octets[2] == 113 {
        return false;
    }
    if octets[0] == 198 && (18..=19).contains(&octets[1]) {
        return false;
    }
    true
}

fn ipv6_public(ip: Ipv6Addr) -> bool {
    // Global unicast only. Exclude transition mechanisms and special assignments.
    let [first, second, ..] = ip.segments();
    (first & 0xe000) == 0x2000
        && !matches!(
            (first, second),
            (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff)
        )
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(value) => ipv4_public(value),
        IpAddr::V6(value) => ipv6_public(value),
    }
}

fn validate_host_name(host: &str) -> Result<(), String> {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if lower.is_empty()
        || lower.len() > 253
        || lower == "localhost"
        || lower.ends_with(".localhost")
    {
        return Err("local host names are not valid Web Embed destinations".into());
    }
    for suffix in [
        ".home.arpa",
        ".local",
        ".lan",
        ".home",
        ".internal",
        ".corp",
        ".test",
        ".invalid",
        ".example",
    ] {
        if lower.ends_with(suffix) {
            return Err("local or reserved host names are not valid Web Embed destinations".into());
        }
    }
    if host.ends_with('.')
        || !lower.contains('.')
        || lower.split('.').any(|label| {
            label.is_empty() || label.len() > 63 || label.starts_with('-') || label.ends_with('-')
        })
    {
        return Err("the Web Embed destination host is invalid".into());
    }
    if !lower
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
    {
        return Err("the Web Embed destination host is invalid".into());
    }
    Ok(())
}

/// Validates a public HTTPS URL before any socket is opened. The returned URL
/// is otherwise unmodified: bookmark spellings and query strings stay intact.
pub fn validate_public_url(value: &str) -> Result<Url, String> {
    if value.len() > 2048 {
        return Err("the Web Embed URL is too long".into());
    }
    if value.contains('\\')
        || value.chars().any(char::is_control)
        || !value
            .get(..8)
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
    {
        return Err("Web Embed destinations require an absolute HTTPS URL".into());
    }
    let parsed = Url::parse(value).map_err(|_| "the Web Embed URL is invalid".to_string())?;
    if parsed.scheme() != "https" {
        return Err("only HTTPS Web Embed destinations are allowed".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Web Embed destinations cannot contain credentials".into());
    }
    if parsed.port_or_known_default() != Some(443) {
        return Err("Web Embed destinations must use the default HTTPS port".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "the Web Embed URL has no host".to_string())?;
    if let Ok(ip) = host.parse::<IpAddr>() {
        if !public_ip(ip) {
            return Err(
                "local or reserved network addresses are not valid Web Embed destinations".into(),
            );
        }
    } else {
        validate_host_name(host)?;
    }
    Ok(parsed)
}

fn resolve_public(host: &str) -> Result<Vec<IpAddr>, String> {
    let mut addresses = Vec::new();
    let resolved = (host, 443)
        .to_socket_addrs()
        .map_err(|_| format!("the public host '{host}' could not be resolved"))?;
    for socket in resolved {
        let ip = socket.ip();
        if !public_ip(ip) {
            return Err("the host resolves to a local or reserved network address".into());
        }
        if addresses.len() < 3 && !addresses.contains(&ip) {
            addresses.push(ip);
        }
    }
    if addresses.is_empty() {
        return Err(format!("the public host '{host}' could not be resolved"));
    }
    Ok(addresses)
}

fn remaining(deadline: Instant) -> Result<Duration, String> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|time| time.as_millis() > 0)
        .ok_or_else(|| "the Web Embed request timed out".to_string())
}

fn resolve_before(host: &str, deadline: Instant) -> Result<Vec<IpAddr>, String> {
    // OS address resolution has its own, often much longer, timeout.
    let host = host.to_owned();
    let (send, receive) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let _ = send.send(resolve_public(&host));
    });
    receive
        .recv_timeout(remaining(deadline)?.min(Duration::from_secs(5)))
        .map_err(|_| "the Web Embed host lookup timed out".to_string())?
}

fn curl_output(
    url: &Url,
    pinned: IpAddr,
    accept: &str,
    max_bytes: usize,
    deadline: Instant,
    token: &str,
) -> Result<Vec<u8>, String> {
    let host = url
        .host_str()
        .ok_or_else(|| "the Web Embed URL has no host".to_string())?;
    let pinned_text = match pinned {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => format!("[{ip}]"),
    };
    let resolve = format!("{host}:443:{pinned_text}");
    let write_out = format!("{META_MARKER}%{{http_code}}:%{{header_json}}");
    let mut command = Command::new(if cfg!(windows) { "curl.exe" } else { "curl" });
    command.arg("--disable").arg("--globoff");
    if host == crate::web_embeds_github::API_HOST {
        command.arg("--header").arg(format!(
            "X-GitHub-Api-Version: {}",
            crate::web_embeds_github::API_VERSION
        ));
    }
    command
        .arg("--silent")
        .arg("--show-error")
        .arg("--compressed")
        .arg("--proto")
        .arg("=https")
        .arg("--proto-redir")
        .arg("=https")
        .arg("--tlsv1.2")
        .arg("--connect-timeout")
        .arg(CONNECT_TIMEOUT_SECS)
        .arg("--max-time")
        .arg(format!("{:.3}", remaining(deadline)?.as_secs_f64()))
        .arg("--max-filesize")
        .arg(max_bytes.to_string())
        .arg("--noproxy")
        .arg("*")
        .arg("--resolve")
        .arg(resolve)
        .arg("--header")
        .arg(format!("Accept: {accept}"))
        .arg("--header")
        .arg("User-Agent: BlobUI-WebEmbeds/1.0")
        .arg("--write-out")
        .arg(write_out)
        .arg("--url")
        .arg(url.as_str())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    // Never put credentials on the process command line.
    if !token.is_empty() {
        if host != crate::web_embeds_github::API_HOST || url.port().is_some() {
            return Err("Invalid GitHub API origin.".into());
        }
        command.arg("--header").arg("@-").stdin(Stdio::piped());
    }
    let mut child = command
        .spawn()
        .map_err(|_| "curl is required to fetch public Web Embed metadata".to_string())?;
    if let Some(mut input) = child.stdin.take() {
        if writeln!(input, "Authorization: Bearer {token}").is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Could not send GitHub credentials.".into());
        }
    }
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "curl metadata output could not be captured".to_string())?;
    let limit = max_bytes.saturating_add(MAX_WRITEOUT_BYTES);
    let mut output = Vec::new();
    let read = stdout.take(limit as u64).read_to_end(&mut output);
    if read.is_err() || output.len() >= limit {
        let _ = child.kill();
        let _ = child.wait();
        return Err("the Web Embed response was incomplete or exceeded its payload limit".into());
    }
    let status = child
        .wait()
        .map_err(|_| "the Web Embed metadata request could not be completed".to_string())?;
    if !status.success() {
        // Even a failed transfer can include curl's write-out and a partial body.
        return Err(format!("the Web Embed metadata request failed ({status})"));
    }
    Ok(output)
}

fn parse_curl_response(
    output: &[u8],
    max_bytes: usize,
) -> Result<(u32, BTreeMap<String, Vec<String>>, Vec<u8>), String> {
    let marker = META_MARKER.as_bytes();
    let start = output
        .windows(marker.len())
        .rposition(|window| window == marker)
        .ok_or_else(|| {
            "the Web Embed metadata response was incomplete or exceeded its payload limit"
                .to_string()
        })?;
    let body = output[..start].to_vec();
    if body.len() > max_bytes {
        return Err("the Web Embed response exceeded its payload limit".into());
    }
    let tail = &output[start + marker.len()..];
    let status_end = tail
        .iter()
        .position(|byte| *byte == b':')
        .ok_or_else(|| "the Web Embed metadata response had no HTTP status".to_string())?;
    let status = std::str::from_utf8(&tail[..status_end])
        .ok()
        .and_then(|text| text.parse::<u32>().ok())
        .ok_or_else(|| "the Web Embed metadata response had an invalid HTTP status".to_string())?;
    let header_json = tail
        .get(status_end + 1..)
        .ok_or_else(|| "the Web Embed metadata response had no headers".to_string())?;
    let value: Value = serde_json::from_slice(header_json)
        .map_err(|_| "the Web Embed metadata response headers could not be read".to_string())?;
    let object = value
        .as_object()
        .ok_or_else(|| "the Web Embed metadata response headers were invalid".to_string())?;
    let mut headers = BTreeMap::new();
    for (name, values) in object {
        let list = values
            .as_array()
            .ok_or_else(|| "the Web Embed metadata response headers were invalid".to_string())?;
        let mut clean = Vec::new();
        for value in list {
            let Some(text) = value.as_str() else {
                return Err("the Web Embed metadata response headers were invalid".into());
            };
            if text.len() > 8192 || text.chars().any(|ch| ch == '\r' || ch == '\n') {
                return Err("the Web Embed metadata response headers were invalid".into());
            }
            clean.push(text.to_string());
        }
        headers.insert(name.to_ascii_lowercase(), clean);
    }
    Ok((status, headers, body))
}

fn response_header<'a>(headers: &'a BTreeMap<String, Vec<String>>, name: &str) -> Option<&'a str> {
    let values = headers.get(&name.to_ascii_lowercase())?;
    if values.len() != 1 {
        return None;
    }
    Some(values[0].as_str())
}

fn one_attempt(
    url: &Url,
    accept: &str,
    max_bytes: usize,
    deadline: Instant,
    token: &str,
) -> Result<(u32, BTreeMap<String, Vec<String>>, Vec<u8>), String> {
    let host = url
        .host_str()
        .ok_or_else(|| "the Web Embed URL has no host".to_string())?;
    let addresses = resolve_before(host, deadline)?;
    let mut last_error = String::new();
    for pinned in addresses {
        match curl_output(url, pinned, accept, max_bytes, deadline, token)
            .and_then(|output| parse_curl_response(&output, max_bytes))
        {
            Ok(response) => return Ok(response),
            Err(error) => last_error = error,
        }
    }
    Err(if last_error.is_empty() {
        "the Web Embed metadata request failed".into()
    } else {
        last_error
    })
}

fn redirect_target(current: &Url, location: &str) -> Result<Url, String> {
    if location.is_empty() || location.contains('\\') || location.chars().any(char::is_control) {
        return Err("the Web Embed metadata redirect target is invalid".into());
    }
    let next = current
        .join(location)
        .map_err(|_| "the Web Embed metadata redirect target is invalid".to_string())?;
    let mut next = validate_public_url(next.as_str())?;
    if next.origin() != current.origin() {
        return Err("the Web Embed redirect changed origin".into());
    }
    next.set_fragment(None);
    Ok(next)
}

/// GETs a validated public HTTPS URL, manually following at most four HTTPS
/// redirects. Every redirect target is independently validated and resolved.
pub fn get(
    initial_url: &str,
    accept: &str,
    max_bytes: usize,
) -> Result<PublicHttpResponse, String> {
    request(initial_url, accept, max_bytes, "")
}

pub fn github(path: &str, accept: &str, cap: usize, token: &str) -> Result<PublicHttpResponse, String> {
    if !path.starts_with('/') || token.chars().any(char::is_control) {
        return Err("Invalid GitHub API request.".into());
    }
    request(&format!("https://api.github.com{path}"), accept, cap, token)
}

fn request(initial_url: &str, accept: &str, max_bytes: usize, token: &str) -> Result<PublicHttpResponse, String> {
    let deadline = Instant::now() + REQUEST_BUDGET;
    let mut current = validate_public_url(initial_url)?;
    current.set_fragment(None);
    let mut visited = BTreeSet::new();
    for redirects in 0..=MAX_REDIRECTS {
        if !visited.insert(current.as_str().to_string()) {
            return Err("the Web Embed metadata redirect looped".into());
        }
        let (status, headers, body) = one_attempt(&current, accept, max_bytes, deadline, token)?;
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if redirects == MAX_REDIRECTS {
                return Err("the Web Embed metadata redirected too many times".into());
            }
            let location = response_header(&headers, "location").ok_or_else(|| {
                "the Web Embed metadata redirect had no valid location".to_string()
            })?;
            current = redirect_target(&current, location)?;
            continue;
        }
        return Ok(PublicHttpResponse {
            status,
            headers,
            body,
            effective_url: current.as_str().to_string(),
        });
    }
    Err("the Web Embed metadata redirected too many times".into())
}

pub fn header<'a>(headers: &'a BTreeMap<String, Vec<String>>, name: &str) -> Option<&'a str> {
    response_header(headers, name)
}

fn image_mime(content_type: &str, body: &[u8]) -> Result<String, String> {
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let valid = match mime.as_str() {
        "image/png" => body.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"),
        // X's image CDN sometimes pads JPEG avatars with spaces after the end marker.
        "image/jpeg" => body.starts_with(b"\xff\xd8\xff") && body.trim_ascii_end().ends_with(b"\xff\xd9"),
        "image/webp" => body.starts_with(b"RIFF") && body.get(8..15) == Some(b"WEBPVP8"),
        _ => false,
    };
    if !valid {
        return Err("the Web Embed image is not a supported raster image".into());
    }
    Ok(mime)
}

pub fn image(url: &str) -> Result<(String, Vec<u8>), String> {
    let response = get(url, "image/png,image/jpeg,image/webp", MAX_IMAGE_BYTES)?;
    if response.status != 200 {
        return Err(format!(
            "the Web Embed image returned HTTP {}",
            response.status
        ));
    }
    let mime = image_mime(
        header(&response.headers, "content-type").unwrap_or_default(),
        &response.body,
    )?;
    Ok((mime, response.body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_local_and_credential_destinations() {
        for url in [
            "http://example.com/",
            "https://localhost/",
            "https://test.local/",
            "https://intranet/",
            "https://127.0.0.1/",
            "https://10.0.0.4/",
            "https://[::1]/",
            "https://user:pw@example.com/",
            "https://example.com:444/",
        ] {
            assert!(validate_public_url(url).is_err(), "accepted {url}");
        }
        assert!(validate_public_url("https://example.com/path?q=1#fragment").is_ok());
    }

    #[test]
    fn special_ip_ranges_are_not_public() {
        for ip in [
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.1.1",
            "100.64.0.1",
            "192.0.2.1",
            "198.51.100.1",
            "203.0.113.1",
        ] {
            assert!(!ipv4_public(ip.parse().unwrap()), "accepted {ip}");
        }
        assert!(ipv4_public("8.8.8.8".parse().unwrap()));
        for ip in [
            "::ffff:127.0.0.1",
            "64:ff9b::a00:1",
            "fc00::42",
            "2002:7f00:1::",
            "2001:db8::1",
        ] {
            assert!(!ipv6_public(ip.parse().unwrap()), "accepted {ip}");
        }
        assert!(ipv6_public("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn redirects_cannot_leave_the_original_site_or_bypass_url_validation() {
        let page = validate_public_url("https://example.com/a/b").unwrap();
        assert_eq!(
            redirect_target(&page, "../new#frag").unwrap().as_str(),
            "https://example.com/new"
        );
        for location in [
            "//cdn.example.com/image",
            "https://127.1",
            "//[::1]",
            "//user@example.com",
            "http://example.com",
            "\\\\localhost",
        ] {
            assert!(
                redirect_target(&page, location).is_err(),
                "accepted {location}"
            );
        }
    }

    #[test]
    fn rejects_oversized_and_incomplete_transfers_and_mislabeled_images() {
        let response = b"abc\x1eBLOBUI_CURL_META:200:\r\n{\"content-type\":[\"text/html\"]}";
        assert!(parse_curl_response(response, 2).is_err());
        assert!(parse_curl_response(&response[..20], 100).is_err());
        assert_eq!(parse_curl_response(response, 3).unwrap().2, b"abc");
        assert!(image_mime("image/png", b"<svg></svg>").is_err());
        assert!(image_mime("image/svg+xml", b"<svg></svg>").is_err());
        assert!(image_mime("image/jpeg", b"\xff\xd8\xff").is_err());
        assert_eq!(image_mime("image/jpeg", b"\xff\xd8\xff\xd9   ").unwrap(), "image/jpeg");
        assert!(image_mime("image/jpeg", b"\xff\xd8\xff\xd9<script> ").is_err());
        assert_eq!(
            image_mime("image/webp", b"RIFF....WEBPVP8L").unwrap(),
            "image/webp"
        );
    }
}
