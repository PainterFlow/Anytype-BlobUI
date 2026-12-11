//! Read opt-in JSON without creating a DOM or executing page scripts.
use html5ever::tokenizer::{
    states::RawKind, BufferQueue, CharacterTokens, EndTag, StartTag, TagToken, Token, TokenSink,
    TokenSinkResult, Tokenizer,
};
use std::cell::{Cell, RefCell};

#[derive(Default)]
struct MetadataSink {
    script: RefCell<Option<String>>,
    reading: Cell<bool>,
    invalid: Cell<bool>,
    template_depth: Cell<usize>,
}

impl TokenSink for MetadataSink {
    type Handle = ();

    fn process_token(&self, token: Token, _: u64) -> TokenSinkResult<()> {
        match token {
            TagToken(tag) if tag.kind == StartTag => match tag.name.as_ref() {
                "script" => {
                    let attr = |name: &str| {
                        tag.attrs
                            .iter()
                            .find(|a| a.name.local.as_ref() == name)
                            .map(|a| a.value.as_ref())
                    };
                    if self.template_depth.get() == 0 && attr("data-blobui-embed").is_some() {
                        let mime = attr("type").unwrap_or_default().trim().to_ascii_lowercase();
                        if !matches!(
                            mime.as_str(),
                            "application/json" | "application/vnd.blobui.embed+json"
                        ) || tag.had_duplicate_attributes
                            || attr("src").is_some()
                            || self.script.borrow().is_some()
                        {
                            self.invalid.set(true);
                        } else {
                            self.script.replace(Some(String::new()));
                            self.reading.set(true);
                        }
                    }
                    return TokenSinkResult::RawData(RawKind::ScriptData);
                }
                "template" => self.template_depth.set(self.template_depth.get() + 1),
                "title" | "textarea" => return TokenSinkResult::RawData(RawKind::Rcdata),
                "style" | "iframe" | "noscript" | "noembed" | "noframes" | "xmp" => {
                    return TokenSinkResult::RawData(RawKind::Rawtext)
                }
                "plaintext" => return TokenSinkResult::Plaintext,
                _ => {}
            },
            TagToken(tag) if tag.kind == EndTag => match tag.name.as_ref() {
                "script" => self.reading.set(false),
                "template" => self
                    .template_depth
                    .set(self.template_depth.get().saturating_sub(1)),
                _ => {}
            },
            CharacterTokens(text) if self.reading.get() => {
                if let Some(script) = self.script.borrow_mut().as_mut() {
                    script.push_str(&text);
                }
            }
            _ => {}
        }
        TokenSinkResult::Continue
    }
}

pub fn metadata_script(html: &str) -> Result<String, String> {
    let input = BufferQueue::default();
    input.push_back(html.into());
    let tokenizer = Tokenizer::new(MetadataSink::default(), Default::default());
    let _ = tokenizer.feed(&input);
    tokenizer.end();
    if tokenizer.sink.invalid.get() || tokenizer.sink.reading.get() {
        return Err("expected one complete, inline BlobUI JSON metadata script".into());
    }
    tokenizer
        .sink
        .script
        .into_inner()
        .ok_or_else(|| "the page has no BlobUI metadata script".into())
}

pub fn decode_entities(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(index) = rest.find('&') {
        output.push_str(&rest[..index]);
        rest = &rest[index..];
        let Some(end) = rest.as_bytes().iter().take(13).position(|ch| *ch == b';') else {
            output.push('&');
            rest = &rest[1..];
            continue;
        };
        let entity = &rest[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" | "#39" => Some('\''),
            "nbsp" => Some(' '),
            _ => {
                let numeric = entity
                    .strip_prefix("#x")
                    .or_else(|| entity.strip_prefix("#X"))
                    .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                    .or_else(|| {
                        entity
                            .strip_prefix('#')
                            .and_then(|decimal| decimal.parse::<u32>().ok())
                    });
                numeric
                    .and_then(char::from_u32)
                    .filter(|ch| !ch.is_control() || *ch == '\n')
            }
        };
        if let Some(ch) = decoded {
            output.push(ch);
        } else {
            output.push_str(&rest[..=end]);
        }
        rest = &rest[end + 1..];
    }
    output.push_str(rest);
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_common_and_numeric_entities() {
        assert_eq!(
            decode_entities("A &amp; B &lt;x&gt; &#x1f44d; &#39;"),
            "A & B <x> 👍 '"
        );
    }

    #[test]
    fn accepts_only_explicit_inline_metadata() {
        let script =
            r#"<SCRIPT type="application/json" data-blobui-embed>{"title":"A > B"}</SCRIPT>"#;
        assert_eq!(metadata_script(script).unwrap(), r#"{"title":"A > B"}"#);
        for page in [
            format!("<!--{script}-->"),
            format!("<template>{script}</template>"),
            format!("<textarea>{script}</textarea>"),
            format!("<div title='{script}'></div>"),
            format!("{script}{script}"),
            script.replace("</SCRIPT>", ""),
            script.replace("type=", "src='x' type="),
            script.replace("application/json", "text/javascript"),
        ] {
            assert!(metadata_script(&page).is_err(), "accepted {page}");
        }
    }
}
