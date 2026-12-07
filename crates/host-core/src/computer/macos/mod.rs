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
mod input;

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

    #[allow(clippy::too_many_arguments)]
    fn walk(
        &self,
        element: AXUIElementRef,
        scope: Option<&str>,
        path: &mut Vec<usize>,
        parent: Option<usize>,
        clip_bounds: Option<Rect>,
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
        let offscreen = match (bounds, clip_bounds) {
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
            let uid = match scope {
                Some(prefix) => make_scoped_uid(prefix, path, &role, label.as_deref()),
                None => make_uid(path, &role, label.as_deref()),
            };
            nodes.push(Node {
                uid,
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
                scope,
                path,
                emitted_parent,
                clip_bounds,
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

    fn element_bounds(element: AXUIElementRef) -> Option<Rect> {
        let position = attribute_point(element, "AXPosition")?;
        let size = attribute_size(element, "AXSize")?;
        (size.width >= 1.0 && size.height >= 1.0).then_some(Rect {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
        })
    }

    /// Find an active context menu owned by the target application, if open.
    fn active_menu_root(app: AXUIElementRef, window: AXUIElementRef) -> Option<CfOwned> {
        for container in [window, app] {
            if let Some(menu) = attribute(container, "AXShownMenuUIElement") {
                return Some(menu);
            }
        }
        if let Some(focused) = attribute(app, "AXFocusedUIElement") {
            let mut cursor = focused;
            for _ in 0..8 {
                let role = attribute_string(cursor.as_ref(), "AXRole").unwrap_or_default();
                if role == "AXMenu" {
                    return Some(cursor);
                }
                let Some(parent) = attribute(cursor.as_ref(), "AXParent") else {
                    break;
                };
                cursor = parent;
            }
        }
        None
    }

    /// Collect sheets attached to `window` plus same-PID popup/dialog/popover
    /// windows so context menus, dropdowns, and dialogs stay inspectable.
    fn auxiliary_roots(
        app: AXUIElementRef,
        window: AXUIElementRef,
        target: &TargetRef,
    ) -> Vec<(String, CfOwned)> {
        let mut roots = Vec::new();
        if let Some(menu) = Self::active_menu_root(app, window) {
            roots.push(("menu".to_string(), menu));
        }
        if let Some(sheets) = attribute(window, "AXSheets") {
            unsafe {
                if CFGetTypeID(sheets.as_ref()) == CFArrayGetTypeID() {
                    let count = CFArrayGetCount(sheets.as_ref()).min(4);
                    for index in 0..count {
                        let sheet = CFArrayGetValueAtIndex(sheets.as_ref(), index);
                        if !sheet.is_null() {
                            roots.push((format!("sheet:{index}"), CfOwned(CFRetain(sheet))));
                        }
                    }
                }
            }
        }
        if let Some(windows) = attribute(app, "AXWindows") {
            unsafe {
                if CFGetTypeID(windows.as_ref()) == CFArrayGetTypeID() {
                    let count = CFArrayGetCount(windows.as_ref()).min(12);
                    for index in 0..count {
                        let candidate = CFArrayGetValueAtIndex(windows.as_ref(), index);
                        if candidate.is_null() {
                            continue;
                        }
                        let Some(win_id) = ax_window_id(candidate) else {
                            continue;
                        };
                        if u64::from(win_id) == target.window {
                            continue;
                        }
                        let role = attribute_string(candidate, "AXRole").unwrap_or_default();
                        let subrole = attribute_string(candidate, "AXSubrole").unwrap_or_default();
                        let is_auxiliary =
                            matches!(role.as_str(), "AXPopover" | "AXSheet" | "AXMenu")
                                || matches!(
                                    subrole.as_str(),
                                    "AXDialog"
                                        | "AXSystemDialog"
                                        | "AXFloatingWindow"
                                        | "AXSystemFloatingWindow"
                                        | "AXSheet"
                                );
                        if is_auxiliary {
                            roots.push((format!("win:{win_id}"), CfOwned(CFRetain(candidate))));
                        }
                    }
                }
            }
        }
        roots
    }

    fn resolve_scope_root(
        &self,
        target: &TargetRef,
        window: AXUIElementRef,
        scope: Option<&str>,
    ) -> Result<CfOwned, DesktopError> {
        let Some(scope) = scope else {
            // SAFETY: `window` is a live retained AXUIElementRef owned by the caller.
            return Ok(CfOwned(unsafe { CFRetain(window) }));
        };
        let app = unsafe { AXUIElementCreateApplication(target.pid) };
        if app.is_null() {
            return Err(DesktopError::TargetGone);
        }
        let app = CfOwned(app);
        if scope == "menu" {
            return Self::active_menu_root(app.as_ref(), window)
                .ok_or(DesktopError::ElementNotFound);
        }
        if let Some(sheet_idx) = scope
            .strip_prefix("sheet:")
            .and_then(|s| s.parse::<isize>().ok())
        {
            let sheets = attribute(window, "AXSheets").ok_or(DesktopError::ElementNotFound)?;
            unsafe {
                if CFGetTypeID(sheets.as_ref()) != CFArrayGetTypeID()
                    || sheet_idx < 0
                    || sheet_idx >= CFArrayGetCount(sheets.as_ref())
                {
                    return Err(DesktopError::ElementNotFound);
                }
                let sheet = CFArrayGetValueAtIndex(sheets.as_ref(), sheet_idx);
                if sheet.is_null() {
                    return Err(DesktopError::ElementNotFound);
                }
                return Ok(CfOwned(CFRetain(sheet)));
            }
        }
        if let Some(win_id) = scope
            .strip_prefix("win:")
            .and_then(|s| s.parse::<u32>().ok())
        {
            let windows =
                attribute(app.as_ref(), "AXWindows").ok_or(DesktopError::ElementNotFound)?;
            unsafe {
                if CFGetTypeID(windows.as_ref()) != CFArrayGetTypeID() {
                    return Err(DesktopError::ElementNotFound);
                }
                let count = CFArrayGetCount(windows.as_ref());
                for index in 0..count {
                    let candidate = CFArrayGetValueAtIndex(windows.as_ref(), index);
                    if !candidate.is_null() && ax_window_id(candidate) == Some(win_id) {
                        return Ok(CfOwned(CFRetain(candidate)));
                    }
                }
            }
        }
        Err(DesktopError::ElementNotFound)
    }

    /// Re-walk a `uid` path (on either the primary window or a same-PID
    /// auxiliary popup/menu) and verify the identity digest still matches.
    fn resolve(
        &self,
        target: &TargetRef,
        window: AXUIElementRef,
        uid: &str,
    ) -> Result<(CfOwned, Option<Rect>), DesktopError> {
        let (scope, path, digest) = parse_scoped_uid(uid).ok_or(DesktopError::ElementNotFound)?;
        let mut current = self.resolve_scope_root(target, window, scope)?;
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
        let bounds = Self::element_bounds(element);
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

    fn raise_window(&self, target: &TargetRef) {
        if let Ok(window) = self.window_element(target) {
            let _ = self.perform_ax_action(window.as_ref(), "AXRaise");
        }
        let app = unsafe { AXUIElementCreateApplication(target.pid) };
        if !app.is_null() {
            let owned = CfOwned(app);
            if let Some(attr) = CfString::new("AXFrontmost") {
                unsafe {
                    let _ =
                        AXUIElementSetAttributeValue(owned.as_ref(), attr.as_ref(), kCFBooleanTrue);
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
        (
            std::path::PathBuf::from("/System/Applications"),
            "applications",
        ),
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
        let window_bounds =
            Self::element_bounds(window.as_ref()).or_else(|| self.cg_bounds(target));
        let mut nodes = Vec::new();
        let mut path = Vec::new();
        let mut visited = 0usize;
        let mut truncated = self.walk(
            window.as_ref(),
            None,
            &mut path,
            None,
            window_bounds,
            0,
            &mut visited,
            &mut nodes,
            max_nodes,
        );
        // Include open context menus, sheets, popovers, and modal dialogs owned
        // by the same PID so popup items are visible and actionable via AXPress.
        if !truncated && nodes.len() < max_nodes {
            let app = unsafe { AXUIElementCreateApplication(target.pid) };
            if !app.is_null() {
                let app = CfOwned(app);
                for (scope, aux_root) in
                    Self::auxiliary_roots(app.as_ref(), window.as_ref(), target)
                {
                    if nodes.len() >= max_nodes || visited >= MAX_VISITED_AX_NODES {
                        truncated = true;
                        break;
                    }
                    let aux_bounds = Self::element_bounds(aux_root.as_ref());
                    path.clear();
                    if self.walk(
                        aux_root.as_ref(),
                        Some(&scope),
                        &mut path,
                        None,
                        aux_bounds,
                        0,
                        &mut visited,
                        &mut nodes,
                        max_nodes,
                    ) {
                        truncated = true;
                        break;
                    }
                }
            }
        }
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
            input::press_keys(target.pid, keys)?;
            return Ok(Dispatched::WindowEvent);
        }
        if kind == ActionKind::Drag {
            let measured = self.measure(target)?;
            let start = action.point.ok_or(DesktopError::NotActionable)?;
            let end = action.to_point.ok_or(DesktopError::NotActionable)?;
            self.raise_window(target);
            input::drag_points(
                measured.bounds.x + start.x,
                measured.bounds.y + start.y,
                measured.bounds.x + end.x,
                measured.bounds.y + end.y,
            )?;
            return Ok(Dispatched::WindowEvent);
        }
        if let Some(uid) = uid {
            let window = self.window_element(target)?;
            let (resolved, bounds) = self.resolve(target, window.as_ref(), uid)?;
            let element = resolved.as_ref();
            let center = bounds
                .filter(|b| b.width > 0.0 && b.height > 0.0)
                .map(|b| (b.x + b.width / 2.0, b.y + b.height / 2.0));
            if let Some((cx, cy)) = center {
                input::move_cursor_human(cx, cy);
            }
            match kind {
                ActionKind::Hover => {
                    let (cx, cy) = center.ok_or(DesktopError::NotActionable)?;
                    self.raise_window(target);
                    input::hover_point(cx, cy);
                    return Ok(Dispatched::WindowEvent);
                }
                ActionKind::Click => {
                    if self.perform_ax_action(element, "AXPress").is_ok() {
                        return Ok(Dispatched::AccessibilityAction);
                    }
                    if let Some((cx, cy)) = center {
                        self.raise_window(target);
                        input::click_point(cx, cy, false, 1)?;
                        return Ok(Dispatched::WindowEvent);
                    }
                    return Err(DesktopError::NotActionable);
                }
                ActionKind::DoubleClick => {
                    if let Some((cx, cy)) = center {
                        self.raise_window(target);
                        input::click_point(cx, cy, false, 2)?;
                        return Ok(Dispatched::WindowEvent);
                    }
                    self.perform_ax_action(element, "AXPress")?;
                    self.perform_ax_action(element, "AXPress")?;
                    return Ok(Dispatched::AccessibilityAction);
                }
                ActionKind::TripleClick => {
                    let (cx, cy) = center.ok_or(DesktopError::NotActionable)?;
                    self.raise_window(target);
                    input::click_point(cx, cy, false, 3)?;
                    return Ok(Dispatched::WindowEvent);
                }
                ActionKind::RightClick => {
                    if self.perform_ax_action(element, "AXShowMenu").is_ok() {
                        return Ok(Dispatched::AccessibilityAction);
                    }
                    if let Some((cx, cy)) = center {
                        self.raise_window(target);
                        input::click_point(cx, cy, true, 1)?;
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
                        input::click_point(cx, cy, false, 1)?;
                        input::press_keys(target.pid, &["cmd+a".into()])?;
                        input::type_text_reliable(target.pid, text)?;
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
                        input::scroll_at_point(cx, cy, scroll.dx, scroll.dy)?;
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
            ActionKind::Hover => input::hover_point(sx, sy),
            ActionKind::Click | ActionKind::Select => input::click_point(sx, sy, false, 1)?,
            ActionKind::DoubleClick => input::click_point(sx, sy, false, 2)?,
            ActionKind::TripleClick => input::click_point(sx, sy, false, 3)?,
            ActionKind::RightClick => input::click_point(sx, sy, true, 1)?,
            ActionKind::SetValue => {
                let text = action.text.as_deref().ok_or(DesktopError::NotActionable)?;
                input::click_point(sx, sy, false, 1)?;
                input::press_keys(target.pid, &["cmd+a".into()])?;
                input::type_text_reliable(target.pid, text)?;
            }
            ActionKind::Scroll => {
                let scroll = action.scroll.ok_or(DesktopError::NotActionable)?;
                input::scroll_at_point(sx, sy, scroll.dx, scroll.dy)?;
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
    fn scoped_uids_round_trip_auxiliary_surfaces() {
        let menu_uid = make_scoped_uid("menu", &[2, 1], "AXMenuItem", Some("Copy"));
        assert_eq!(
            parse_scoped_uid(&menu_uid),
            Some((
                Some("menu"),
                vec![2, 1],
                identity_digest("AXMenuItem", Some("Copy"))
            ))
        );
        let win_uid = make_scoped_uid("win:99", &[0], "AXButton", Some("OK"));
        assert_eq!(
            parse_scoped_uid(&win_uid),
            Some((
                Some("win:99"),
                vec![0],
                identity_digest("AXButton", Some("OK"))
            ))
        );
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
        for uid in [
            "", "abc", "1.2", "1.x#ff", "1.2#zz", "-1#ff", "1.2#", ":1#ff",
        ] {
            assert!(parse_scoped_uid(uid).is_none(), "accepted {uid}");
        }
    }

    #[test]
    fn the_scope_root_has_an_empty_path() {
        let uid = make_uid(&[], "AXWindow", Some("Document"));
        let (path, _) = parse_uid(&uid).expect("root uid");
        assert!(path.is_empty());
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
