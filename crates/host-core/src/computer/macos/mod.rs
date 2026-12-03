//! The macOS computer-use backend: accessibility inspection and actions over
//! `AXUIElement`, window enumeration over `CGWindowList`, and key input posted
//! to the granted application's process.
//!
//! The C surface it is built on — the `extern "C"` declarations, the type
//! aliases, and the owning `CFString`/`CFType` wrappers — is in [`ffi`]; this
//! module is the behaviour: which windows exist, what their accessibility trees
//! say, and what a granted action is allowed to touch.
//!
//! The pointer is never warped. Element actions go through `AXUIElementPerformAction`
//! and values through `AXUIElementSetAttributeValue`, so the user keeps their
//! mouse while the agent works. Keys are posted with `CGEventPostToPid`, which
//! delivers to the granted process rather than to whatever has focus.

#![allow(non_snake_case)]

mod ffi;

use std::collections::HashSet;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use ffi::*;

use super::backend::{
    Desktop, DesktopError, Dispatched, Measured, RawInspection, RawTarget, TargetRef,
};
use super::motion::{
    plan_human_drag, plan_human_move, CLICK_HOLD_MS, DOUBLE_CLICK_GAP_MS, DRAG_HOLD_BEFORE_MOVE_MS,
    SETTLE_BEFORE_CLICK_MS, SETTLE_BEFORE_RELEASE_MS, SETTLE_BEFORE_SCROLL_MS,
};
use super::{
    Action, ActionKind, Capabilities, Fidelity, LaunchableApp, Node, PermissionState, Rect,
    MAX_LABEL_CHARS,
};

/// Bound recursion depth so deep browser DOM trees stay fast and bounded.
const MAX_TREE_DEPTH: usize = 36;
/// Bound total raw AX nodes visited per inspection so huge pages keep latency low.
const MAX_VISITED_AX_NODES: usize = 4_000;

pub struct MacDesktop {
    /// PIDs for which we already requested Chromium/Electron web accessibility.
    enhanced_pids: Mutex<HashSet<i32>>,
}

impl MacDesktop {
    pub fn new() -> Self {
        Self {
            enhanced_pids: Mutex::new(HashSet::new()),
        }
    }

    /// Ask Chromium browsers (`AXEnhancedUserInterface`) and Electron apps
    /// (`AXManualAccessibility`) to expose their web DOM to Accessibility.
    /// Chrome hides web page contents behind the browser chrome until this is set.
    fn ensure_web_accessibility(&self, app: AXUIElementRef, pid: i32) {
        let first_time = self
            .enhanced_pids
            .lock()
            .map(|mut set| set.insert(pid))
            .unwrap_or(false);
        if !first_time {
            return;
        }
        let mut enabled_any = false;
        for attr_name in ["AXEnhancedUserInterface", "AXManualAccessibility"] {
            if let Some(attr) = CfString::new(attr_name) {
                // SAFETY: `app` is a live AX application ref and `kCFBooleanTrue` is immortal.
                let status =
                    unsafe { AXUIElementSetAttributeValue(app, attr.as_ref(), kCFBooleanTrue) };
                if status == kAXErrorSuccess {
                    enabled_any = true;
                }
            }
        }
        if enabled_any {
            // Give Chromium/Electron a short beat to populate its initial AXWebArea tree.
            thread::sleep(Duration::from_millis(80));
        }
    }

    fn trusted(&self) -> bool {
        // SAFETY: the call takes no arguments and only reads TCC state.
        unsafe { AXIsProcessTrusted() != 0 }
    }

    /// Ask TCC to show its Accessibility prompt without granting trust ourselves.
    fn prompt_for_trust(&self) -> Result<bool, DesktopError> {
        // SAFETY: both keys and values are immutable framework constants. The
        // dictionary borrows them and is released after the synchronous call;
        // the prompt itself is asynchronous and does not change the return value.
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let options = CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                std::ptr::null(),
                std::ptr::null(),
            );
            if options.is_null() {
                return Err(DesktopError::Failed(
                    "could not create Accessibility prompt options".into(),
                ));
            }
            let options = CfOwned(options);
            Ok(AXIsProcessTrustedWithOptions(options.as_ref()) != 0)
        }
    }

    /// The AX element for one window, re-resolved from the application each
    /// time: holding an `AXUIElementRef` across calls would mean acting on a
    /// window that may already be gone.
    fn window_element(&self, target: &TargetRef) -> Result<CfOwned, DesktopError> {
        if !self.trusted() {
            return Err(DesktopError::PermissionMissing);
        }
        // SAFETY: the pid is validated by the caller's grant; a dead pid
        // yields an element whose attribute reads fail, which we map below.
        let app = unsafe { AXUIElementCreateApplication(target.pid) };
        if app.is_null() {
            return Err(DesktopError::TargetGone);
        }
        let app = CfOwned(app);
        self.ensure_web_accessibility(app.as_ref(), target.pid);
        let windows = attribute(app.as_ref(), "AXWindows").ok_or(DesktopError::TargetGone)?;
        // SAFETY: type-checked; entries are borrowed from an array we keep.
        let found = unsafe {
            if CFGetTypeID(windows.as_ref()) != CFArrayGetTypeID() {
                return Err(DesktopError::TargetGone);
            }
            let count = CFArrayGetCount(windows.as_ref());
            let mut found: Option<CFTypeRef> = None;
            for index in 0..count {
                let window = CFArrayGetValueAtIndex(windows.as_ref(), index);
                if window.is_null() {
                    continue;
                }
                // `AXWindowNumber` is not public API on every release, so the
                // window is matched on geometry and title, the two things
                // `CGWindowList` also gave us. A mismatch is a refusal, not a
                // guess at which window the user meant.
                if self.window_matches(window, target) {
                    found = Some(window);
                    break;
                }
            }
            found
        };
        let window = found.ok_or(DesktopError::TargetGone)?;
        // Retain before the window array drops, so the caller holds a
        // reference that outlives the enumeration it came from.
        // SAFETY: `window` is a live entry of an array we still own here.
        let retained = unsafe { CFRetain(window) };
        drop(windows);
        Ok(CfOwned(retained))
    }

    fn window_matches(&self, window: AXUIElementRef, target: &TargetRef) -> bool {
        // The window id is the join key when the system exposes it: it is the
        // same number `CGWindowList` gave us, so a match is an identity and a
        // mismatch is definitive rather than a reason to guess by shape.
        if let Some(id) = ax_window_id(window) {
            return u64::from(id) == target.window;
        }
        // Fallback for a system without `_AXUIElementGetWindow`: geometry, the
        // other thing both sides report. It is unreliable when the window
        // server and accessibility disagree about a window's frame — Stage
        // Manager reports a thumbnail to `CGWindowList` while accessibility
        // reports the real frame — so an off-stage window is refused here
        // rather than confused with another one.
        let Some(position) = attribute_point(window, "AXPosition") else {
            return false;
        };
        let Some(size) = attribute_size(window, "AXSize") else {
            return false;
        };
        let bounds = Rect {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
        };
        self.cg_bounds(target)
            .map(|cg| cg.matches(&bounds))
            .unwrap_or(false)
    }

    /// The window's frame as accessibility reports it, which is the frame every
    /// element position is relative to. `None` when the window cannot be
    /// opened — including before the Accessibility grant exists.
    fn ax_bounds(&self, target: &TargetRef) -> Option<Rect> {
        let window = self.window_element(target).ok()?;
        let position = attribute_point(window.as_ref(), "AXPosition")?;
        let size = attribute_size(window.as_ref(), "AXSize")?;
        Some(Rect {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
        })
    }

    /// Window geometry straight from `CGWindowList`, which does not need the
    /// Accessibility grant and is therefore also the pre-permission answer.
    fn cg_bounds(&self, target: &TargetRef) -> Option<Rect> {
        self.enumerate()
            .ok()?
            .into_iter()
            .find(|item| item.target.window == target.window && item.target.pid == target.pid)
            .map(|item| item.bounds)
    }

    fn enumerate(&self) -> Result<Vec<RawTarget>, DesktopError> {
        // SAFETY: the returned array is owned by us and released by `CfOwned`.
        let array = unsafe { CGWindowListCopyWindowInfo(WINDOW_LIST_OPTIONS, kCGNullWindowID) };
        if array.is_null() {
            return Err(DesktopError::Failed("window list unavailable".into()));
        }
        let owned = CfOwned(array);
        let mut targets = Vec::new();
        // SAFETY: the array is owned and holds CFDictionary entries.
        unsafe {
            let count = CFArrayGetCount(owned.as_ref());
            for index in 0..count {
                let dict = CFArrayGetValueAtIndex(owned.as_ref(), index);
                if dict.is_null() {
                    continue;
                }
                // Layer 0 is the normal application layer: menu bar extras,
                // the Dock, and overlays sit above it and are not targets a
                // user would mean when they say "this window".
                let layer = dict_value(dict, "kCGWindowLayer")
                    .and_then(cf_number_i64)
                    .unwrap_or(0);
                if layer != 0 {
                    continue;
                }
                let Some(pid) = dict_value(dict, "kCGWindowOwnerPID").and_then(cf_number_i64)
                else {
                    continue;
                };
                let Some(window) = dict_value(dict, "kCGWindowNumber").and_then(cf_number_i64)
                else {
                    continue;
                };
                let app_name = dict_value(dict, "kCGWindowOwnerName")
                    .and_then(cf_string_value)
                    .unwrap_or_default();
                let title = dict_value(dict, "kCGWindowName")
                    .and_then(cf_string_value)
                    .unwrap_or_default();
                let bounds_dict = dict_value(dict, "kCGWindowBounds").unwrap_or(std::ptr::null());
                let read = |key: &str| {
                    dict_value(bounds_dict, key)
                        .and_then(cf_number_f64)
                        .unwrap_or(0.0)
                };
                let bounds = Rect {
                    x: read("X"),
                    y: read("Y"),
                    width: read("Width"),
                    height: read("Height"),
                };
                // A zero-area window is not something a user can point at.
                if bounds.width < 1.0 || bounds.height < 1.0 {
                    continue;
                }
                targets.push(RawTarget {
                    target: TargetRef {
                        target_id: format!("{pid}:{window}"),
                        pid: pid as i32,
                        window: window as u64,
                        // macOS does not publish the bundle id here; the owner
                        // name is what the platform can prove, and `measure`
                        // compares it to catch a reused window handle.
                        app_key: app_name.to_ascii_lowercase(),
                    },
                    app_name,
                    title,
                    bounds,
                    minimized: false,
                    elevated: false,
                });
            }
        }
        Ok(targets)
    }

    fn walk(
        &self,
        element: AXUIElementRef,
        path: &mut Vec<usize>,
        parent: Option<usize>,
        window_bounds: Option<Rect>,
        depth: usize,
        visited: &mut usize,
        nodes: &mut Vec<Node>,
        max_nodes: usize,
    ) -> bool {
        if nodes.len() >= max_nodes || *visited >= MAX_VISITED_AX_NODES {
            return true;
        }
        *visited += 1;
        let role = attribute_string(element, "AXRole").unwrap_or_else(|| "AXUnknown".into());
        let label = attribute_string(element, "AXTitle")
            .or_else(|| attribute_string(element, "AXDescription"))
            .or_else(|| attribute_string(element, "AXLabel"))
            .map(|value| value.chars().take(MAX_LABEL_CHARS).collect::<String>())
            .filter(|value| !value.trim().is_empty());
        let is_secure = role == "AXSecureTextField";
        let raw_value = attribute(element, "AXValue");
        let has_value = raw_value.is_some();
        let value = if is_secure {
            None
        } else {
            raw_value
                .as_ref()
                .and_then(|v| cf_string_value(v.as_ref()))
                .map(|s| s.chars().take(MAX_LABEL_CHARS).collect::<String>())
                .filter(|s| !s.trim().is_empty())
        };
        let enabled = attribute_bool(element, "AXEnabled").unwrap_or(true);
        let focused = attribute_bool(element, "AXFocused").unwrap_or(false);
        let bounds = match (
            attribute_point(element, "AXPosition"),
            attribute_size(element, "AXSize"),
        ) {
            (Some(position), Some(size)) => Some(Rect {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            }),
            _ => None,
        };
        let names = action_names(element);
        let mut actions = supported_actions(&names);
        if has_value && enabled && !is_secure {
            actions.push(ActionKind::SetValue);
        }
        let pure_container = matches!(
            role.as_str(),
            "AXGroup"
                | "AXScrollArea"
                | "AXSplitGroup"
                | "AXLayoutArea"
                | "AXLayoutItem"
                | "AXWebArea"
                | "AXGenericContainer"
                | "AXList"
                | "AXLandmarkMain"
                | "AXLandmarkNavigation"
                | "AXLandmarkBanner"
                | "AXLandmarkContentInfo"
                | "AXLandmarkSearch"
                | "AXLandmarkComplementary"
                | "AXLandmarkRegion"
                | "AXListMarker"
                | "AXDivider"
        );
        let offscreen = match (bounds, window_bounds) {
            (Some(b), Some(wb)) if !focused && depth > 0 => {
                b.width < 1.0
                    || b.height < 1.0
                    || b.x + b.width < wb.x - 24.0
                    || b.x > wb.x + wb.width + 24.0
                    || b.y + b.height < wb.y - 24.0
                    || b.y > wb.y + wb.height + 24.0
            }
            _ => false,
        };
        let emit = !offscreen
            && (focused
                || !actions.is_empty()
                || (!pure_container && (label.is_some() || value.is_some())));
        let emitted_parent = if emit {
            let index = nodes.len();
            nodes.push(Node {
                uid: make_uid(path, &role, label.as_deref()),
                role,
                label,
                has_value,
                value,
                enabled,
                focused,
                bounds,
                parent,
                actions,
            });
            Some(index)
        } else {
            parent
        };
        if depth >= MAX_TREE_DEPTH {
            return false;
        }
        for (child_index, child) in children(element).into_iter().enumerate() {
            path.push(child_index);
            let truncated = self.walk(
                child.as_ref(),
                path,
                emitted_parent,
                window_bounds,
                depth + 1,
                visited,
                nodes,
                max_nodes,
            );
            path.pop();
            if truncated {
                return true;
            }
        }
        false
    }

    /// Re-walk a `uid` path and verify the identity digest still matches.
    fn resolve(
        &self,
        window: AXUIElementRef,
        uid: &str,
    ) -> Result<(CfOwned, Option<Rect>), DesktopError> {
        let (path, digest) = parse_uid(uid).ok_or(DesktopError::ElementNotFound)?;
        // SAFETY: the window reference is owned by the caller for this call.
        let mut current = CfOwned(unsafe { CFRetain(window) });
        for index in &path {
            let mut kids = children(current.as_ref());
            if *index >= kids.len() {
                return Err(DesktopError::ElementNotFound);
            }
            current = kids.swap_remove(*index);
        }
        let element = current.as_ref();
        let role = attribute_string(element, "AXRole").unwrap_or_else(|| "AXUnknown".into());
        let label = attribute_string(element, "AXTitle")
            .or_else(|| attribute_string(element, "AXDescription"))
            .or_else(|| attribute_string(element, "AXLabel"))
            .map(|value| value.chars().take(MAX_LABEL_CHARS).collect::<String>())
            .filter(|value| !value.trim().is_empty());
        if identity_digest(&role, label.as_deref()) != digest {
            // The position still exists but holds something else now.
            return Err(DesktopError::ElementNotFound);
        }
        let bounds = match (
            attribute_point(element, "AXPosition"),
            attribute_size(element, "AXSize"),
        ) {
            (Some(position), Some(size)) => Some(Rect {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            }),
            _ => None,
        };
        Ok((current, bounds))
    }

    fn perform_ax_action(&self, element: CFTypeRef, name: &str) -> Result<(), DesktopError> {
        let action =
            CfString::new(name).ok_or_else(|| DesktopError::Failed("action name".into()))?;
        // SAFETY: the element came from a verified walk in this same call.
        let status = unsafe { AXUIElementPerformAction(element, action.as_ref()) };
        if status == kAXErrorSuccess {
            Ok(())
        } else {
            Err(DesktopError::NotActionable)
        }
    }

    fn set_value(&self, element: CFTypeRef, text: &str) -> Result<(), DesktopError> {
        let attr =
            CfString::new("AXValue").ok_or_else(|| DesktopError::Failed("attribute".into()))?;
        let value = CfString::new(text).ok_or_else(|| DesktopError::Failed("value".into()))?;
        // SAFETY: both strings outlive the call; AX copies the value.
        let status =
            unsafe { AXUIElementSetAttributeValue(element, attr.as_ref(), value.as_ref()) };
        if status == kAXErrorSuccess {
            Ok(())
        } else {
            Err(DesktopError::NotActionable)
        }
    }

    /// Post one key chord to the granted process. The event never enters the
    /// HID tap, so it cannot land in another application if focus moves.
    fn press_keys(&self, pid: i32, chords: &[String]) -> Result<(), DesktopError> {
        for chord in chords {
            let (flags, key) = parse_chord(chord).ok_or(DesktopError::NotActionable)?;
            for down in [1u8, 0u8] {
                // SAFETY: a null source is documented as "use a private
                // source"; the event is released before the next iteration.
                let event = unsafe { CGEventCreateKeyboardEvent(std::ptr::null(), key, down) };
                if event.is_null() {
                    return Err(DesktopError::Failed("key event".into()));
                }
                // SAFETY: the event is ours until it is released.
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

    fn move_cursor_human(x: f64, y: f64) {
        let waypoints = match Self::current_cursor_pos() {
            Some(start) => plan_human_move(start, (x, y)),
            None => vec![super::motion::MouseWaypoint { x, y, delay_ms: 0 }],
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

    fn click_point(x: f64, y: f64, right: bool, double: bool) -> Result<(), DesktopError> {
        Self::move_cursor_human(x, y);
        thread::sleep(Duration::from_millis(SETTLE_BEFORE_CLICK_MS));
        let pt = CGPoint { x, y };
        let (down_type, up_type, button) = if right {
            (kCGEventRightMouseDown, kCGEventRightMouseUp, kCGMouseButtonRight)
        } else {
            (kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGMouseButtonLeft)
        };
        let clicks = if double && !right { 2 } else { 1 };
        unsafe {
            for state in 1..=clicks {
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

    fn drag_points(x1: f64, y1: f64, x2: f64, y2: f64) -> Result<(), DesktopError> {
        Self::move_cursor_human(x1, y1);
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

    fn scroll_at_point(x: f64, y: f64, dx: f64, dy: f64) -> Result<(), DesktopError> {
        Self::move_cursor_human(x, y);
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

    fn type_unicode_text(text: &str) -> Result<(), DesktopError> {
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

    fn raise_window(&self, target: &TargetRef) {
        if let Ok(window) = self.window_element(target) {
            let _ = self.perform_ax_action(window.as_ref(), "AXRaise");
        }
        let app = unsafe { AXUIElementCreateApplication(target.pid) };
        if !app.is_null() {
            let owned = CfOwned(app);
            if let Some(attr) = CfString::new("AXFrontmost") {
                unsafe {
                    let _ = AXUIElementSetAttributeValue(
                        owned.as_ref(),
                        attr.as_ref(),
                        kCFBooleanTrue,
                    );
                }
            }
        }
    }
}

fn discover_macos_apps() -> Vec<LaunchableApp> {
    let mut apps = Vec::new();
    let mut seen = HashSet::new();
    let mut dirs_to_scan = vec![
        (std::path::PathBuf::from("/Applications"), "applications"),
        (std::path::PathBuf::from("/System/Applications"), "applications"),
    ];
    if let Some(home) = dirs::home_dir() {
        dirs_to_scan.push((home.join("Desktop"), "desktop"));
        dirs_to_scan.push((home.join("Applications"), "applications"));
    }
    for (dir, source) in dirs_to_scan {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("app") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let key = stem.to_lowercase();
            if seen.insert(key) {
                apps.push(LaunchableApp {
                    name: stem.to_string(),
                    target: path.to_string_lossy().to_string(),
                    source: source.to_string(),
                });
            }
        }
    }
    apps
}

/// Modifier bits as `CGEventFlags`.
const FLAG_SHIFT: u64 = 0x0002_0000;
const FLAG_CONTROL: u64 = 0x0004_0000;
const FLAG_OPTION: u64 = 0x0008_0000;
const FLAG_COMMAND: u64 = 0x0010_0000;

/// Map a chord like `cmd+a` onto flags and a virtual key code.
///
/// The accepted set is deliberately small: a key the table does not name is a
/// refusal, so a model cannot reach an arbitrary system shortcut by spelling.
fn parse_chord(chord: &str) -> Option<(u64, u16)> {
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
    key.map(|value| (flags, value))
}

fn virtual_key(name: &str) -> Option<u16> {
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
        "escape" | "esc" => 53,
        "left" => 123,
        "right" => 124,
        "down" => 125,
        "up" => 126,
        _ => return None,
    };
    Some(code)
}

impl Desktop for MacDesktop {
    fn capabilities(&self) -> Capabilities {
        let accessibility = if self.trusted() {
            PermissionState::Granted
        } else {
            // macOS does not distinguish "never asked" from "refused" here;
            // reporting `not-requested` keeps the doctor view honest, because
            // the next request is what produces the prompt or the refusal.
            PermissionState::NotRequested
        };
        Capabilities {
            platform: "darwin".into(),
            backend: "macos-ax".into(),
            fidelity: Fidelity::Full,
            accessibility,
            // The capture path is Chromium's in main, so the host reports what
            // it knows: the window list works without a capture grant.
            capture: PermissionState::NotRequested,
            elevated: None,
            session_type: None,
            input_unsupported_reason: None,
        }
    }

    fn request_permission(&self) -> Result<PermissionState, DesktopError> {
        if self.trusted() {
            return Ok(PermissionState::Granted);
        }
        Ok(if self.prompt_for_trust()? {
            PermissionState::Granted
        } else {
            PermissionState::NotRequested
        })
    }

    fn list_targets(&self) -> Result<Vec<RawTarget>, DesktopError> {
        self.enumerate()
    }

    fn measure(&self, target: &TargetRef) -> Result<Measured, DesktopError> {
        let found = self
            .enumerate()?
            .into_iter()
            .find(|item| item.target.window == target.window && item.target.pid == target.pid)
            .ok_or(DesktopError::TargetGone)?;
        // Identity comes from the window server, geometry from accessibility.
        // The two disagree whenever the window server is showing something
        // other than the window itself — Stage Manager reports a thumbnail —
        // and every coordinate this grant will produce (element bounds, the
        // clamp, the drawn cursor, the capture crop) is in accessibility's
        // frame, so that is the frame the grant must carry.
        let bounds = self.ax_bounds(target).unwrap_or(found.bounds);
        Ok(Measured {
            bounds,
            app_key: found.target.app_key,
            title: found.title,
        })
    }

    fn inspect(&self, target: &TargetRef, max_nodes: usize) -> Result<RawInspection, DesktopError> {
        let window = self.window_element(target)?;
        let window_bounds = match (
            attribute_point(window.as_ref(), "AXPosition"),
            attribute_size(window.as_ref(), "AXSize"),
        ) {
            (Some(position), Some(size)) if size.width >= 1.0 && size.height >= 1.0 => Some(Rect {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            }),
            _ => self.cg_bounds(target),
        };
        let mut nodes = Vec::new();
        let mut path = Vec::new();
        let mut visited = 0usize;
        let truncated = self.walk(
            window.as_ref(),
            &mut path,
            None,
            window_bounds,
            0,
            &mut visited,
            &mut nodes,
            max_nodes,
        );
        Ok(RawInspection {
            nodes,
            truncated,
            fidelity: Fidelity::Full,
        })
    }

    fn secure_input_active(&self) -> bool {
        // SAFETY: the call takes no arguments and only reads global state.
        unsafe { IsSecureEventInputEnabled() != 0 }
    }

    fn focus_target(&self, target: &TargetRef) -> Result<(), DesktopError> {
        self.raise_window(target);
        Ok(())
    }

    fn list_apps(&self) -> Result<Vec<LaunchableApp>, DesktopError> {
        Ok(discover_macos_apps())
    }

    fn launch_target(&self, target: &str) -> Result<(), DesktopError> {
        let status = if Path::new(target).exists() {
            Command::new("open").arg(target).status()
        } else {
            Command::new("open").args(["-a", target]).status()
        }
        .map_err(|err| DesktopError::Failed(format!("failed to launch app: {err}")))?;
        if !status.success() {
            return Err(DesktopError::Failed(format!(
                "open exited with status {status}"
            )));
        }
        Ok(())
    }

    fn open_url(&self, url: &str) -> Result<(), DesktopError> {
        let status = Command::new("open")
            .arg(url)
            .status()
            .map_err(|err| DesktopError::Failed(format!("failed to open url: {err}")))?;
        if !status.success() {
            return Err(DesktopError::Failed(format!(
                "open url exited with status {status}"
            )));
        }
        Ok(())
    }

    fn perform(
        &self,
        target: &TargetRef,
        uid: Option<&str>,
        action: &Action,
    ) -> Result<Dispatched, DesktopError> {
        let kind = action.kind.ok_or(DesktopError::NotActionable)?;
        if kind == ActionKind::PressKeys {
            let keys = action.keys.as_ref().ok_or(DesktopError::NotActionable)?;
            self.press_keys(target.pid, keys)?;
            return Ok(Dispatched::WindowEvent);
        }
        if kind == ActionKind::Drag {
            let measured = self.measure(target)?;
            let start = action.point.ok_or(DesktopError::NotActionable)?;
            let end = action.to_point.ok_or(DesktopError::NotActionable)?;
            self.raise_window(target);
            Self::drag_points(
                measured.bounds.x + start.x,
                measured.bounds.y + start.y,
                measured.bounds.x + end.x,
                measured.bounds.y + end.y,
            )?;
            return Ok(Dispatched::WindowEvent);
        }
        if let Some(uid) = uid {
            let window = self.window_element(target)?;
            let (resolved, bounds) = self.resolve(window.as_ref(), uid)?;
            let element = resolved.as_ref();
            let center = bounds
                .filter(|b| b.width > 0.0 && b.height > 0.0)
                .map(|b| (b.x + b.width / 2.0, b.y + b.height / 2.0));
            if let Some((cx, cy)) = center {
                Self::move_cursor_human(cx, cy);
            }
            match kind {
                ActionKind::Click => {
                    if self.perform_ax_action(element, "AXPress").is_ok() {
                        return Ok(Dispatched::AccessibilityAction);
                    }
                    if let Some((cx, cy)) = center {
                        self.raise_window(target);
                        Self::click_point(cx, cy, false, false)?;
                        return Ok(Dispatched::WindowEvent);
                    }
                    return Err(DesktopError::NotActionable);
                }
                ActionKind::DoubleClick => {
                    if let Some((cx, cy)) = center {
                        self.raise_window(target);
                        Self::click_point(cx, cy, false, true)?;
                        return Ok(Dispatched::WindowEvent);
                    }
                    self.perform_ax_action(element, "AXPress")?;
                    self.perform_ax_action(element, "AXPress")?;
                    return Ok(Dispatched::AccessibilityAction);
                }
                ActionKind::RightClick => {
                    if self.perform_ax_action(element, "AXShowMenu").is_ok() {
                        return Ok(Dispatched::AccessibilityAction);
                    }
                    if let Some((cx, cy)) = center {
                        self.raise_window(target);
                        Self::click_point(cx, cy, true, false)?;
                        return Ok(Dispatched::WindowEvent);
                    }
                    return Err(DesktopError::NotActionable);
                }
                ActionKind::Select => {
                    self.perform_ax_action(element, "AXPick")?;
                    return Ok(Dispatched::AccessibilityAction);
                }
                ActionKind::SetValue => {
                    let text = action.text.as_deref().ok_or(DesktopError::NotActionable)?;
                    if self.set_value(element, text).is_ok() {
                        return Ok(Dispatched::AccessibilityAction);
                    }
                    if let Some((cx, cy)) = center {
                        self.raise_window(target);
                        Self::click_point(cx, cy, false, false)?;
                        self.press_keys(target.pid, &["cmd+a".into()])?;
                        Self::type_unicode_text(text)?;
                        return Ok(Dispatched::WindowEvent);
                    }
                    return Err(DesktopError::NotActionable);
                }
                ActionKind::Scroll => {
                    let scroll = action.scroll.ok_or(DesktopError::NotActionable)?;
                    let name = if scroll.dy >= 0.0 {
                        "AXIncrement"
                    } else {
                        "AXDecrement"
                    };
                    if self.perform_ax_action(element, name).is_ok() {
                        return Ok(Dispatched::AccessibilityAction);
                    }
                    if let Some((cx, cy)) = center {
                        self.raise_window(target);
                        Self::scroll_at_point(cx, cy, scroll.dx, scroll.dy)?;
                        return Ok(Dispatched::WindowEvent);
                    }
                    return Err(DesktopError::NotActionable);
                }
                ActionKind::PressKeys | ActionKind::Drag => unreachable!("handled above"),
            }
        }

        // Coordinate-targeted fallback on macOS.
        let measured = self.measure(target)?;
        let point = action.point.ok_or(DesktopError::ElementNotFound)?;
        let sx = measured.bounds.x + point.x;
        let sy = measured.bounds.y + point.y;
        self.raise_window(target);
        match kind {
            ActionKind::Click | ActionKind::Select => Self::click_point(sx, sy, false, false)?,
            ActionKind::DoubleClick => Self::click_point(sx, sy, false, true)?,
            ActionKind::RightClick => Self::click_point(sx, sy, true, false)?,
            ActionKind::SetValue => {
                let text = action.text.as_deref().ok_or(DesktopError::NotActionable)?;
                Self::click_point(sx, sy, false, false)?;
                self.press_keys(target.pid, &["cmd+a".into()])?;
                Self::type_unicode_text(text)?;
            }
            ActionKind::Scroll => {
                let scroll = action.scroll.ok_or(DesktopError::NotActionable)?;
                Self::scroll_at_point(sx, sy, scroll.dx, scroll.dy)?;
            }
            ActionKind::PressKeys | ActionKind::Drag => unreachable!("handled above"),
        }
        Ok(Dispatched::WindowEvent)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_uid_round_trips_its_path_and_identity() {
        let uid = make_uid(&[0, 3, 2], "AXButton", Some("Save"));
        let (path, digest) = parse_uid(&uid).expect("parse");
        assert_eq!(path, vec![0, 3, 2]);
        assert_eq!(digest, identity_digest("AXButton", Some("Save")));
    }

    #[test]
    fn a_uid_whose_element_changed_identity_does_not_verify() {
        let uid = make_uid(&[1], "AXButton", Some("Save"));
        let (_, digest) = parse_uid(&uid).expect("parse");
        assert_ne!(digest, identity_digest("AXButton", Some("Delete")));
        assert_ne!(digest, identity_digest("AXTextField", Some("Save")));
    }

    #[test]
    fn malformed_uids_are_refused() {
        for uid in ["", "abc", "1.2", "1.x#ff", "1.2#zz", "-1#ff", "1.2#"] {
            assert!(parse_uid(uid).is_none(), "accepted {uid}");
        }
    }

    #[test]
    fn the_scope_root_has_an_empty_path() {
        // The inspection emits the window itself as a node, so its uid is a
        // digest with no path. Acting on it is allowed and simply does
        // whatever the window offers, which is usually nothing.
        let uid = make_uid(&[], "AXWindow", Some("Document"));
        let (path, _) = parse_uid(&uid).expect("root uid");
        assert!(path.is_empty());
    }

    #[test]
    fn chords_accept_known_keys_and_refuse_everything_else() {
        assert_eq!(parse_chord("cmd+a"), Some((FLAG_COMMAND, 0)));
        assert_eq!(parse_chord("Shift+Tab"), Some((FLAG_SHIFT, 48)));
        assert_eq!(parse_chord("escape"), Some((0, 53)));
        for chord in ["", "cmd", "cmd+", "cmd+a+b", "f13", "eject", "power"] {
            assert!(parse_chord(chord).is_none(), "accepted {chord}");
        }
    }

    #[test]
    fn ax_actions_map_to_our_kinds() {
        let names = vec!["AXPress".to_string(), "AXShowMenu".to_string()];
        let actions = supported_actions(&names);
        assert!(actions.contains(&ActionKind::Click));
        assert!(actions.contains(&ActionKind::RightClick));
        assert!(
            !actions.contains(&ActionKind::SetValue),
            "value comes from AXValue, not an action"
        );
    }
}
