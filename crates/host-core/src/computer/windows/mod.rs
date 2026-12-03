//! The Windows computer-use backend:
//! - Semantic, container-pruned Windows UI Automation (`IUIAutomation`)
//! - Top-level window enumeration including minimized windows (`EnumWindows` + `GetWindowPlacement` + DWM bounds + integrity-level checks)
//! - Occlusion-proof application discovery (User/Public Desktop shortcuts, Start Menu, Registry App Paths) & launching via `ShellExecuteW`
//! - Reliable foreground activation (`ShowWindow(SW_RESTORE)` + `AttachThreadInput` + `BringWindowToTop` + `SetForegroundWindow`)
//! - Hybrid input via UIA patterns + `SendInput` (click, double-click, right-click, smooth drag, scroll, hotkeys) + clipboard-assisted CJK/Unicode text input with clipboard restoration
//!
//! Coordinates returned by this backend are physical screen pixels under
//! Per-Monitor DPI Awareness v2 so `DwmGetWindowAttribute`, UI Automation
//! `CurrentBoundingRectangle`, and `SendInput` (`MOUSEEVENTF_VIRTUALDESK`) all
//! share one exact coordinate space.

#![allow(non_snake_case)]

use std::collections::HashSet;
use std::ffi::c_void;
use std::mem::size_of;
use std::path::{Path, PathBuf};
use std::ptr::copy_nonoverlapping;
use std::thread;
use std::time::Duration;

use walkdir::WalkDir;
use windows::core::{w, BOOL, BSTR, HRESULT, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, GlobalFree, ERROR_INSUFFICIENT_BUFFER, HANDLE, HGLOBAL, HWND, LPARAM, POINT, RECT,
    RPC_E_CHANGED_MODE, S_FALSE, S_OK,
};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenIntegrityLevel,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_MULTITHREADED,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::CF_UNICODETEXT;
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER,
    HKEY_LOCAL_MACHINE, KEY_READ, REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, OpenInputDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS,
};
use windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentProcess, GetCurrentThreadId, OpenProcess, OpenProcessToken,
    QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, ExpandCollapseState_Expanded, IUIAutomation, IUIAutomationElement,
    IUIAutomationExpandCollapsePattern, IUIAutomationInvokePattern, IUIAutomationScrollPattern,
    IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern, IUIAutomationTreeWalker,
    IUIAutomationValuePattern, ScrollAmount, ScrollAmount_LargeDecrement,
    ScrollAmount_LargeIncrement, ScrollAmount_NoAmount, ScrollAmount_SmallDecrement,
    ScrollAmount_SmallIncrement, UIA_ExpandCollapsePatternId, UIA_InvokePatternId,
    UIA_ScrollPatternId, UIA_SelectionItemPatternId, UIA_TogglePatternId, UIA_ValuePatternId,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY,
};
use windows::Win32::UI::Shell::{
    FOLDERID_CommonPrograms, FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_PublicDesktop,
    SHGetKnownFolderPath, ShellExecuteW, KF_FLAG_DEFAULT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, BringWindowToTop, EnumWindows, GetCursorPos, GetForegroundWindow,
    GetShellWindow, GetSystemMetrics, GetWindowLongW, GetWindowPlacement, GetWindowRect,
    GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow,
    IsWindowVisible, SetForegroundWindow, ShowWindow, ASFW_ANY, GWL_EXSTYLE, SM_CXVIRTUALSCREEN,
    SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_RESTORE, SW_SHOWNORMAL,
    WINDOWPLACEMENT, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

use super::backend::{
    Desktop, DesktopError, Dispatched, Measured, RawInspection, RawTarget, TargetRef,
};
use super::motion::{
    plan_human_drag, plan_human_move, CLICK_HOLD_MS, DOUBLE_CLICK_GAP_MS, DRAG_HOLD_BEFORE_MOVE_MS,
    SETTLE_BEFORE_CLICK_MS, SETTLE_BEFORE_RELEASE_MS, SETTLE_BEFORE_SCROLL_MS,
};
use super::uid::{identity_digest, make_uid, parse_uid};
use super::windows_logic::{
    extract_process_names, horizontal_wheel_delta, is_elevated_integrity_rid,
    normalize_virtual_desktop_coord, parse_chord, should_emit_uia_node, should_use_clipboard_paste,
    supported_actions, uia_control_type_role, vertical_wheel_delta, UiaPatternFlags, VK_CONTROL,
    VK_MENU,
};
use super::{
    Action, ActionKind, Capabilities, Fidelity, LaunchableApp, Node, PermissionState, Rect,
    MAX_LABEL_CHARS,
};

/// Bound recursion depth so a pathological or cyclic custom UIA provider cannot
/// blow the stack or spin indefinitely.
const MAX_TREE_DEPTH: usize = 36;
/// Bound total raw UIA nodes visited so giant virtualized DOM/Electron trees
/// stay responsive while container pruning keeps all `MAX_NODES` slots for
/// actionable/semantic elements.
const MAX_VISITED_UIA_NODES: usize = 3_000;
const MAX_DISCOVERED_APPS: usize = 200;

/// Default Medium integrity RID (SECURITY_MANDATORY_MEDIUM_RID).
const MEDIUM_INTEGRITY_RID: u32 = 0x2000;
/// High integrity RID (SECURITY_MANDATORY_HIGH_RID, Administrator).
const HIGH_INTEGRITY_RID: u32 = 0x3000;

pub struct WindowsDesktop {
    own_integrity_rid: u32,
}

impl WindowsDesktop {
    pub fn new() -> Self {
        // Ensure physical-pixel consistency across DWM, UIA, and SendInput.
        unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        let own_integrity_rid = current_process_integrity_rid().unwrap_or(MEDIUM_INTEGRITY_RID);
        Self { own_integrity_rid }
    }

    fn hwnd_from_target(target: &TargetRef) -> Result<HWND, DesktopError> {
        if target.window == 0 {
            return Err(DesktopError::TargetGone);
        }
        let hwnd = HWND(target.window as usize as *mut c_void);
        if !unsafe { IsWindow(Some(hwnd)).as_bool() } {
            return Err(DesktopError::TargetGone);
        }
        let pid = window_pid(hwnd);
        if pid == 0 || pid != target.pid {
            return Err(DesktopError::TargetGone);
        }
        Ok(hwnd)
    }

    fn measure_hwnd(&self, hwnd: HWND, expected_pid: Option<i32>) -> Result<Measured, DesktopError> {
        if !unsafe { IsWindow(Some(hwnd)).as_bool() }
            || !unsafe { IsWindowVisible(hwnd).as_bool() }
            || is_window_cloaked(hwnd)
        {
            return Err(DesktopError::TargetGone);
        }
        let pid = window_pid(hwnd);
        if pid == 0 {
            return Err(DesktopError::TargetGone);
        }
        if let Some(expected) = expected_pid {
            if pid != expected {
                return Err(DesktopError::TargetGone);
            }
        }
        let (_, app_key, elevated) = query_process_identity(pid, self.own_integrity_rid);
        if elevated {
            return Err(DesktopError::Elevated);
        }
        let is_minimized = unsafe { IsIconic(hwnd).as_bool() };
        let bounds = if is_minimized {
            window_normal_bounds(hwnd).or_else(|| window_bounds(hwnd))
        } else {
            window_bounds(hwnd)
        }
        .ok_or(DesktopError::TargetGone)?;
        if bounds.width < 1.0 || bounds.height < 1.0 {
            return Err(DesktopError::TargetGone);
        }
        let title = window_title(hwnd);
        Ok(Measured {
            bounds,
            app_key,
            title,
        })
    }

    fn enumerate(&self) -> Result<Vec<RawTarget>, DesktopError> {
        struct EnumState {
            own_integrity_rid: u32,
            shell_hwnd: HWND,
            targets: Vec<RawTarget>,
        }

        unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let state = &mut *(lparam.0 as *mut EnumState);
            if hwnd == state.shell_hwnd {
                return BOOL(1);
            }
            if !IsWindowVisible(hwnd).as_bool() {
                return BOOL(1);
            }
            if is_window_cloaked(hwnd) {
                return BOOL(1);
            }
            let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            let is_tool = (ex_style & WS_EX_TOOLWINDOW.0) != 0;
            let is_app = (ex_style & WS_EX_APPWINDOW.0) != 0;
            let is_no_activate = (ex_style & WS_EX_NOACTIVATE.0) != 0;
            if (is_tool && !is_app) || (is_no_activate && !is_app) {
                return BOOL(1);
            }
            let minimized = IsIconic(hwnd).as_bool();
            let Some(bounds) = (if minimized {
                window_normal_bounds(hwnd).or_else(|| window_bounds(hwnd))
            } else {
                window_bounds(hwnd)
            }) else {
                return BOOL(1);
            };
            if bounds.width < 1.0 || bounds.height < 1.0 {
                return BOOL(1);
            }
            let title = window_title(hwnd);
            let pid = window_pid(hwnd);
            if pid <= 0 {
                return BOOL(1);
            }
            let (app_name, app_key, elevated) =
                query_process_identity(pid, state.own_integrity_rid);
            if app_name.is_empty() && title.is_empty() {
                return BOOL(1);
            }
            let window = hwnd.0 as usize as u64;
            let display_app = if app_name.is_empty() {
                format!("pid-{pid}")
            } else {
                app_name
            };
            let resolved_key = if app_key.is_empty() {
                display_app.to_ascii_lowercase()
            } else {
                app_key
            };
            state.targets.push(RawTarget {
                target: TargetRef {
                    target_id: format!("{pid}:{window}"),
                    pid,
                    window,
                    app_key: resolved_key,
                },
                app_name: display_app,
                title,
                bounds,
                minimized,
                elevated,
            });
            BOOL(1)
        }

        let shell_hwnd = unsafe { GetShellWindow() };
        let mut state = EnumState {
            own_integrity_rid: self.own_integrity_rid,
            shell_hwnd,
            targets: Vec::new(),
        };
        unsafe {
            let _ = EnumWindows(
                Some(callback),
                LPARAM(&mut state as *mut EnumState as isize),
            );
        }
        Ok(state.targets)
    }

    #[allow(clippy::too_many_arguments)]
    fn walk_uia(
        &self,
        walker: &IUIAutomationTreeWalker,
        element: &IUIAutomationElement,
        path: &mut Vec<usize>,
        parent: Option<usize>,
        nodes: &mut Vec<Node>,
        max_nodes: usize,
        depth: usize,
        visited: &mut usize,
    ) -> bool {
        if nodes.len() >= max_nodes || *visited >= MAX_VISITED_UIA_NODES {
            return true;
        }
        *visited += 1;

        let snapshot = read_element_snapshot(element);
        if snapshot.is_offscreen && !snapshot.focused && depth > 0 {
            return false;
        }

        let actions = supported_actions(
            snapshot.flags,
            snapshot.control_type_id,
            snapshot.enabled,
            snapshot.bounds.is_some(),
        );

        let emitted_index = if should_emit_uia_node(
            snapshot.control_type_id,
            snapshot.label.as_deref(),
            snapshot.value.as_deref(),
            !actions.is_empty(),
            snapshot.focused,
            snapshot.is_offscreen,
            snapshot.bounds.is_some(),
        ) {
            let index = nodes.len();
            nodes.push(Node {
                uid: make_uid(path, snapshot.role, snapshot.label.as_deref()),
                role: snapshot.role.to_string(),
                label: snapshot.label,
                has_value: snapshot.has_value,
                value: snapshot.value,
                enabled: snapshot.enabled,
                focused: snapshot.focused,
                bounds: snapshot.bounds,
                parent,
                actions,
            });
            Some(index)
        } else {
            parent
        };

        if nodes.len() >= max_nodes {
            return true;
        }
        if depth >= MAX_TREE_DEPTH {
            return false;
        }

        let mut child_opt = unsafe { walker.GetFirstChildElement(element).ok() };
        let mut child_index = 0usize;
        while let Some(child) = child_opt {
            path.push(child_index);
            let truncated = self.walk_uia(
                walker,
                &child,
                path,
                emitted_index,
                nodes,
                max_nodes,
                depth + 1,
                visited,
            );
            path.pop();
            if truncated {
                return true;
            }
            child_index += 1;
            child_opt = unsafe { walker.GetNextSiblingElement(&child).ok() };
        }
        false
    }

    fn resolve_uia_element(
        &self,
        walker: &IUIAutomationTreeWalker,
        root: &IUIAutomationElement,
        uid: &str,
    ) -> Result<(IUIAutomationElement, Option<Rect>, bool), DesktopError> {
        let (path, digest) = parse_uid(uid).ok_or(DesktopError::ElementNotFound)?;
        let mut current = root.clone();
        for target_index in path {
            let mut child_opt = unsafe { walker.GetFirstChildElement(&current).ok() };
            let mut idx = 0usize;
            let mut matched = None;
            while let Some(child) = child_opt {
                if idx == target_index {
                    matched = Some(child);
                    break;
                }
                idx += 1;
                child_opt = unsafe { walker.GetNextSiblingElement(&child).ok() };
            }
            current = matched.ok_or(DesktopError::ElementNotFound)?;
        }
        let snapshot = read_element_snapshot(&current);
        if identity_digest(snapshot.role, snapshot.label.as_deref()) != digest {
            return Err(DesktopError::ElementNotFound);
        }
        Ok((current, snapshot.bounds, snapshot.flags.is_password))
    }

    fn current_cursor_pos() -> Option<(f64, f64)> {
        let mut pt = POINT::default();
        unsafe { GetCursorPos(&mut pt) }
            .ok()
            .map(|()| (pt.x as f64, pt.y as f64))
    }

    fn move_cursor_human(x: f64, y: f64) -> Result<(i32, i32), DesktopError> {
        let virtual_screen = virtual_screen_rect()?;
        let (target_nx, target_ny) = normalize_virtual_desktop_coord(x, y, virtual_screen)
            .ok_or(DesktopError::NotActionable)?;
        let move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;

        let Some(start) = Self::current_cursor_pos() else {
            send_inputs(&[mouse_input(target_nx, target_ny, 0, move_flags)])?;
            return Ok((target_nx, target_ny));
        };

        for wp in plan_human_move(start, (x, y)) {
            if let Some((nx, ny)) = normalize_virtual_desktop_coord(wp.x, wp.y, virtual_screen) {
                send_inputs(&[mouse_input(nx, ny, 0, move_flags)])?;
            }
            if wp.delay_ms > 0 {
                thread::sleep(Duration::from_millis(wp.delay_ms));
            }
        }
        Ok((target_nx, target_ny))
    }

    fn click_point(x: f64, y: f64, right: bool, double: bool) -> Result<(), DesktopError> {
        let (nx, ny) = Self::move_cursor_human(x, y)?;
        let (down_flag, up_flag) = if right {
            (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
        } else {
            (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
        };
        let move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        let clicks = if double && !right { 2 } else { 1 };

        thread::sleep(Duration::from_millis(SETTLE_BEFORE_CLICK_MS));
        for click_idx in 0..clicks {
            if click_idx > 0 {
                thread::sleep(Duration::from_millis(DOUBLE_CLICK_GAP_MS));
            }
            send_inputs(&[mouse_input(nx, ny, 0, move_flags | down_flag)])?;
            thread::sleep(Duration::from_millis(CLICK_HOLD_MS));
            send_inputs(&[mouse_input(nx, ny, 0, move_flags | up_flag)])?;
        }
        Ok(())
    }

    fn drag_points(x1: f64, y1: f64, x2: f64, y2: f64) -> Result<(), DesktopError> {
        let virtual_screen = virtual_screen_rect()?;
        let (nx1, ny1) = Self::move_cursor_human(x1, y1)?;
        let (nx2, ny2) = normalize_virtual_desktop_coord(x2, y2, virtual_screen)
            .ok_or(DesktopError::NotActionable)?;
        let move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;

        thread::sleep(Duration::from_millis(SETTLE_BEFORE_CLICK_MS));
        send_inputs(&[mouse_input(nx1, ny1, 0, move_flags | MOUSEEVENTF_LEFTDOWN)])?;
        thread::sleep(Duration::from_millis(DRAG_HOLD_BEFORE_MOVE_MS));

        for wp in plan_human_drag((x1, y1), (x2, y2)) {
            if let Some((ix, iy)) = normalize_virtual_desktop_coord(wp.x, wp.y, virtual_screen) {
                send_inputs(&[mouse_input(ix, iy, 0, move_flags)])?;
            }
            if wp.delay_ms > 0 {
                thread::sleep(Duration::from_millis(wp.delay_ms));
            }
        }

        thread::sleep(Duration::from_millis(SETTLE_BEFORE_RELEASE_MS));
        send_inputs(&[mouse_input(nx2, ny2, 0, move_flags | MOUSEEVENTF_LEFTUP)])
    }

    fn scroll_at_point(x: f64, y: f64, dx: f64, dy: f64) -> Result<(), DesktopError> {
        Self::move_cursor_human(x, y)?;
        thread::sleep(Duration::from_millis(SETTLE_BEFORE_SCROLL_MS));
        let mut inputs = Vec::with_capacity(2);
        let v_delta = vertical_wheel_delta(dy);
        if v_delta != 0 {
            inputs.push(mouse_input(0, 0, v_delta as u32, MOUSEEVENTF_WHEEL));
        }
        let h_delta = horizontal_wheel_delta(dx);
        if h_delta != 0 {
            inputs.push(mouse_input(0, 0, h_delta as u32, MOUSEEVENTF_HWHEEL));
        }
        if inputs.is_empty() {
            return Ok(());
        }
        send_inputs(&inputs)
    }

    fn press_keys(hwnd: HWND, chords: &[String]) -> Result<(), DesktopError> {
        let parsed = chords
            .iter()
            .map(|c| parse_chord(c).ok_or(DesktopError::NotActionable))
            .collect::<Result<Vec<_>, _>>()?;
        focus_window(hwnd);
        for chord in parsed {
            let mut inputs = Vec::with_capacity(chord.modifiers.len() * 2 + 2);
            for &modifier in &chord.modifiers {
                inputs.push(vk_input(modifier, false));
            }
            inputs.push(vk_input(chord.key, false));
            inputs.push(vk_input(chord.key, true));
            for &modifier in chord.modifiers.iter().rev() {
                inputs.push(vk_input(modifier, true));
            }
            send_inputs(&inputs)?;
        }
        Ok(())
    }

    fn type_unicode_text(text: &str) -> Result<(), DesktopError> {
        let mut inputs = Vec::new();
        for unit in text.encode_utf16() {
            if unit == b'\r' as u16 {
                continue;
            }
            if unit == b'\n' as u16 {
                inputs.push(vk_input(super::windows_logic::VK_RETURN, false));
                inputs.push(vk_input(super::windows_logic::VK_RETURN, true));
                continue;
            }
            inputs.push(unicode_input(unit, false));
            inputs.push(unicode_input(unit, true));
        }
        if inputs.is_empty() {
            return Ok(());
        }
        send_inputs(&inputs)
    }

    /// Paste `text` via the Win32 clipboard (`Ctrl+V`) while preserving any
    /// previous Unicode text on the user's clipboard. Falls back cleanly to
    /// `KEYEVENTF_UNICODE` if another app holds the clipboard lock.
    fn paste_text_preserving_clipboard(text: &str) -> Result<(), DesktopError> {
        let previous = read_clipboard_text();
        if set_clipboard_text(text).is_err() {
            return Self::type_unicode_text(text);
        }
        let paste = [
            vk_input(VK_CONTROL, false),
            vk_input(b'V' as u16, false),
            vk_input(b'V' as u16, true),
            vk_input(VK_CONTROL, true),
        ];
        let result = send_inputs(&paste);
        // Give the target app a brief moment to read CF_UNICODETEXT before restoring.
        thread::sleep(Duration::from_millis(60));
        if let Some(prev) = previous {
            let _ = set_clipboard_text(&prev);
        }
        result
    }

    fn select_all_and_type(hwnd: HWND, text: &str) -> Result<(), DesktopError> {
        focus_window(hwnd);
        // Ctrl+A to replace existing content before typing, matching SetValue semantics.
        let select_all = [
            vk_input(VK_CONTROL, false),
            vk_input(b'A' as u16, false),
            vk_input(b'A' as u16, true),
            vk_input(VK_CONTROL, true),
        ];
        send_inputs(&select_all)?;
        if text.is_empty() {
            let clear = [
                vk_input(super::windows_logic::VK_BACK, false),
                vk_input(super::windows_logic::VK_BACK, true),
            ];
            return send_inputs(&clear);
        }
        if should_use_clipboard_paste(text) {
            Self::paste_text_preserving_clipboard(text)
        } else {
            Self::type_unicode_text(text)
        }
    }
}

impl Desktop for WindowsDesktop {
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            platform: "win32".into(),
            backend: "windows-uia".into(),
            fidelity: Fidelity::Full,
            accessibility: PermissionState::Granted,
            capture: PermissionState::Granted,
            elevated: Some(self.own_integrity_rid >= HIGH_INTEGRITY_RID),
            session_type: None,
            input_unsupported_reason: None,
        }
    }

    fn request_permission(&self) -> Result<PermissionState, DesktopError> {
        // Windows UI Automation needs no OS consent prompt.
        Ok(PermissionState::Granted)
    }

    fn list_targets(&self) -> Result<Vec<RawTarget>, DesktopError> {
        self.enumerate()
    }

    fn measure(&self, target: &TargetRef) -> Result<Measured, DesktopError> {
        let hwnd = Self::hwnd_from_target(target)?;
        self.measure_hwnd(hwnd, Some(target.pid))
    }

    fn focus_target(&self, target: &TargetRef) -> Result<(), DesktopError> {
        let hwnd = Self::hwnd_from_target(target)?;
        focus_window(hwnd);
        Ok(())
    }

    fn list_apps(&self) -> Result<Vec<LaunchableApp>, DesktopError> {
        Ok(discover_windows_apps())
    }

    fn launch_target(&self, target: &str) -> Result<(), DesktopError> {
        shell_open(target)
    }

    fn open_url(&self, url: &str) -> Result<(), DesktopError> {
        shell_open(url)
    }

    fn inspect(&self, target: &TargetRef, max_nodes: usize) -> Result<RawInspection, DesktopError> {
        let hwnd = Self::hwnd_from_target(target)?;
        if unsafe { IsIconic(hwnd).as_bool() } {
            focus_window(hwnd);
        }
        self.measure_hwnd(hwnd, Some(target.pid))?;
        with_uia(|uia| {
            let root = unsafe { uia.ElementFromHandle(hwnd) }.map_err(|_| DesktopError::TargetGone)?;
            let walker = unsafe { uia.ControlViewWalker() }
                .map_err(|err| DesktopError::Failed(format!("UIA ControlViewWalker: {err}")))?;
            let mut nodes = Vec::new();
            let mut path = Vec::new();
            let mut visited = 0usize;
            let truncated = self.walk_uia(
                &walker,
                &root,
                &mut path,
                None,
                &mut nodes,
                max_nodes,
                0,
                &mut visited,
            );
            Ok(RawInspection {
                nodes,
                truncated,
                fidelity: Fidelity::Full,
            })
        })
    }

    fn secure_input_active(&self) -> bool {
        // 1. If the input desktop cannot be opened (UAC secure desktop, lock screen),
        // fail closed so no inspection or input happens on a credential screen.
        let desktop = unsafe {
            OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS)
        };
        match desktop {
            Ok(handle) => {
                let _ = unsafe { CloseDesktop(handle) };
            }
            Err(_) => return true,
        }

        // 2. Check whether the currently focused UIA element is a password box.
        with_uia(|uia| {
            let focused = match unsafe { uia.GetFocusedElement() } {
                Ok(el) => el,
                Err(_) => return Ok(false),
            };
            let is_pw = unsafe { focused.CurrentIsPassword() }
                .map(|b| b.as_bool())
                .unwrap_or(false);
            Ok(is_pw)
        })
        .unwrap_or(false)
    }

    fn perform(
        &self,
        target: &TargetRef,
        uid: Option<&str>,
        action: &Action,
    ) -> Result<Dispatched, DesktopError> {
        let kind = action.kind.ok_or(DesktopError::NotActionable)?;
        let hwnd = Self::hwnd_from_target(target)?;
        if unsafe { IsIconic(hwnd).as_bool() } {
            focus_window(hwnd);
        }
        let measured = self.measure_hwnd(hwnd, Some(target.pid))?;

        if kind == ActionKind::PressKeys {
            let keys = action.keys.as_ref().ok_or(DesktopError::NotActionable)?;
            Self::press_keys(hwnd, keys)?;
            return Ok(Dispatched::WindowEvent);
        }

        if kind == ActionKind::Drag {
            let start = action.point.ok_or(DesktopError::NotActionable)?;
            let end = action.to_point.ok_or(DesktopError::NotActionable)?;
            focus_window(hwnd);
            Self::drag_points(
                measured.bounds.x + start.x,
                measured.bounds.y + start.y,
                measured.bounds.x + end.x,
                measured.bounds.y + end.y,
            )?;
            return Ok(Dispatched::WindowEvent);
        }

        // Element-targeted path (preferred over coordinate actions).
        if let Some(uid) = uid {
            return with_uia(|uia| {
                let root =
                    unsafe { uia.ElementFromHandle(hwnd) }.map_err(|_| DesktopError::TargetGone)?;
                let walker = unsafe { uia.ControlViewWalker() }
                    .map_err(|err| DesktopError::Failed(format!("UIA ControlViewWalker: {err}")))?;
                let (element, bounds, is_password) = self.resolve_uia_element(&walker, &root, uid)?;
                if is_password {
                    return Err(DesktopError::NotActionable);
                }
                let center = bounds
                    .filter(|b| b.width > 0.0 && b.height > 0.0)
                    .map(|b| (b.x + b.width / 2.0, b.y + b.height / 2.0));
                if let Some((cx, cy)) = center {
                    let _ = Self::move_cursor_human(cx, cy);
                }

                match kind {
                    ActionKind::Click => {
                        if try_uia_click(&element) {
                            return Ok(Dispatched::AccessibilityAction);
                        }
                        if let Some((cx, cy)) = center {
                            focus_window(hwnd);
                            Self::click_point(cx, cy, false, false)?;
                            return Ok(Dispatched::WindowEvent);
                        }
                        Err(DesktopError::NotActionable)
                    }
                    ActionKind::DoubleClick => {
                        if let Some((cx, cy)) = center {
                            focus_window(hwnd);
                            Self::click_point(cx, cy, false, true)?;
                            return Ok(Dispatched::WindowEvent);
                        }
                        if try_uia_invoke(&element) {
                            let _ = try_uia_invoke(&element);
                            return Ok(Dispatched::AccessibilityAction);
                        }
                        Err(DesktopError::NotActionable)
                    }
                    ActionKind::RightClick => {
                        let (cx, cy) = center.ok_or(DesktopError::NotActionable)?;
                        focus_window(hwnd);
                        Self::click_point(cx, cy, true, false)?;
                        Ok(Dispatched::WindowEvent)
                    }
                    ActionKind::Select => {
                        if try_uia_select(&element, &walker, action.option.as_deref()) {
                            return Ok(Dispatched::AccessibilityAction);
                        }
                        if let Some((cx, cy)) = center {
                            focus_window(hwnd);
                            Self::click_point(cx, cy, false, false)?;
                            return Ok(Dispatched::WindowEvent);
                        }
                        Err(DesktopError::NotActionable)
                    }
                    ActionKind::SetValue => {
                        let text = action.text.as_deref().ok_or(DesktopError::NotActionable)?;
                        if try_uia_set_value(&element, text) {
                            return Ok(Dispatched::AccessibilityAction);
                        }
                        // Fallback for Chromium/Electron/WeChat/Feishu rich inputs:
                        // bring window forward, focus/click element, and paste/type.
                        focus_window(hwnd);
                        if unsafe { element.SetFocus() }.is_err() {
                            if let Some((cx, cy)) = center {
                                Self::click_point(cx, cy, false, false)?;
                            } else {
                                return Err(DesktopError::NotActionable);
                            }
                        } else if let Some((cx, cy)) = center {
                            // Some Electron/WeChat inputs acknowledge SetFocus without placing caret.
                            let _ = Self::click_point(cx, cy, false, false);
                        }
                        Self::select_all_and_type(hwnd, text)?;
                        Ok(Dispatched::WindowEvent)
                    }
                    ActionKind::Scroll => {
                        let scroll = action.scroll.ok_or(DesktopError::NotActionable)?;
                        if try_uia_scroll(&element, scroll.dx, scroll.dy) {
                            return Ok(Dispatched::AccessibilityAction);
                        }
                        let (cx, cy) = center.unwrap_or((
                            measured.bounds.x + measured.bounds.width / 2.0,
                            measured.bounds.y + measured.bounds.height / 2.0,
                        ));
                        focus_window(hwnd);
                        Self::scroll_at_point(cx, cy, scroll.dx, scroll.dy)?;
                        Ok(Dispatched::WindowEvent)
                    }
                    ActionKind::PressKeys | ActionKind::Drag => unreachable!("handled above"),
                }
            });
        }

        // Coordinate-targeted path (already validated against live bounds by policy.rs).
        let point = action.point.ok_or(DesktopError::ElementNotFound)?;
        let sx = measured.bounds.x + point.x;
        let sy = measured.bounds.y + point.y;
        focus_window(hwnd);
        match kind {
            ActionKind::Click => Self::click_point(sx, sy, false, false)?,
            ActionKind::DoubleClick => Self::click_point(sx, sy, false, true)?,
            ActionKind::RightClick => Self::click_point(sx, sy, true, false)?,
            ActionKind::Select => Self::click_point(sx, sy, false, false)?,
            ActionKind::SetValue => {
                let text = action.text.as_deref().ok_or(DesktopError::NotActionable)?;
                Self::click_point(sx, sy, false, false)?;
                thread::sleep(Duration::from_millis(40));
                Self::select_all_and_type(hwnd, text)?;
            }
            ActionKind::Scroll => {
                let scroll = action.scroll.ok_or(DesktopError::NotActionable)?;
                Self::scroll_at_point(sx, sy, scroll.dx, scroll.dy)?;
            }
            ActionKind::PressKeys | ActionKind::Drag => unreachable!("handled above"),
        }
        Ok(Dispatched::WindowEvent)
    }

    fn self_pids(&self) -> Vec<i32> {
        let own = std::process::id();
        let mut pids = vec![own as i32];
        if let Some(parent) = parent_pid_windows(own) {
            if parent > 0 && parent as i32 != own as i32 {
                pids.push(parent as i32);
            }
        }
        pids
    }
}

struct ElementSnapshot {
    role: &'static str,
    label: Option<String>,
    value: Option<String>,
    has_value: bool,
    enabled: bool,
    focused: bool,
    is_offscreen: bool,
    bounds: Option<Rect>,
    flags: UiaPatternFlags,
    control_type_id: i32,
}

struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    fn enter() -> Result<Self, DesktopError> {
        let hr: HRESULT = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if hr == S_OK || hr == S_FALSE {
            Ok(Self {
                should_uninit: true,
            })
        } else if hr == RPC_E_CHANGED_MODE {
            Ok(Self {
                should_uninit: false,
            })
        } else {
            Err(DesktopError::Failed(format!("CoInitializeEx failed: {hr:?}")))
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe { CoUninitialize() };
        }
    }
}

fn with_uia<T>(f: impl FnOnce(&IUIAutomation) -> Result<T, DesktopError>) -> Result<T, DesktopError> {
    let _guard = ComGuard::enter()?;
    let uia: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
            .map_err(|err| DesktopError::Failed(format!("CUIAutomation unavailable: {err}")))?;
    f(&uia)
}

fn read_element_snapshot(element: &IUIAutomationElement) -> ElementSnapshot {
    let control_type_id = unsafe { element.CurrentControlType() }
        .map(|ct| ct.0)
        .unwrap_or(0);
    let role = uia_control_type_role(control_type_id);
    let label = unsafe { element.CurrentName() }
        .ok()
        .map(|s| s.to_string())
        .map(|s| s.chars().take(MAX_LABEL_CHARS).collect::<String>())
        .filter(|s| !s.trim().is_empty());
    let enabled = unsafe { element.CurrentIsEnabled() }
        .map(|b| b.as_bool())
        .unwrap_or(true);
    let focused = unsafe { element.CurrentHasKeyboardFocus() }
        .map(|b| b.as_bool())
        .unwrap_or(false);
    let is_offscreen = unsafe { element.CurrentIsOffscreen() }
        .map(|b| b.as_bool())
        .unwrap_or(false);
    let is_password = unsafe { element.CurrentIsPassword() }
        .map(|b| b.as_bool())
        .unwrap_or(false);
    let bounds = unsafe { element.CurrentBoundingRectangle() }.ok().and_then(|r| {
        let width = f64::from(r.right - r.left);
        let height = f64::from(r.bottom - r.top);
        if width > 0.0 && height > 0.0 {
            Some(Rect {
                x: f64::from(r.left),
                y: f64::from(r.top),
                width,
                height,
            })
        } else {
            None
        }
    });

    let invoke =
        unsafe { element.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) }
            .is_ok();
    let toggle =
        unsafe { element.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) }
            .is_ok();
    let selection_item = unsafe {
        element.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
    }
    .is_ok();
    let expand_collapse = unsafe {
        element.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(
            UIA_ExpandCollapsePatternId,
        )
    }
    .is_ok();
    let scroll =
        unsafe { element.GetCurrentPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId) }
            .is_ok();
    let value_pattern =
        unsafe { element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }.ok();
    let value_exists = value_pattern.is_some();
    let value_read_only = value_pattern
        .as_ref()
        .and_then(|p| unsafe { p.CurrentIsReadOnly() }.ok())
        .map(|b| b.as_bool())
        .unwrap_or(false);
    // Read short safe values only for non-password controls.
    let value = if is_password {
        None
    } else {
        value_pattern
            .as_ref()
            .and_then(|p| unsafe { p.CurrentValue() }.ok())
            .map(|s| s.to_string())
            .map(|s| s.chars().take(MAX_LABEL_CHARS).collect::<String>())
            .filter(|s| !s.trim().is_empty())
    };

    let flags = UiaPatternFlags {
        invoke,
        toggle,
        selection_item,
        expand_collapse,
        value: value_exists,
        value_read_only,
        scroll,
        is_password,
    };

    ElementSnapshot {
        role,
        label,
        value,
        has_value: value_exists,
        enabled,
        focused,
        is_offscreen,
        bounds,
        flags,
        control_type_id,
    }
}

fn try_uia_invoke(element: &IUIAutomationElement) -> bool {
    if let Ok(pattern) =
        unsafe { element.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) }
    {
        return unsafe { pattern.Invoke() }.is_ok();
    }
    false
}

fn try_uia_click(element: &IUIAutomationElement) -> bool {
    if try_uia_invoke(element) {
        return true;
    }
    if let Ok(pattern) =
        unsafe { element.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) }
    {
        if unsafe { pattern.Toggle() }.is_ok() {
            return true;
        }
    }
    if let Ok(pattern) = unsafe {
        element.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
    } {
        if unsafe { pattern.Select() }.is_ok() {
            return true;
        }
    }
    if let Ok(pattern) = unsafe {
        element.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(
            UIA_ExpandCollapsePatternId,
        )
    } {
        let state = unsafe { pattern.CurrentExpandCollapseState() }.ok();
        let res = if state == Some(ExpandCollapseState_Expanded) {
            unsafe { pattern.Collapse() }
        } else {
            unsafe { pattern.Expand() }
        };
        if res.is_ok() {
            return true;
        }
    }
    false
}

fn try_uia_select(
    element: &IUIAutomationElement,
    walker: &IUIAutomationTreeWalker,
    option: Option<&str>,
) -> bool {
    if let Ok(pattern) = unsafe {
        element.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
    } {
        if unsafe { pattern.Select() }.is_ok() {
            return true;
        }
    }
    let Some(wanted) = option
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
    else {
        return false;
    };
    if let Ok(expand) = unsafe {
        element.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(
            UIA_ExpandCollapsePatternId,
        )
    } {
        let _ = unsafe { expand.Expand() };
    }
    let mut child_opt = unsafe { walker.GetFirstChildElement(element).ok() };
    let mut checked = 0usize;
    while let Some(child) = child_opt {
        if checked >= 128 {
            break;
        }
        checked += 1;
        let name = unsafe { child.CurrentName() }
            .ok()
            .map(|s| s.to_string().trim().to_ascii_lowercase())
            .unwrap_or_default();
        if name == wanted {
            if let Ok(sel) = unsafe {
                child.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                    UIA_SelectionItemPatternId,
                )
            } {
                if unsafe { sel.Select() }.is_ok() {
                    return true;
                }
            }
        }
        child_opt = unsafe { walker.GetNextSiblingElement(&child).ok() };
    }
    false
}

fn try_uia_set_value(element: &IUIAutomationElement, text: &str) -> bool {
    let Ok(pattern) =
        (unsafe { element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) })
    else {
        return false;
    };
    if unsafe { pattern.CurrentIsReadOnly() }
        .map(|b| b.as_bool())
        .unwrap_or(true)
    {
        return false;
    }
    let bstr = BSTR::from(text);
    unsafe { pattern.SetValue(&bstr) }.is_ok()
}

fn try_uia_scroll(element: &IUIAutomationElement, dx: f64, dy: f64) -> bool {
    let Ok(pattern) =
        (unsafe { element.GetCurrentPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId) })
    else {
        return false;
    };
    let amount = |delta: f64| -> ScrollAmount {
        if delta == 0.0 {
            ScrollAmount_NoAmount
        } else if delta >= 200.0 {
            ScrollAmount_LargeIncrement
        } else if delta > 0.0 {
            ScrollAmount_SmallIncrement
        } else if delta <= -200.0 {
            ScrollAmount_LargeDecrement
        } else {
            ScrollAmount_SmallDecrement
        }
    };
    unsafe { pattern.Scroll(amount(dx), amount(dy)) }.is_ok()
}

fn window_pid(hwnd: HWND) -> i32 {
    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    pid as i32
}

fn window_title(hwnd: HWND) -> String {
    let len = unsafe { GetWindowTextLengthW(hwnd) };
    if len <= 0 {
        return String::new();
    }
    let mut buf = vec![0u16; (len as usize) + 1];
    let written = unsafe { GetWindowTextW(hwnd, &mut buf) };
    if written <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..written as usize])
}

fn is_window_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: u32 = 0;
    let res = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut c_void,
            size_of::<u32>() as u32,
        )
    };
    res.is_ok() && cloaked != 0
}

fn window_bounds(hwnd: HWND) -> Option<Rect> {
    let mut rect = RECT::default();
    let dwm_ok = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut RECT as *mut c_void,
            size_of::<RECT>() as u32,
        )
        .is_ok()
    };
    if !dwm_ok && unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
        return None;
    }
    Some(Rect {
        x: f64::from(rect.left),
        y: f64::from(rect.top),
        width: f64::from(rect.right - rect.left),
        height: f64::from(rect.bottom - rect.top),
    })
}

fn window_normal_bounds(hwnd: HWND) -> Option<Rect> {
    let mut placement = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    if unsafe { GetWindowPlacement(hwnd, &mut placement) }.is_err() {
        return None;
    }
    let r = placement.rcNormalPosition;
    let width = f64::from(r.right - r.left);
    let height = f64::from(r.bottom - r.top);
    if width < 1.0 || height < 1.0 {
        return None;
    }
    Some(Rect {
        x: f64::from(r.left),
        y: f64::from(r.top),
        width,
        height,
    })
}

fn virtual_screen_rect() -> Result<Rect, DesktopError> {
    let x = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
    let y = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
    let width = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
    let height = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
    if width < 1 || height < 1 {
        return Err(DesktopError::Failed(
            "virtual screen metrics unavailable".into(),
        ));
    }
    Ok(Rect {
        x: f64::from(x),
        y: f64::from(y),
        width: f64::from(width),
        height: f64::from(height),
    })
}

/// Reliable Win32 foreground activation: restores minimized windows and bridges
/// Windows' foreground lock via `AttachThreadInput` + `BringWindowToTop` +
/// Alt-tap fallback so occluded windows actually move in front of every other window.
fn focus_window(hwnd: HWND) {
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
            thread::sleep(Duration::from_millis(60));
        }
        if GetForegroundWindow() == hwnd {
            return;
        }
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let cur_tid = GetCurrentThreadId();
        let fg_hwnd = GetForegroundWindow();
        let fg_tid = if !fg_hwnd.0.is_null() {
            GetWindowThreadProcessId(fg_hwnd, None)
        } else {
            0
        };
        let target_tid = GetWindowThreadProcessId(hwnd, None);

        let attached_fg = fg_tid != 0 && fg_tid != cur_tid
            && AttachThreadInput(cur_tid, fg_tid, true).as_bool();
        let attached_target = target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid
            && AttachThreadInput(cur_tid, target_tid, true).as_bool();

        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);

        // If Windows still blocked SetForegroundWindow, a synthetic Alt tap
        // releases the foreground lock without changing app state.
        if GetForegroundWindow() != hwnd {
            let alt_tap = [vk_input(VK_MENU, false), vk_input(VK_MENU, true)];
            let _ = SendInput(&alt_tap, size_of::<INPUT>() as i32);
            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
        }

        if attached_target {
            let _ = AttachThreadInput(cur_tid, target_tid, false);
        }
        if attached_fg {
            let _ = AttachThreadInput(cur_tid, fg_tid, false);
        }
        thread::sleep(Duration::from_millis(60));
    }
}

fn known_folder_path(folder_id: &windows::core::GUID) -> Option<PathBuf> {
    unsafe {
        let raw = SHGetKnownFolderPath(folder_id, KF_FLAG_DEFAULT, None).ok()?;
        let path_str = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0 as *const c_void));
        path_str.filter(|s| !s.is_empty()).map(PathBuf::from)
    }
}

fn scan_shortcuts_dir(
    dir: &Path,
    source: &str,
    max_depth: usize,
    seen: &mut HashSet<String>,
    out: &mut Vec<LaunchableApp>,
) {
    if !dir.is_dir() || out.len() >= MAX_DISCOVERED_APPS {
        return;
    }
    for entry in WalkDir::new(dir)
        .max_depth(max_depth)
        .follow_links(false)
        .into_iter()
        .flatten()
    {
        if out.len() >= MAX_DISCOVERED_APPS {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        let ext_lower = ext.to_ascii_lowercase();
        if !matches!(ext_lower.as_str(), "lnk" | "exe" | "url" | "appref-ms") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let name = stem.trim();
        if name.is_empty() {
            continue;
        }
        let lower_name = name.to_lowercase();
        if lower_name.contains("uninstall") || lower_name.contains("卸载") {
            continue;
        }
        if seen.insert(lower_name) {
            out.push(LaunchableApp {
                name: name.to_string(),
                target: path.to_string_lossy().to_string(),
                source: source.to_string(),
            });
        }
    }
}

fn scan_registry_app_paths(root: HKEY, seen: &mut HashSet<String>, out: &mut Vec<LaunchableApp>) {
    if out.len() >= MAX_DISCOVERED_APPS {
        return;
    }
    let mut base_key = HKEY::default();
    if unsafe {
        RegOpenKeyExW(
            root,
            w!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths"),
            Some(0),
            KEY_READ,
            &mut base_key,
        )
    }
    .is_err()
    {
        return;
    }

    let mut index = 0u32;
    let mut name_buf = [0u16; 260];
    while out.len() < MAX_DISCOVERED_APPS {
        let mut name_len = name_buf.len() as u32;
        if unsafe {
            RegEnumKeyExW(
                base_key,
                index,
                Some(PWSTR(name_buf.as_mut_ptr())),
                &mut name_len,
                None,
                None,
                None,
                None,
            )
        }
        .is_err()
        {
            break;
        }
        index += 1;
        let subkey_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
        let stem = subkey_name
            .strip_suffix(".exe")
            .or_else(|| subkey_name.strip_suffix(".EXE"))
            .unwrap_or(&subkey_name)
            .trim();
        if stem.is_empty() {
            continue;
        }
        let lower_stem = stem.to_lowercase();
        if seen.contains(&lower_stem) {
            continue;
        }

        let wide_sub: Vec<u16> = subkey_name
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let mut sub_key = HKEY::default();
        if unsafe {
            RegOpenKeyExW(
                base_key,
                PCWSTR(wide_sub.as_ptr()),
                Some(0),
                KEY_READ,
                &mut sub_key,
            )
        }
        .is_ok()
        {
            let mut value_type = REG_VALUE_TYPE::default();
            let mut data_buf = [0u8; 1024];
            let mut data_len = data_buf.len() as u32;
            let resolved = if unsafe {
                RegQueryValueExW(
                    sub_key,
                    PCWSTR::null(),
                    None,
                    Some(&mut value_type),
                    Some(data_buf.as_mut_ptr()),
                    Some(&mut data_len),
                )
            }
            .is_ok()
                && (value_type == REG_SZ || value_type == REG_EXPAND_SZ)
                && data_len >= 2
            {
                let u16_slice = unsafe {
                    std::slice::from_raw_parts(
                        data_buf.as_ptr() as *const u16,
                        (data_len as usize) / 2,
                    )
                };
                let end = u16_slice
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(u16_slice.len());
                let raw_path = String::from_utf16_lossy(&u16_slice[..end]);
                raw_path.trim().trim_matches('"').to_string()
            } else {
                String::new()
            };
            unsafe {
                let _ = RegCloseKey(sub_key);
            }
            if !resolved.is_empty() && seen.insert(lower_stem) {
                out.push(LaunchableApp {
                    name: stem.to_string(),
                    target: resolved,
                    source: "registry".into(),
                });
            }
        }
    }
    unsafe {
        let _ = RegCloseKey(base_key);
    }
}

/// Discover Desktop shortcuts (user + public, including OneDrive Desktop via
/// KnownFolder), Start Menu shortcuts (user + all users), and Registry App Paths.
fn discover_windows_apps() -> Vec<LaunchableApp> {
    let mut apps = Vec::new();
    let mut seen = HashSet::new();

    if let Some(user_desktop) = known_folder_path(&FOLDERID_Desktop) {
        scan_shortcuts_dir(&user_desktop, "desktop", 2, &mut seen, &mut apps);
    }
    if let Some(home_desktop) = dirs::desktop_dir() {
        scan_shortcuts_dir(&home_desktop, "desktop", 2, &mut seen, &mut apps);
    }
    if let Some(public_desktop) = known_folder_path(&FOLDERID_PublicDesktop) {
        scan_shortcuts_dir(&public_desktop, "desktop", 2, &mut seen, &mut apps);
    }
    if let Some(user_programs) = known_folder_path(&FOLDERID_Programs) {
        scan_shortcuts_dir(&user_programs, "start-menu", 3, &mut seen, &mut apps);
    }
    if let Some(common_programs) = known_folder_path(&FOLDERID_CommonPrograms) {
        scan_shortcuts_dir(&common_programs, "start-menu", 3, &mut seen, &mut apps);
    }
    scan_registry_app_paths(HKEY_CURRENT_USER, &mut seen, &mut apps);
    scan_registry_app_paths(HKEY_LOCAL_MACHINE, &mut seen, &mut apps);

    apps
}

fn shell_open(target: &str) -> Result<(), DesktopError> {
    let wide: Vec<u16> = target.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (result.0 as isize) <= 32 {
        return Err(DesktopError::Failed(format!(
            "ShellExecuteW failed to open target (code {})",
            result.0 as isize
        )));
    }
    Ok(())
}

fn read_clipboard_text() -> Option<String> {
    unsafe {
        if OpenClipboard(None).is_err() {
            return None;
        }
        let text = GetClipboardData(u32::from(CF_UNICODETEXT.0)).ok().and_then(|handle| {
            let hglobal = HGLOBAL(handle.0);
            let ptr = GlobalLock(hglobal) as *const u16;
            if ptr.is_null() {
                return None;
            }
            let mut len = 0usize;
            while *ptr.add(len) != 0 && len < 65_536 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(ptr, len);
            let value = String::from_utf16_lossy(slice);
            let _ = GlobalUnlock(hglobal);
            Some(value)
        });
        let _ = CloseClipboard();
        text
    }
}

fn set_clipboard_text(text: &str) -> Result<(), DesktopError> {
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = wide.len() * size_of::<u16>();
    unsafe {
        OpenClipboard(None)
            .map_err(|_| DesktopError::Failed("OpenClipboard failed".into()))?;
        let _ = EmptyClipboard();
        let hglobal = match GlobalAlloc(GMEM_MOVEABLE, bytes) {
            Ok(mem) => mem,
            Err(_) => {
                let _ = CloseClipboard();
                return Err(DesktopError::Failed("GlobalAlloc failed".into()));
            }
        };
        let ptr = GlobalLock(hglobal) as *mut u16;
        if ptr.is_null() {
            let _ = GlobalFree(Some(hglobal));
            let _ = CloseClipboard();
            return Err(DesktopError::Failed("GlobalLock failed".into()));
        }
        copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        let _ = GlobalUnlock(hglobal);
        if SetClipboardData(u32::from(CF_UNICODETEXT.0), Some(HANDLE(hglobal.0))).is_err() {
            let _ = GlobalFree(Some(hglobal));
            let _ = CloseClipboard();
            return Err(DesktopError::Failed("SetClipboardData failed".into()));
        }
        let _ = CloseClipboard();
    }
    Ok(())
}

fn mouse_input(
    dx: i32,
    dy: i32,
    mouse_data: u32,
    flags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS,
) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: mouse_data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn vk_input(vk: u16, key_up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: 0,
                dwFlags: if key_up {
                    KEYEVENTF_KEYUP
                } else {
                    Default::default()
                },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn unicode_input(code_unit: u16, key_up: bool) -> INPUT {
    let flags = if key_up {
        KEYEVENTF_UNICODE | KEYEVENTF_KEYUP
    } else {
        KEYEVENTF_UNICODE
    };
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0),
                wScan: code_unit,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send_inputs(inputs: &[INPUT]) -> Result<(), DesktopError> {
    if inputs.is_empty() {
        return Ok(());
    }
    let sent = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        return Err(DesktopError::Failed(
            "SendInput was blocked (possibly by UIPI)".into(),
        ));
    }
    Ok(())
}

fn current_process_integrity_rid() -> Option<u32> {
    let process = unsafe { GetCurrentProcess() };
    token_integrity_rid(process)
}

fn token_integrity_rid(process: HANDLE) -> Option<u32> {
    let mut token = HANDLE::default();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) }.is_err() {
        return None;
    }
    struct HandleGuard(HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    let _token_guard = HandleGuard(token);

    let mut needed: u32 = 0;
    let first = unsafe { GetTokenInformation(token, TokenIntegrityLevel, None, 0, &mut needed) };
    if first.is_ok() || needed == 0 {
        return None;
    }
    let err = windows::core::Error::from_thread();
    if err.code() != ERROR_INSUFFICIENT_BUFFER.to_hresult() {
        return None;
    }

    let mut buffer = vec![0u8; needed as usize];
    if unsafe {
        GetTokenInformation(
            token,
            TokenIntegrityLevel,
            Some(buffer.as_mut_ptr() as *mut c_void),
            needed,
            &mut needed,
        )
    }
    .is_err()
    {
        return None;
    }

    let label = unsafe { &*(buffer.as_ptr() as *const TOKEN_MANDATORY_LABEL) };
    let sid = label.Label.Sid;
    if sid.0.is_null() {
        return None;
    }
    let count_ptr = unsafe { GetSidSubAuthorityCount(sid) };
    if count_ptr.is_null() {
        return None;
    }
    let count = unsafe { *count_ptr };
    if count == 0 {
        return None;
    }
    let rid_ptr = unsafe { GetSidSubAuthority(sid, u32::from(count - 1)) };
    if rid_ptr.is_null() {
        return None;
    }
    Some(unsafe { *rid_ptr })
}

fn query_process_identity(pid: i32, own_integrity_rid: u32) -> (String, String, bool) {
    let handle = match unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid as u32) }
    {
        Ok(h) => h,
        Err(_) => {
            return (String::new(), String::new(), true);
        }
    };
    struct HandleGuard(HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    let _guard = HandleGuard(handle);

    let mut buf = vec![0u16; 512];
    let mut len = buf.len() as u32;
    let path = if unsafe {
        QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
    }
    .is_ok()
    {
        String::from_utf16_lossy(&buf[..len as usize])
    } else {
        String::new()
    };
    let (app_name, app_key) = extract_process_names(&path);
    let elevated = token_integrity_rid(handle)
        .map(|rid| is_elevated_integrity_rid(rid, own_integrity_rid))
        .unwrap_or(false);
    (app_name, app_key, elevated)
}

fn parent_pid_windows(own_pid: u32) -> Option<u32> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }.ok()?;
    struct HandleGuard(HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    let _guard = HandleGuard(snapshot);

    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snapshot, &mut entry) }.is_err() {
        return None;
    }
    loop {
        if entry.th32ProcessID == own_pid {
            return Some(entry.th32ParentProcessID);
        }
        if unsafe { Process32NextW(snapshot, &mut entry) }.is_err() {
            return None;
        }
    }
}
