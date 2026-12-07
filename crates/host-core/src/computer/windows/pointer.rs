//! Mouse messages are scoped to the granted window; never move the OS cursor.
use super::super::windows_pointer::{pack_point, screen_point};
use super::super::{
    backend::DesktopError,
    motion::{
        plan_human_drag, CLICK_HOLD_MS, DOUBLE_CLICK_GAP_MS, DRAG_HOLD_BEFORE_MOVE_MS,
        SETTLE_BEFORE_CLICK_MS, SETTLE_BEFORE_RELEASE_MS, SETTLE_BEFORE_SCROLL_MS,
    },
    windows_logic::{horizontal_wheel_delta, vertical_wheel_delta},
};
use std::{thread, time::Duration};
use windows::Win32::{
    Foundation::{HWND, LPARAM, POINT, WPARAM},
    Graphics::Gdi::ScreenToClient,
    UI::WindowsAndMessaging::{
        ChildWindowFromPointEx, IsChild, IsWindow, PostMessageW, CWP_SKIPDISABLED,
        CWP_SKIPINVISIBLE, CWP_SKIPTRANSPARENT, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP,
        WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_RBUTTONUP,
    },
};

fn client_point(hwnd: HWND, point: POINT) -> Result<POINT, DesktopError> {
    let mut client = point;
    if !unsafe { ScreenToClient(hwnd, &mut client) }.as_bool() {
        return Err(DesktopError::TargetGone);
    }
    Ok(client)
}

/// Descend inside the granted HWND, independent of which app covers it.
fn recipient(root: HWND, point: POINT) -> Result<HWND, DesktopError> {
    let mut hwnd = root;
    for _ in 0..32 {
        let local = client_point(hwnd, point)?;
        let child = unsafe {
            ChildWindowFromPointEx(
                hwnd,
                local,
                CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT,
            )
        };
        if child.0.is_null() || child == hwnd {
            return Ok(hwnd);
        }
        if !unsafe { IsChild(root, child) }.as_bool() {
            return Err(DesktopError::TargetGone);
        }
        hwnd = child;
    }
    Err(DesktopError::NotActionable)
}

fn post(
    root: HWND,
    hwnd: HWND,
    msg: u32,
    flags: usize,
    point: POINT,
    screen: bool,
) -> Result<(), DesktopError> {
    if !unsafe { IsWindow(Some(root)) }.as_bool()
        || (hwnd != root && !unsafe { IsChild(root, hwnd) }.as_bool())
    {
        return Err(DesktopError::TargetGone);
    }
    let point = if screen {
        point
    } else {
        client_point(hwnd, point)?
    };
    let packed = pack_point(point.x, point.y)?;
    unsafe { PostMessageW(Some(hwnd), msg, WPARAM(flags), LPARAM(packed)) }
        .map_err(|error| DesktopError::Failed(format!("window pointer message rejected: {error}")))
}

fn point(x: f64, y: f64) -> Result<POINT, DesktopError> {
    let (x, y) = screen_point(x, y)?;
    Ok(POINT { x, y })
}

pub(super) fn hover(root: HWND, x: f64, y: f64) -> Result<(), DesktopError> {
    let at = point(x, y)?;
    let hwnd = recipient(root, at)?;
    post(root, hwnd, WM_MOUSEMOVE, 0, at, false)?;
    thread::sleep(Duration::from_millis(40));
    Ok(())
}

pub(super) fn click(
    root: HWND,
    x: f64,
    y: f64,
    right: bool,
    double: bool,
) -> Result<(), DesktopError> {
    let at = point(x, y)?;
    let hwnd = recipient(root, at)?;
    let (down, up, held) = if right {
        (WM_RBUTTONDOWN, WM_RBUTTONUP, 2)
    } else {
        (WM_LBUTTONDOWN, WM_LBUTTONUP, 1)
    };
    post(root, hwnd, WM_MOUSEMOVE, 0, at, false)?;
    thread::sleep(Duration::from_millis(SETTLE_BEFORE_CLICK_MS));
    post(root, hwnd, down, held, at, false)?;
    thread::sleep(Duration::from_millis(CLICK_HOLD_MS));
    post(root, hwnd, up, 0, at, false)?;
    if double && !right {
        thread::sleep(Duration::from_millis(DOUBLE_CLICK_GAP_MS));
        post(root, hwnd, WM_LBUTTONDBLCLK, 1, at, false)?;
        thread::sleep(Duration::from_millis(CLICK_HOLD_MS));
        post(root, hwnd, WM_LBUTTONUP, 0, at, false)?;
    }
    Ok(())
}

pub(super) fn triple_click(root: HWND, x: f64, y: f64) -> Result<(), DesktopError> {
    let at = point(x, y)?;
    let hwnd = recipient(root, at)?;
    post(root, hwnd, WM_MOUSEMOVE, 0, at, false)?;
    thread::sleep(Duration::from_millis(SETTLE_BEFORE_CLICK_MS));
    post(root, hwnd, WM_LBUTTONDOWN, 1, at, false)?;
    thread::sleep(Duration::from_millis(CLICK_HOLD_MS));
    post(root, hwnd, WM_LBUTTONUP, 0, at, false)?;
    thread::sleep(Duration::from_millis(DOUBLE_CLICK_GAP_MS));
    post(root, hwnd, WM_LBUTTONDBLCLK, 1, at, false)?;
    thread::sleep(Duration::from_millis(CLICK_HOLD_MS));
    post(root, hwnd, WM_LBUTTONUP, 0, at, false)?;
    thread::sleep(Duration::from_millis(DOUBLE_CLICK_GAP_MS));
    post(root, hwnd, WM_LBUTTONDOWN, 1, at, false)?;
    thread::sleep(Duration::from_millis(CLICK_HOLD_MS));
    post(root, hwnd, WM_LBUTTONUP, 0, at, false)?;
    Ok(())
}

pub(super) fn drag(root: HWND, x1: f64, y1: f64, x2: f64, y2: f64) -> Result<(), DesktopError> {
    let start = point(x1, y1)?;
    let end = point(x2, y2)?;
    let hwnd = recipient(root, start)?;
    // Validate both ends before pressing. Keep the same recipient throughout.
    let last = client_point(hwnd, end)?;
    pack_point(last.x, last.y)?;
    post(root, hwnd, WM_MOUSEMOVE, 0, start, false)?;
    post(root, hwnd, WM_LBUTTONDOWN, 1, start, false)?;
    let moved = (|| {
        thread::sleep(Duration::from_millis(DRAG_HOLD_BEFORE_MOVE_MS));
        for wp in plan_human_drag((x1, y1), (x2, y2)) {
            post(root, hwnd, WM_MOUSEMOVE, 1, point(wp.x, wp.y)?, false)?;
            thread::sleep(Duration::from_millis(wp.delay_ms));
        }
        Ok(())
    })();
    // Release even if an intermediate coordinate or message failed.
    thread::sleep(Duration::from_millis(SETTLE_BEFORE_RELEASE_MS));
    let released = post(root, hwnd, WM_LBUTTONUP, 0, end, false);
    moved.and(released)
}

pub(super) fn scroll(root: HWND, x: f64, y: f64, dx: f64, dy: f64) -> Result<(), DesktopError> {
    let at = point(x, y)?;
    let hwnd = recipient(root, at)?;
    thread::sleep(Duration::from_millis(SETTLE_BEFORE_SCROLL_MS));
    for (msg, delta) in [
        (WM_MOUSEWHEEL, vertical_wheel_delta(dy)),
        (WM_MOUSEHWHEEL, horizontal_wheel_delta(dx)),
    ] {
        if delta != 0 {
            // Wheel coordinates are screen-relative, unlike button messages.
            post(root, hwnd, msg, (delta as u16 as usize) << 16, at, true)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::core::w;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, GetCursorPos, PeekMessageW, MSG, PM_REMOVE,
        WINDOW_EX_STYLE, WS_CHILD, WS_POPUP, WS_VISIBLE,
    };

    #[test]
    fn pointer_messages_reach_the_child_without_moving_the_cursor() {
        unsafe {
            let root = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!("StarAI pointer test"),
                WS_POPUP,
                100,
                100,
                200,
                200,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let child = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!("child"),
                WS_CHILD | WS_VISIBLE,
                10,
                10,
                100,
                100,
                Some(root),
                None,
                None,
                None,
            )
            .unwrap();
            let mut before = POINT::default();
            GetCursorPos(&mut before).unwrap();
            click(root, 120.0, 120.0, false, false).unwrap();
            let mut after = POINT::default();
            GetCursorPos(&mut after).unwrap();
            assert_eq!((before.x, before.y), (after.x, after.y));
            let mut messages = Vec::new();
            let mut msg = MSG::default();
            while PeekMessageW(
                &mut msg,
                Some(child),
                WM_MOUSEMOVE,
                WM_MOUSEHWHEEL,
                PM_REMOVE,
            )
            .as_bool()
            {
                messages.push((msg.message, msg.lParam.0));
            }
            assert_eq!(
                messages,
                vec![
                    (WM_MOUSEMOVE, pack_point(10, 10).unwrap()),
                    (WM_LBUTTONDOWN, pack_point(10, 10).unwrap()),
                    (WM_LBUTTONUP, pack_point(10, 10).unwrap()),
                ]
            );
            DestroyWindow(root).unwrap();
            assert!(click(root, 120.0, 120.0, false, false).is_err());
        }
    }
}
