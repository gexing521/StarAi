//! Same-PID popup, context menu, dropdown, and modal dialog discovery on Windows.
//!
//! Many desktop apps render context menus (`#32768`), combo popups, Electron
//! menus, and modal dialogs as separate top-level `WS_POPUP` HWNDs owned by the
//! same process. Including them during inspection — while strictly verifying PID
//! ownership before any action — removes the single-window blind spot without
//! widening authority across processes.

use std::ffi::c_void;

use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindow, GetWindowLongW, GetWindowThreadProcessId, IsIconic,
    IsWindow, IsWindowVisible, GWL_EXSTYLE, GWL_STYLE, GW_OWNER, WS_EX_TOOLWINDOW, WS_POPUP,
};

use super::{is_window_cloaked, window_bounds};

const MAX_POPUPS: usize = 6;

fn window_class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    if len <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..len as usize])
}

/// Enumerate visible same-PID popup/menu/dialog windows associated with `primary`.
pub(super) fn find_same_pid_popups(primary: HWND, pid: i32) -> Vec<HWND> {
    struct State {
        primary: HWND,
        pid: i32,
        found: Vec<HWND>,
    }

    unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam.0 as *mut State);
        if state.found.len() >= MAX_POPUPS {
            return BOOL(0);
        }
        if hwnd == state.primary
            || !IsWindowVisible(hwnd).as_bool()
            || IsIconic(hwnd).as_bool()
            || is_window_cloaked(hwnd)
        {
            return BOOL(1);
        }
        let mut win_pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut win_pid));
        if win_pid as i32 != state.pid {
            return BOOL(1);
        }
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let owner = GetWindow(hwnd, GW_OWNER).unwrap_or(HWND(std::ptr::null_mut()));
        let class_name = window_class_name(hwnd);
        let is_menu_or_popup = class_name == "#32768"
            || owner == state.primary
            || (style & WS_POPUP.0) != 0
            || (ex_style & WS_EX_TOOLWINDOW.0) != 0;
        if !is_menu_or_popup {
            return BOOL(1);
        }
        if let Some(bounds) = window_bounds(hwnd) {
            if bounds.width >= 8.0 && bounds.height >= 8.0 {
                state.found.push(hwnd);
            }
        }
        BOOL(1)
    }

    let mut state = State {
        primary,
        pid,
        found: Vec::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(callback), LPARAM(&mut state as *mut State as isize));
    }
    state.found
}

/// Re-verify that a popup HWND from a scoped `uid` is still alive, visible, and
/// owned by the exact granted `expected_pid`.
pub(super) fn verify_same_pid_popup(raw_hwnd: u64, expected_pid: i32) -> Option<HWND> {
    if raw_hwnd == 0 {
        return None;
    }
    let hwnd = HWND(raw_hwnd as usize as *mut c_void);
    if !unsafe { IsWindow(Some(hwnd)).as_bool() }
        || !unsafe { IsWindowVisible(hwnd).as_bool() }
        || is_window_cloaked(hwnd)
    {
        return None;
    }
    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    if pid as i32 != expected_pid {
        return None;
    }
    Some(hwnd)
}
