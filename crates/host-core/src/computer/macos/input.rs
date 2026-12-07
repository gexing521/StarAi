//! macOS keyboard, pointer, and clipboard-backed text synthesis helpers.
//!
//! Extracted from `macos/mod.rs` so input primitives, key-chord validation, and
//! CJK/multiline paste handling stay cohesive and independently testable.

use std::ffi::{c_char, c_void, CStr};
use std::thread;
use std::time::Duration;

use super::ffi::*;
use crate::computer::backend::DesktopError;
use crate::computer::motion::{
    plan_human_drag, plan_human_move, CLICK_HOLD_MS, DOUBLE_CLICK_GAP_MS, DRAG_HOLD_BEFORE_MOVE_MS,
    SETTLE_BEFORE_CLICK_MS, SETTLE_BEFORE_RELEASE_MS, SETTLE_BEFORE_SCROLL_MS,
};
use crate::computer::windows_logic::should_use_clipboard_paste;

/// Brief dwell after hovering so menus and tooltips have time to surface.
const HOVER_DWELL_MS: u64 = 45;
/// Pause after `Cmd+V` before restoring the user's previous pasteboard text.
const PASTE_SETTLE_MS: u64 = 110;

/// Modifier bits as `CGEventFlags`.
pub(super) const FLAG_SHIFT: u64 = 0x0002_0000;
pub(super) const FLAG_CONTROL: u64 = 0x0004_0000;
pub(super) const FLAG_OPTION: u64 = 0x0008_0000;
pub(super) const FLAG_COMMAND: u64 = 0x0010_0000;

/// Map a normalized chord like `cmd+a`, `shift+tab`, or `f5` onto macOS
/// `CGEventFlags` and a Carbon virtual key code.
///
/// Destructive OS-level shortcuts (`ctrl+cmd+q` screen lock, `cmd+opt+esc`
/// Force Quit) and unknown keys are refused.
pub(super) fn parse_chord(chord: &str) -> Option<(u64, u16)> {
    let mut flags = 0u64;
    let mut key: Option<u16> = None;
    for part in chord.split('+') {
        let token = part.trim().to_ascii_lowercase();
        match token.as_str() {
            "" => return None,
            "cmd" | "command" | "meta" => flags |= FLAG_COMMAND,
            "shift" => flags |= FLAG_SHIFT,
            "alt" | "option" | "opt" => flags |= FLAG_OPTION,
            "ctrl" | "control" => flags |= FLAG_CONTROL,
            other => {
                if key.is_some() {
                    return None;
                }
                key = virtual_key(other);
                key?;
            }
        }
    }
    let key = key?;
    // Refuse screen lock (`Ctrl+Cmd+Q`) and Force Quit dialog (`Cmd+Option+Esc`).
    if (flags & (FLAG_CONTROL | FLAG_COMMAND)) == (FLAG_CONTROL | FLAG_COMMAND) && key == 12 {
        return None;
    }
    if (flags & (FLAG_COMMAND | FLAG_OPTION)) == (FLAG_COMMAND | FLAG_OPTION) && key == 53 {
        return None;
    }
    Some((flags, key))
}

pub(super) fn virtual_key(name: &str) -> Option<u16> {
    let code = match name {
        "a" => 0,
        "b" => 11,
        "c" => 8,
        "d" => 2,
        "e" => 14,
        "f" => 3,
        "g" => 5,
        "h" => 4,
        "i" => 34,
        "j" => 38,
        "k" => 40,
        "l" => 37,
        "m" => 46,
        "n" => 45,
        "o" => 31,
        "p" => 35,
        "q" => 12,
        "r" => 15,
        "s" => 1,
        "t" => 17,
        "u" => 32,
        "v" => 9,
        "w" => 13,
        "x" => 7,
        "y" => 16,
        "z" => 6,
        "0" => 29,
        "1" => 18,
        "2" => 19,
        "3" => 20,
        "4" => 21,
        "5" => 23,
        "6" => 22,
        "7" => 26,
        "8" => 28,
        "9" => 25,
        "return" | "enter" => 36,
        "tab" => 48,
        "space" => 49,
        "delete" | "backspace" => 51,
        "forward_delete" | "forwarddelete" | "del" => 117,
        "escape" | "esc" => 53,
        "left" => 123,
        "right" => 124,
        "down" => 125,
        "up" => 126,
        "home" => 115,
        "end" => 119,
        "pageup" | "page_up" | "pgup" => 116,
        "pagedown" | "page_down" | "pgdn" => 121,
        "f1" => 122,
        "f2" => 120,
        "f3" => 99,
        "f4" => 118,
        "f5" => 96,
        "f6" => 97,
        "f7" => 98,
        "f8" => 100,
        "f9" => 101,
        "f10" => 109,
        "f11" => 103,
        "f12" => 111,
        "equal" | "plus" | "=" => 24,
        "minus" | "-" => 27,
        "bracketright" | "]" => 30,
        "bracketleft" | "[" => 33,
        "semicolon" | ";" => 41,
        "comma" | "," => 43,
        "slash" | "/" => 44,
        "period" | "." => 47,
        _ => return None,
    };
    Some(code)
}

/// Post key chords to the granted process so events never leak into another app.
pub(super) fn press_keys(pid: i32, chords: &[String]) -> Result<(), DesktopError> {
    for chord in chords {
        let (flags, key) = parse_chord(chord).ok_or(DesktopError::NotActionable)?;
        for down in [1u8, 0u8] {
            // SAFETY: a null source uses a private event source; released immediately below.
            let event = unsafe { CGEventCreateKeyboardEvent(std::ptr::null(), key, down) };
            if event.is_null() {
                return Err(DesktopError::Failed("key event".into()));
            }
            unsafe {
                CGEventSetFlags(event, flags);
                CGEventPostToPid(pid, event);
                CFRelease(event);
            }
        }
    }
    Ok(())
}

fn current_cursor_pos() -> Option<(f64, f64)> {
    unsafe {
        let event = CGEventCreate(std::ptr::null());
        if event.is_null() {
            return None;
        }
        let loc = CGEventGetLocation(event);
        CFRelease(event);
        if loc.x.is_finite() && loc.y.is_finite() {
            Some((loc.x, loc.y))
        } else {
            None
        }
    }
}

pub(super) fn move_cursor_human(x: f64, y: f64) {
    let waypoints = match current_cursor_pos() {
        Some(start) => plan_human_move(start, (x, y)),
        None => vec![crate::computer::motion::MouseWaypoint { x, y, delay_ms: 0 }],
    };
    unsafe {
        for wp in waypoints {
            let moved = CGEventCreateMouseEvent(
                std::ptr::null(),
                kCGEventMouseMoved,
                CGPoint { x: wp.x, y: wp.y },
                kCGMouseButtonLeft,
            );
            if !moved.is_null() {
                CGEventPost(kCGHIDEventTap, moved);
                CFRelease(moved);
            }
            if wp.delay_ms > 0 {
                thread::sleep(Duration::from_millis(wp.delay_ms));
            }
        }
    }
}

pub(super) fn hover_point(x: f64, y: f64) {
    move_cursor_human(x, y);
    thread::sleep(Duration::from_millis(HOVER_DWELL_MS));
}

pub(super) fn click_point(x: f64, y: f64, right: bool, clicks: i64) -> Result<(), DesktopError> {
    move_cursor_human(x, y);
    thread::sleep(Duration::from_millis(SETTLE_BEFORE_CLICK_MS));
    let pt = CGPoint { x, y };
    let (down_type, up_type, button) = if right {
        (
            kCGEventRightMouseDown,
            kCGEventRightMouseUp,
            kCGMouseButtonRight,
        )
    } else {
        (
            kCGEventLeftMouseDown,
            kCGEventLeftMouseUp,
            kCGMouseButtonLeft,
        )
    };
    let count = if right { 1 } else { clicks.clamp(1, 3) };
    unsafe {
        for state in 1..=count {
            if state > 1 {
                thread::sleep(Duration::from_millis(DOUBLE_CLICK_GAP_MS));
            }
            let down = CGEventCreateMouseEvent(std::ptr::null(), down_type, pt, button);
            let up = CGEventCreateMouseEvent(std::ptr::null(), up_type, pt, button);
            if down.is_null() || up.is_null() {
                if !down.is_null() {
                    CFRelease(down);
                }
                if !up.is_null() {
                    CFRelease(up);
                }
                return Err(DesktopError::Failed("mouse event".into()));
            }
            CGEventSetIntegerValueField(down, kCGMouseEventClickState, state);
            CGEventSetIntegerValueField(up, kCGMouseEventClickState, state);
            CGEventPost(kCGHIDEventTap, down);
            CFRelease(down);
            thread::sleep(Duration::from_millis(CLICK_HOLD_MS));
            CGEventPost(kCGHIDEventTap, up);
            CFRelease(up);
        }
    }
    Ok(())
}

pub(super) fn drag_points(x1: f64, y1: f64, x2: f64, y2: f64) -> Result<(), DesktopError> {
    move_cursor_human(x1, y1);
    thread::sleep(Duration::from_millis(SETTLE_BEFORE_CLICK_MS));
    unsafe {
        let start = CGPoint { x: x1, y: y1 };
        let down = CGEventCreateMouseEvent(
            std::ptr::null(),
            kCGEventLeftMouseDown,
            start,
            kCGMouseButtonLeft,
        );
        if down.is_null() {
            return Err(DesktopError::Failed("drag down event".into()));
        }
        CGEventPost(kCGHIDEventTap, down);
        CFRelease(down);
        thread::sleep(Duration::from_millis(DRAG_HOLD_BEFORE_MOVE_MS));

        for wp in plan_human_drag((x1, y1), (x2, y2)) {
            let drag = CGEventCreateMouseEvent(
                std::ptr::null(),
                kCGEventLeftMouseDragged,
                CGPoint { x: wp.x, y: wp.y },
                kCGMouseButtonLeft,
            );
            if !drag.is_null() {
                CGEventPost(kCGHIDEventTap, drag);
                CFRelease(drag);
            }
            if wp.delay_ms > 0 {
                thread::sleep(Duration::from_millis(wp.delay_ms));
            }
        }

        thread::sleep(Duration::from_millis(SETTLE_BEFORE_RELEASE_MS));
        let end = CGPoint { x: x2, y: y2 };
        let up = CGEventCreateMouseEvent(
            std::ptr::null(),
            kCGEventLeftMouseUp,
            end,
            kCGMouseButtonLeft,
        );
        if up.is_null() {
            return Err(DesktopError::Failed("drag up event".into()));
        }
        CGEventPost(kCGHIDEventTap, up);
        CFRelease(up);
    }
    Ok(())
}

pub(super) fn scroll_at_point(x: f64, y: f64, dx: f64, dy: f64) -> Result<(), DesktopError> {
    move_cursor_human(x, y);
    thread::sleep(Duration::from_millis(SETTLE_BEFORE_SCROLL_MS));
    unsafe {
        let event = CGEventCreateScrollWheelEvent(
            std::ptr::null(),
            kCGScrollEventUnitPixel,
            2,
            (-dy).round() as i32,
            (-dx).round() as i32,
        );
        if event.is_null() {
            return Err(DesktopError::Failed("scroll event".into()));
        }
        CGEventPost(kCGHIDEventTap, event);
        CFRelease(event);
    }
    Ok(())
}

pub(super) fn type_unicode_text(text: &str) -> Result<(), DesktopError> {
    let units: Vec<u16> = text.encode_utf16().collect();
    for chunk in units.chunks(20) {
        unsafe {
            let down = CGEventCreateKeyboardEvent(std::ptr::null(), 0, 1);
            let up = CGEventCreateKeyboardEvent(std::ptr::null(), 0, 0);
            if down.is_null() || up.is_null() {
                if !down.is_null() {
                    CFRelease(down);
                }
                if !up.is_null() {
                    CFRelease(up);
                }
                return Err(DesktopError::Failed("unicode key event".into()));
            }
            CGEventKeyboardSetUnicodeString(down, chunk.len(), chunk.as_ptr());
            CGEventKeyboardSetUnicodeString(up, chunk.len(), chunk.as_ptr());
            CGEventPost(kCGHIDEventTap, down);
            CGEventPost(kCGHIDEventTap, up);
            CFRelease(down);
            CFRelease(up);
        }
    }
    Ok(())
}

/// Type text reliably into macOS apps: CJK, multiline, and longer strings go
/// through a save -> `NSPasteboard` -> `Cmd+V` -> restore cycle so IMEs and
/// Electron/WeChat/Feishu rich editors never drop characters.
pub(super) fn type_text_reliable(pid: i32, text: &str) -> Result<(), DesktopError> {
    if text.is_empty() {
        return Ok(());
    }
    if should_use_clipboard_paste(text) {
        let previous = read_pasteboard_text();
        if write_pasteboard_text(text) {
            thread::sleep(Duration::from_millis(25));
            let pasted = press_keys(pid, &["cmd+v".into()]);
            thread::sleep(Duration::from_millis(PASTE_SETTLE_MS));
            if let Some(prev) = previous {
                let _ = write_pasteboard_text(&prev);
            }
            if pasted.is_ok() {
                return Ok(());
            }
        }
    }
    type_unicode_text(text)
}

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_autoreleasePoolPush() -> *mut c_void;
    fn objc_autoreleasePoolPop(pool: *mut c_void);
    fn objc_msgSend();
}

#[link(name = "AppKit", kind = "framework")]
extern "C" {}

struct PasteboardPool(*mut c_void);

impl PasteboardPool {
    fn new() -> Self {
        Self(unsafe { objc_autoreleasePoolPush() })
    }
}

impl Drop for PasteboardPool {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { objc_autoreleasePoolPop(self.0) };
        }
    }
}

unsafe fn nsstring_from_str(text: &str) -> *mut c_void {
    let cls = objc_getClass(c"NSString".as_ptr());
    if cls.is_null() {
        return std::ptr::null_mut();
    }
    let alloc: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
        std::mem::transmute(objc_msgSend as *const ());
    let init: unsafe extern "C" fn(
        *mut c_void,
        *mut c_void,
        *const u8,
        usize,
        usize,
    ) -> *mut c_void = std::mem::transmute(objc_msgSend as *const ());
    let autorelease: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
        std::mem::transmute(objc_msgSend as *const ());
    let obj = alloc(cls, sel_registerName(c"alloc".as_ptr()));
    if obj.is_null() {
        return std::ptr::null_mut();
    }
    // NSUTF8StringEncoding = 4
    let initialized = init(
        obj,
        sel_registerName(c"initWithBytes:length:encoding:".as_ptr()),
        text.as_ptr(),
        text.len(),
        4,
    );
    if initialized.is_null() {
        return std::ptr::null_mut();
    }
    autorelease(initialized, sel_registerName(c"autorelease".as_ptr()))
}

fn read_pasteboard_text() -> Option<String> {
    let _pool = PasteboardPool::new();
    unsafe {
        let pb_cls = objc_getClass(c"NSPasteboard".as_ptr());
        if pb_cls.is_null() {
            return None;
        }
        let get_pb: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        let pb = get_pb(pb_cls, sel_registerName(c"generalPasteboard".as_ptr()));
        if pb.is_null() {
            return None;
        }
        let type_str = nsstring_from_str("public.utf8-plain-text");
        if type_str.is_null() {
            return None;
        }
        let str_for_type: unsafe extern "C" fn(
            *mut c_void,
            *mut c_void,
            *mut c_void,
        ) -> *mut c_void = std::mem::transmute(objc_msgSend as *const ());
        let ns_text = str_for_type(pb, sel_registerName(c"stringForType:".as_ptr()), type_str);
        if ns_text.is_null() {
            return None;
        }
        let utf8: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *const c_char =
            std::mem::transmute(objc_msgSend as *const ());
        let ptr = utf8(ns_text, sel_registerName(c"UTF8String".as_ptr()));
        if ptr.is_null() {
            return None;
        }
        CStr::from_ptr(ptr).to_str().ok().map(str::to_string)
    }
}

fn write_pasteboard_text(text: &str) -> bool {
    let _pool = PasteboardPool::new();
    unsafe {
        let pb_cls = objc_getClass(c"NSPasteboard".as_ptr());
        if pb_cls.is_null() {
            return false;
        }
        let get_pb: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        let pb = get_pb(pb_cls, sel_registerName(c"generalPasteboard".as_ptr()));
        if pb.is_null() {
            return false;
        }
        let clear: unsafe extern "C" fn(*mut c_void, *mut c_void) -> isize =
            std::mem::transmute(objc_msgSend as *const ());
        let _ = clear(pb, sel_registerName(c"clearContents".as_ptr()));
        let ns_text = nsstring_from_str(text);
        let type_str = nsstring_from_str("public.utf8-plain-text");
        if ns_text.is_null() || type_str.is_null() {
            return false;
        }
        let set_str: unsafe extern "C" fn(
            *mut c_void,
            *mut c_void,
            *mut c_void,
            *mut c_void,
        ) -> i8 = std::mem::transmute(objc_msgSend as *const ());
        set_str(
            pb,
            sel_registerName(c"setString:forType:".as_ptr()),
            ns_text,
            type_str,
        ) != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_chords_cover_navigation_function_and_symbol_keys_and_block_system_lock() {
        assert_eq!(parse_chord("cmd+a"), Some((FLAG_COMMAND, 0)));
        assert_eq!(parse_chord("Shift+Tab"), Some((FLAG_SHIFT, 48)));
        assert_eq!(parse_chord("escape"), Some((0, 53)));
        assert_eq!(parse_chord("f5"), Some((0, 96)));
        assert_eq!(parse_chord("f12"), Some((0, 111)));
        assert_eq!(parse_chord("home"), Some((0, 115)));
        assert_eq!(parse_chord("end"), Some((0, 119)));
        assert_eq!(parse_chord("pageup"), Some((0, 116)));
        assert_eq!(parse_chord("pagedown"), Some((0, 121)));
        assert_eq!(parse_chord("forward_delete"), Some((0, 117)));
        assert_eq!(parse_chord("cmd+minus"), Some((FLAG_COMMAND, 27)));
        assert_eq!(parse_chord("cmd+="), Some((FLAG_COMMAND, 24)));
        assert_eq!(parse_chord("cmd+["), Some((FLAG_COMMAND, 33)));
        for forbidden in [
            "",
            "cmd",
            "cmd+",
            "cmd+a+b",
            "f13",
            "eject",
            "power",
            "ctrl+cmd+q",
            "cmd+opt+esc",
        ] {
            assert!(parse_chord(forbidden).is_none(), "accepted {forbidden}");
        }
    }
}
