use super::{get_shortcuts, KeyGate, CAPTURE_ACTIVE, Ordering};
use core_foundation::runloop::CFRunLoop;
use core_graphics::event::{
    CallbackResult, CGEventFlags, CGEventTap, CGEventTapLocation, CGEventTapOptions,
    CGEventTapPlacement, CGEventType, EventField, KeyCode,
};
use objc2_app_kit::NSWorkspace;
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::OnceLock;
use tauri::{Emitter, Manager};

static SHORTCUT_ACTIONS: OnceLock<SyncSender<ShortcutAction>> = OnceLock::new();
thread_local! {
    static NUMPAD_GATE: std::cell::RefCell<KeyGate> = std::cell::RefCell::new(KeyGate::default());
    static REBUILD_GATE: std::cell::RefCell<KeyGate> = std::cell::RefCell::new(KeyGate::default());
    static CATALOG_GATE: std::cell::RefCell<KeyGate> = std::cell::RefCell::new(KeyGate::default());
    static GLASS_CATALOG_GATE: std::cell::RefCell<KeyGate> = std::cell::RefCell::new(KeyGate::default());
}

#[derive(Clone, Copy)]
enum ShortcutAction {
    OpenSettings,
    RebuildCustomCss,
    OpenComponentCatalog,
    OpenLiquidGlassCatalog,
}

fn keycode(code: &str) -> Option<u16> {
    if let Some(letter) = code.strip_prefix("Key") {
        return Some(match letter {
            "A" => KeyCode::ANSI_A, "B" => KeyCode::ANSI_B, "C" => KeyCode::ANSI_C,
            "D" => KeyCode::ANSI_D, "E" => KeyCode::ANSI_E, "F" => KeyCode::ANSI_F,
            "G" => KeyCode::ANSI_G, "H" => KeyCode::ANSI_H, "I" => KeyCode::ANSI_I,
            "J" => KeyCode::ANSI_J, "K" => KeyCode::ANSI_K, "L" => KeyCode::ANSI_L,
            "M" => KeyCode::ANSI_M, "N" => KeyCode::ANSI_N, "O" => KeyCode::ANSI_O,
            "P" => KeyCode::ANSI_P, "Q" => KeyCode::ANSI_Q, "R" => KeyCode::ANSI_R,
            "S" => KeyCode::ANSI_S, "T" => KeyCode::ANSI_T, "U" => KeyCode::ANSI_U,
            "V" => KeyCode::ANSI_V, "W" => KeyCode::ANSI_W, "X" => KeyCode::ANSI_X,
            "Y" => KeyCode::ANSI_Y, "Z" => KeyCode::ANSI_Z,
            _ => return None,
        });
    }
    if let Some(digit) = code.strip_prefix("Digit") {
        return Some(match digit {
            "1" => KeyCode::ANSI_1, "2" => KeyCode::ANSI_2, "3" => KeyCode::ANSI_3,
            "4" => KeyCode::ANSI_4, "5" => KeyCode::ANSI_5, "6" => KeyCode::ANSI_6,
            "7" => KeyCode::ANSI_7, "8" => KeyCode::ANSI_8, "9" => KeyCode::ANSI_9,
            "0" => KeyCode::ANSI_0,
            _ => return None,
        });
    }
    if let Some(number) = code.strip_prefix('F') {
        return Some(match number.parse::<u8>().ok()? {
            1 => KeyCode::F1, 2 => KeyCode::F2, 3 => KeyCode::F3, 4 => KeyCode::F4,
            5 => KeyCode::F5, 6 => KeyCode::F6, 7 => KeyCode::F7, 8 => KeyCode::F8,
            9 => KeyCode::F9, 10 => KeyCode::F10, 11 => KeyCode::F11, 12 => KeyCode::F12,
            _ => return None,
        });
    }
    Some(match code {
        "Numpad0" => KeyCode::ANSI_KEYPAD_0,
        "Numpad1" => KeyCode::ANSI_KEYPAD_1,
        "Numpad2" => KeyCode::ANSI_KEYPAD_2,
        "Numpad3" => KeyCode::ANSI_KEYPAD_3,
        "Numpad4" => KeyCode::ANSI_KEYPAD_4,
        "Numpad5" => KeyCode::ANSI_KEYPAD_5,
        "Numpad6" => KeyCode::ANSI_KEYPAD_6,
        "Numpad7" => KeyCode::ANSI_KEYPAD_7,
        "Numpad8" => KeyCode::ANSI_KEYPAD_8,
        "Numpad9" => KeyCode::ANSI_KEYPAD_9,
        "NumpadDecimal" => KeyCode::ANSI_KEYPAD_DECIMAL,
        "NumpadAdd" => KeyCode::ANSI_KEYPAD_PLUS,
        "NumpadSubtract" => KeyCode::ANSI_KEYPAD_MINUS,
        "NumpadMultiply" => KeyCode::ANSI_KEYPAD_MULTIPLY,
        "NumpadDivide" => KeyCode::ANSI_KEYPAD_DIVIDE,
        "Space" => KeyCode::SPACE,
        "Enter" => KeyCode::RETURN,
        "Escape" => KeyCode::ESCAPE,
        "Tab" => KeyCode::TAB,
        "Backspace" => KeyCode::DELETE,
        "Delete" => KeyCode::FORWARD_DELETE,
        "Insert" => KeyCode::HELP,
        "Home" => KeyCode::HOME,
        "End" => KeyCode::END,
        "PageUp" => KeyCode::PAGE_UP,
        "PageDown" => KeyCode::PAGE_DOWN,
        "ArrowUp" => KeyCode::UP_ARROW,
        "ArrowDown" => KeyCode::DOWN_ARROW,
        "ArrowLeft" => KeyCode::LEFT_ARROW,
        "ArrowRight" => KeyCode::RIGHT_ARROW,
        "Minus" => KeyCode::ANSI_MINUS,
        "Equal" => KeyCode::ANSI_EQUAL,
        "BracketLeft" => KeyCode::ANSI_LEFT_BRACKET,
        "BracketRight" => KeyCode::ANSI_RIGHT_BRACKET,
        "Backslash" => KeyCode::ANSI_BACKSLASH,
        "Semicolon" => KeyCode::ANSI_SEMICOLON,
        "Quote" => KeyCode::ANSI_QUOTE,
        "Backquote" => KeyCode::ANSI_GRAVE,
        "Comma" => KeyCode::ANSI_COMMA,
        "Period" => KeyCode::ANSI_PERIOD,
        "Slash" => KeyCode::ANSI_SLASH,
        _ => return None,
    })
}

fn modifiers_match(shortcut: &super::Shortcut, flags: CGEventFlags) -> bool {
    flags.contains(CGEventFlags::CGEventFlagControl) == shortcut.ctrl
        && flags.contains(CGEventFlags::CGEventFlagAlternate) == shortcut.alt
        && flags.contains(CGEventFlags::CGEventFlagShift) == shortcut.shift
        && flags.contains(CGEventFlags::CGEventFlagCommand) == shortcut.meta
}

fn bundle_identifier_at(app: &std::path::Path) -> Option<String> {
    let contents = std::fs::read_to_string(app.join("Contents/Info.plist")).ok()?;
    let pattern = regex::Regex::new(r"<key>CFBundleIdentifier</key>\s*<string>([^<]+)</string>").ok()?;
    let identifier = pattern.captures(&contents)?.get(1)?.as_str().trim();
    (!identifier.is_empty()).then(|| identifier.to_string())
}

fn anytype_bundle_identifiers() -> &'static [String] {
    static IDENTIFIERS: OnceLock<Vec<String>> = OnceLock::new();
    IDENTIFIERS.get_or_init(|| {
        let mut applications = vec![std::path::PathBuf::from("/Applications/Anytype.app")];
        if let Some(home) = std::env::var_os("HOME") {
            applications.push(std::path::PathBuf::from(home).join("Applications/Anytype.app"));
        }
        applications
            .iter()
            .filter_map(|application| bundle_identifier_at(application))
            .collect()
    })
}

fn is_anytype_application(identifier: Option<&str>, bundle_path: Option<&str>) -> bool {
    if bundle_path.is_some_and(|path| {
        std::path::Path::new(path)
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("Anytype.app"))
    }) {
        return true;
    }
    identifier.is_some_and(|identifier| {
        anytype_bundle_identifiers()
            .iter()
            .any(|known| known.eq_ignore_ascii_case(identifier))
    })
}

fn frontmost_process() -> Option<(i32, Option<String>, Option<String>)> {
    let application = NSWorkspace::sharedWorkspace().frontmostApplication()?;
    let identifier = application.bundleIdentifier().map(|identifier| identifier.to_string());
    let bundle_path = application
        .bundleURL()
        .and_then(|url| url.path())
        .map(|path| path.to_string());
    Some((application.processIdentifier(), identifier, bundle_path))
}

fn anytype_is_foreground() -> bool {
    frontmost_process().is_some_and(|(_, identifier, bundle_path)| {
        is_anytype_application(identifier.as_deref(), bundle_path.as_deref())
    })
}

fn settings_or_anytype_is_foreground() -> bool {
    frontmost_process().is_some_and(|(process, identifier, bundle_path)| {
        process == std::process::id() as i32
            || is_anytype_application(identifier.as_deref(), bundle_path.as_deref())
    })
}

fn settings_is_foreground() -> bool {
    frontmost_process().is_some_and(|(process, _, _)| process == std::process::id() as i32)
}

pub(super) fn start(app: tauri::AppHandle) -> Result<(), String> {
    let (action_sender, action_receiver) = sync_channel(1);
    SHORTCUT_ACTIONS
        .set(action_sender)
        .map_err(|_| "The keyboard listener is already running.")?;
    std::thread::Builder::new()
        .name("blobui-shortcut-actions".into())
        .spawn(move || {
            while let Ok(action) = action_receiver.recv() {
                match action {
                    ShortcutAction::OpenSettings => super::super::show_settings_window(&app),
                    ShortcutAction::RebuildCustomCss => {
                        let _ = app.emit("blobui-rebuild-custom-css", ());
                    }
                    ShortcutAction::OpenComponentCatalog => {
                        let result = if let Some(window) = app.get_webview_window("component-catalog") {
                            window.close().map_err(|error| error.to_string())
                        } else {
                            super::super::open_component_catalog_window(&app)
                        };
                        if let Err(error) = result {
                            eprintln!("Could not toggle the component catalog: {error}");
                        }
                    }
                    ShortcutAction::OpenLiquidGlassCatalog => {
                        let result = if let Some(window) = app.get_webview_window("liquid-glass-catalog") {
                            window.close().map_err(|error| error.to_string())
                        } else {
                            super::super::open_liquid_glass_catalog_window(&app)
                        };
                        if let Err(error) = result {
                            eprintln!("Could not toggle the Liquid Glass component catalog: {error}");
                        }
                    }
                }
            }
        })
        .map_err(|error| format!("Could not start the settings shortcut worker: {error}"))?;

    let (ready_sender, ready_receiver) = sync_channel(1);
    std::thread::Builder::new().name("blobui-anytype-keyboard".into()).spawn(move || {
        let ready_error_sender = ready_sender.clone();
        let installed = CGEventTap::with_enabled(
            CGEventTapLocation::Session,
            CGEventTapPlacement::HeadInsertEventTap,
            CGEventTapOptions::Default,
            vec![CGEventType::KeyDown, CGEventType::KeyUp],
            |_proxy, event_type, event| {
                if CAPTURE_ACTIVE.load(Ordering::Acquire) {
                    return CallbackResult::Keep;
                }
                if matches!(event_type, CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput) {
                    return CallbackResult::Keep;
                }
                let down = match event_type {
                    CGEventType::KeyDown => true,
                    CGEventType::KeyUp => false,
                    _ => return CallbackResult::Keep,
                };
                let key = u16::try_from(event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE)).unwrap_or(0);
                let flags = event.get_flags();
                let shortcuts = get_shortcuts();
                for shortcut in shortcuts.iter().filter(|shortcut| keycode(&shortcut.code) == Some(key)) {
                    let in_scope = match shortcut.action.as_str() {
                        "openSettings" => down && anytype_is_foreground(),
                        "rebuildCss" => down && settings_or_anytype_is_foreground(),
                        "openComponentCatalog" => down && settings_is_foreground() && super::developer_mode_active(),
                        "openLiquidGlassCatalog" => down && settings_is_foreground() && super::developer_mode_active(),
                        _ => false,
                    };
                    let matched = modifiers_match(shortcut, flags);
                    let action = match shortcut.action.as_str() {
                        "openSettings" => Some((ShortcutAction::OpenSettings, &NUMPAD_GATE)),
                        "rebuildCss" => Some((ShortcutAction::RebuildCustomCss, &REBUILD_GATE)),
                        "openComponentCatalog" => Some((ShortcutAction::OpenComponentCatalog, &CATALOG_GATE)),
                        "openLiquidGlassCatalog" => Some((ShortcutAction::OpenLiquidGlassCatalog, &GLASS_CATALOG_GATE)),
                        _ => None,
                    };
                    if let Some((action, gate)) = action {
                        let (consume, fire) = gate.with(|gate| gate.borrow_mut().handle(down, in_scope, matched));
                        if fire {
                            if let Some(sender) = SHORTCUT_ACTIONS.get() { let _ = sender.try_send(action); }
                        }
                        if consume { return CallbackResult::Drop; }
                    }
                }
                CallbackResult::Keep
            },
            || {
                let _ = ready_sender.send(Ok(()));
                CFRunLoop::run_current();
            },
        );
        if installed.is_err() {
            let _ = ready_error_sender.send(Err("The BlobUI keyboard shortcuts could not be enabled. Allow BlobUI Settings in macOS Accessibility and Input Monitoring settings, then reopen the app.".to_string()));
        }
    }).map_err(|error| format!("Could not start the Anytype keyboard listener: {error}"))?;
    ready_receiver
        .recv_timeout(std::time::Duration::from_secs(3))
        .map_err(|error| format!("The Anytype keyboard listener did not start: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_macos_virtual_keycodes_for_physical_letters_digits_and_numpad() {
        assert_eq!(keycode("KeyQ"), Some(KeyCode::ANSI_Q));
        assert_eq!(keycode("KeyR"), Some(KeyCode::ANSI_R));
        assert_eq!(keycode("Digit1"), Some(KeyCode::ANSI_1));
        assert_eq!(keycode("Numpad1"), Some(KeyCode::ANSI_KEYPAD_1));
        assert_eq!(keycode("F10"), Some(KeyCode::F10));
        assert_eq!(keycode("NotAKey"), None);
    }
}
