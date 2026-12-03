//! Platform-independent Windows UI Automation, Win32 mapping, and cross-OS
//! app-launch matching logic.
//!
//! Kept outside `#[cfg(target_os = "windows")]` so key-chord parsing, UIA
//! control-type/pattern mapping, UIA container pruning, virtual-desktop
//! coordinate normalization, elevation comparison, clipboard heuristics, and
//! Chinese/English application alias matching are unit-tested on every host OS.

#![allow(dead_code)]

use super::{ActionKind, Rect};

// Standard Win32 Virtual-Key codes (winuser.h).
pub(crate) const VK_BACK: u16 = 0x08;
pub(crate) const VK_TAB: u16 = 0x09;
pub(crate) const VK_RETURN: u16 = 0x0D;
pub(crate) const VK_SHIFT: u16 = 0x10;
pub(crate) const VK_CONTROL: u16 = 0x11;
pub(crate) const VK_MENU: u16 = 0x12; // Alt
pub(crate) const VK_ESCAPE: u16 = 0x1B;
pub(crate) const VK_SPACE: u16 = 0x20;
pub(crate) const VK_PRIOR: u16 = 0x21; // Page Up
pub(crate) const VK_NEXT: u16 = 0x22; // Page Down
pub(crate) const VK_END: u16 = 0x23;
pub(crate) const VK_HOME: u16 = 0x24;
pub(crate) const VK_LEFT: u16 = 0x25;
pub(crate) const VK_UP: u16 = 0x26;
pub(crate) const VK_RIGHT: u16 = 0x27;
pub(crate) const VK_DOWN: u16 = 0x28;
pub(crate) const VK_INSERT: u16 = 0x2D;
pub(crate) const VK_DELETE: u16 = 0x2E;
pub(crate) const VK_F1: u16 = 0x70;
pub(crate) const VK_F4: u16 = 0x73;
pub(crate) const VK_OEM_PLUS: u16 = 0xBB;
pub(crate) const VK_OEM_COMMA: u16 = 0xBC;
pub(crate) const VK_OEM_MINUS: u16 = 0xBD;
pub(crate) const VK_OEM_PERIOD: u16 = 0xBE;
pub(crate) const VK_OEM_2: u16 = 0xBF; // '/'

/// One parsed Windows key chord: ordered modifier virtual keys plus one main key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WindowsKeyChord {
    pub modifiers: Vec<u16>,
    pub key: u16,
}

/// Map a normalized chord like `ctrl+a`, `shift+tab`, or `f5` onto Win32 virtual keys.
///
/// OS-shell modifiers (`win`, `super`, `meta`, `cmd`), `alt+f4`, and
/// `ctrl+alt+delete` are refused so a model cannot escape the granted window
/// or trigger destructive system shortcuts.
pub(crate) fn parse_chord(chord: &str) -> Option<WindowsKeyChord> {
    let mut has_ctrl = false;
    let mut has_shift = false;
    let mut has_alt = false;
    let mut key: Option<u16> = None;

    for part in chord.split('+') {
        let token = part.trim().to_ascii_lowercase();
        match token.as_str() {
            "" => return None,
            "ctrl" | "control" => has_ctrl = true,
            "shift" => has_shift = true,
            "alt" | "option" | "opt" => has_alt = true,
            // Explicitly refuse OS shell / macOS-only modifiers on Windows.
            "win" | "windows" | "super" | "meta" | "cmd" | "command" => return None,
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
    // Never allow Secure Attention Sequence or Alt+F4.
    if has_ctrl && has_alt && key == VK_DELETE {
        return None;
    }
    if has_alt && key == VK_F4 {
        return None;
    }

    let mut modifiers = Vec::new();
    if has_ctrl {
        modifiers.push(VK_CONTROL);
    }
    if has_alt {
        modifiers.push(VK_MENU);
    }
    if has_shift {
        modifiers.push(VK_SHIFT);
    }
    Some(WindowsKeyChord { modifiers, key })
}

pub(crate) fn virtual_key(name: &str) -> Option<u16> {
    if name.len() == 1 {
        let byte = name.as_bytes()[0];
        if byte.is_ascii_lowercase() {
            return Some(u16::from(byte.to_ascii_uppercase()));
        }
        if byte.is_ascii_digit() {
            return Some(u16::from(byte));
        }
    }
    let code = match name {
        "return" | "enter" => VK_RETURN,
        "tab" => VK_TAB,
        "space" => VK_SPACE,
        "backspace" => VK_BACK,
        "insert" | "ins" => VK_INSERT,
        "delete" | "del" => VK_DELETE,
        "escape" | "esc" => VK_ESCAPE,
        "left" => VK_LEFT,
        "up" => VK_UP,
        "right" => VK_RIGHT,
        "down" => VK_DOWN,
        "home" => VK_HOME,
        "end" => VK_END,
        "pageup" | "page_up" | "pgup" => VK_PRIOR,
        "pagedown" | "page_down" | "pgdn" => VK_NEXT,
        "f1" => VK_F1,
        "f2" => VK_F1 + 1,
        "f3" => VK_F1 + 2,
        "f4" => VK_F1 + 3,
        "f5" => VK_F1 + 4,
        "f6" => VK_F1 + 5,
        "f7" => VK_F1 + 6,
        "f8" => VK_F1 + 7,
        "f9" => VK_F1 + 8,
        "f10" => VK_F1 + 9,
        "f11" => VK_F1 + 10,
        "f12" => VK_F1 + 11,
        "plus" | "equal" | "=" => VK_OEM_PLUS,
        "comma" | "," => VK_OEM_COMMA,
        "minus" | "-" => VK_OEM_MINUS,
        "period" | "." => VK_OEM_PERIOD,
        "slash" | "/" => VK_OEM_2,
        _ => return None,
    };
    Some(code)
}

/// Capabilities exposed by a UI Automation element during tree inspection.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct UiaPatternFlags {
    pub invoke: bool,
    pub toggle: bool,
    pub selection_item: bool,
    pub expand_collapse: bool,
    pub value: bool,
    pub value_read_only: bool,
    pub scroll: bool,
    pub is_password: bool,
}

/// Map UIA pattern availability onto our platform-neutral `ActionKind` list.
pub(crate) fn supported_actions(
    flags: UiaPatternFlags,
    control_type_id: i32,
    enabled: bool,
    has_bounds: bool,
) -> Vec<ActionKind> {
    if !enabled {
        return Vec::new();
    }
    let mut actions = Vec::new();
    let clickable_role = matches!(
        control_type_id,
        50000 // Button
        | 50002 // CheckBox
        | 50003 // ComboBox
        | 50005 // Hyperlink
        | 50007 // ListItem
        | 50011 // MenuItem
        | 50013 // RadioButton
        | 50019 // TabItem
        | 50024 // TreeItem
        | 50029 // DataItem
        | 50031 // SplitButton
    );
    if flags.invoke || flags.toggle || flags.expand_collapse || (clickable_role && has_bounds) {
        actions.push(ActionKind::Click);
    }
    // Items in lists, trees, grids, and tabs frequently support double-click
    // (open file/chat) and right-click (context menu) when they have bounds.
    let item_role = matches!(
        control_type_id,
        50007 // ListItem
        | 50019 // TabItem
        | 50024 // TreeItem
        | 50029 // DataItem
    );
    if item_role && has_bounds {
        actions.push(ActionKind::DoubleClick);
        actions.push(ActionKind::RightClick);
    }
    if flags.selection_item {
        if !actions.contains(&ActionKind::Click) {
            actions.push(ActionKind::Click);
        }
        actions.push(ActionKind::Select);
    }
    // Editable text controls (Edit=50004, Document=50030) or writable ValuePattern.
    let editable_role = matches!(control_type_id, 50004 | 50030);
    if !flags.is_password
        && ((flags.value && !flags.value_read_only) || (editable_role && has_bounds))
    {
        if editable_role && has_bounds && !actions.contains(&ActionKind::Click) {
            actions.push(ActionKind::Click);
        }
        actions.push(ActionKind::SetValue);
    }
    if flags.scroll {
        actions.push(ActionKind::Scroll);
    }
    actions
}

/// Decide whether a UIA element carries actionable or readable semantic value
/// worth spending one of the `MAX_NODES` slots on.
///
/// Layout containers (`Pane`, `Group`, `Custom`, `Window`, etc.) are STILL
/// traversed recursively for their children; skipping empty containers keeps
/// Chrome, Electron, WeChat, Feishu, and Office trees from exhausting the node
/// cap on wrapper divs before reaching real buttons and text inputs.
pub(crate) fn should_emit_uia_node(
    control_type_id: i32,
    label: Option<&str>,
    value: Option<&str>,
    has_actions: bool,
    focused: bool,
    is_offscreen: bool,
    has_bounds: bool,
) -> bool {
    if is_offscreen && !focused {
        return false;
    }
    if focused || has_actions {
        return true;
    }
    // Container/chrome roles without actions or focus only clutter the tree.
    let pure_container = matches!(
        control_type_id,
        50008 // List
        | 50009 // Menu
        | 50010 // MenuBar
        | 50014 // ScrollBar
        | 50017 // StatusBar
        | 50018 // Tab
        | 50021 // ToolBar
        | 50023 // Tree
        | 50025 // Custom
        | 50026 // Group
        | 50027 // Thumb
        | 50028 // DataGrid
        | 50032 // Window
        | 50033 // Pane
        | 50034 // Header
        | 50036 // Table
        | 50037 // TitleBar
        | 50038 // Separator
        | 50040 // AppBar
    );
    if pure_container {
        return false;
    }
    let has_text = label.is_some_and(|s| !s.trim().is_empty())
        || value.is_some_and(|s| !s.trim().is_empty());
    has_text && has_bounds
}

/// Map standard `UIA_*ControlTypeId` values (UIAutomationClient.h) onto concise
/// role names.
pub(crate) fn uia_control_type_role(control_type_id: i32) -> &'static str {
    match control_type_id {
        50000 => "Button",
        50001 => "Calendar",
        50002 => "CheckBox",
        50003 => "ComboBox",
        50004 => "Edit",
        50005 => "Hyperlink",
        50006 => "Image",
        50007 => "ListItem",
        50008 => "List",
        50009 => "Menu",
        50010 => "MenuBar",
        50011 => "MenuItem",
        50012 => "ProgressBar",
        50013 => "RadioButton",
        50014 => "ScrollBar",
        50015 => "Slider",
        50016 => "Spinner",
        50017 => "StatusBar",
        50018 => "Tab",
        50019 => "TabItem",
        50020 => "Text",
        50021 => "ToolBar",
        50022 => "ToolTip",
        50023 => "Tree",
        50024 => "TreeItem",
        50025 => "Custom",
        50026 => "Group",
        50027 => "Thumb",
        50028 => "DataGrid",
        50029 => "DataItem",
        50030 => "Document",
        50031 => "SplitButton",
        50032 => "Window",
        50033 => "Pane",
        50034 => "Header",
        50035 => "HeaderItem",
        50036 => "Table",
        50037 => "TitleBar",
        50038 => "Separator",
        50039 => "SemanticZoom",
        50040 => "AppBar",
        _ => "Unknown",
    }
}

/// Convert a physical screen coordinate `(x, y)` into the `[0, 65535]` range
/// expected by `SendInput` with `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK`.
///
/// Works with negative coordinates when secondary monitors sit left of or above
/// the primary monitor.
pub(crate) fn normalize_virtual_desktop_coord(
    x: f64,
    y: f64,
    virtual_screen: Rect,
) -> Option<(i32, i32)> {
    if !x.is_finite()
        || !y.is_finite()
        || !virtual_screen.width.is_finite()
        || !virtual_screen.height.is_finite()
        || virtual_screen.width < 1.0
        || virtual_screen.height < 1.0
    {
        return None;
    }
    let denom_x = (virtual_screen.width - 1.0).max(1.0);
    let denom_y = (virtual_screen.height - 1.0).max(1.0);
    let nx = (((x - virtual_screen.x) * 65_535.0) / denom_x)
        .round()
        .clamp(0.0, 65_535.0) as i32;
    let ny = (((y - virtual_screen.y) * 65_535.0) / denom_y)
        .round()
        .clamp(0.0, 65_535.0) as i32;
    Some((nx, ny))
}

/// Convert a logical scroll delta into Win32 `MOUSEEVENTF_WHEEL` units.
///
/// Positive `dy` scrolls down in the model's convention (matching web/macOS
/// viewport scrolling), whereas Win32 `WHEEL_DELTA` (+120) scrolls *up*, so
/// vertical deltas are inverted here.
pub(crate) fn vertical_wheel_delta(dy: f64) -> i32 {
    if !dy.is_finite() || dy == 0.0 {
        return 0;
    }
    let steps = (dy / 40.0).clamp(-10.0, 10.0);
    let ticks = if steps.abs() < 1.0 {
        steps.signum()
    } else {
        steps.round()
    };
    -(ticks as i32) * 120
}

pub(crate) fn horizontal_wheel_delta(dx: f64) -> i32 {
    if !dx.is_finite() || dx == 0.0 {
        return 0;
    }
    let steps = (dx / 40.0).clamp(-10.0, 10.0);
    let ticks = if steps.abs() < 1.0 {
        steps.signum()
    } else {
        steps.round()
    };
    (ticks as i32) * 120
}

/// UIPI blocks a process from sending input to a window owned by a higher
/// integrity level (e.g., Medium -> High / System).
pub(crate) fn is_elevated_integrity_rid(target_rid: u32, own_rid: u32) -> bool {
    target_rid > own_rid
}

/// Whether `text` should be pasted via the OS clipboard (`Ctrl+V`) rather than
/// synthesized character-by-character with `KEYEVENTF_UNICODE`.
///
/// Chinese/CJK characters, emojis, multi-line text, and longer strings are far
/// more reliable via clipboard paste in WeChat, Feishu, Chrome, Electron, and
/// Office apps.
pub(crate) fn should_use_clipboard_paste(text: &str) -> bool {
    if text.is_empty() {
        return false;
    }
    text.chars().count() >= 8 || text.contains('\n') || !text.is_ascii()
}

/// Extract `(app_name, app_key)` from a Windows executable path.
///
/// `app_key` keeps the lowercase `.exe` basename so it matches built-in
/// Windows credential denylist entries like `credentialuibroker.exe` and
/// `consent.exe`. `app_name` strips the `.exe` suffix for display.
pub(crate) fn extract_process_names(full_path: &str) -> (String, String) {
    let trimmed = full_path.trim();
    let file_name = trimmed
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .trim();
    if file_name.is_empty() {
        return (String::new(), String::new());
    }
    let app_key = file_name.to_ascii_lowercase();
    let app_name = file_name
        .strip_suffix(".exe")
        .or_else(|| file_name.strip_suffix(".EXE"))
        .unwrap_or(file_name)
        .to_string();
    (app_name, app_key)
}

/// Common Chinese/English desktop application alias groups used when resolving
/// `open_app` queries against running windows, Desktop shortcuts, and Start Menu.
const APP_ALIAS_GROUPS: &[&[&str]] = &[
    &["微信", "wechat", "weixin"],
    &["企业微信", "企微", "wxwork", "wecom"],
    &["飞书", "feishu", "lark"],
    &["钉钉", "dingtalk", "dingding"],
    &["qq", "腾讯qq"],
    &["腾讯会议", "wemeet", "voov"],
    &["谷歌浏览器", "chrome", "google chrome"],
    &["edge", "msedge", "microsoft edge", "微软浏览器"],
    &["火狐", "firefox"],
    &["记事本", "notepad", "notepad.exe"],
    &["计算器", "calc", "calculator", "calc.exe"],
    &["画图", "mspaint", "paint", "mspaint.exe"],
    &["文件资源管理器", "资源管理器", "我的电脑", "explorer", "explorer.exe"],
    &["设置", "系统设置", "settings", "ms-settings:"],
    &["命令提示符", "cmd", "cmd.exe"],
    &["终端", "windows terminal", "wt", "powershell"],
    &["剪映", "剪映专业版", "jianying", "jianyingpro", "capcut"],
    &["wps", "wps office", "wpsoffice"],
    &["word", "microsoft word", "winword"],
    &["excel", "microsoft excel"],
    &["ppt", "powerpoint", "microsoft powerpoint", "powerpnt"],
    &["vscode", "vs code", "visual studio code", "code"],
    &["网易云音乐", "cloudmusic", "netease"],
    &["qq音乐", "qqmusic"],
    &["百度网盘", "baidunetdisk"],
    &["迅雷", "thunder", "xunlei"],
    &["向日葵", "sunlogin"],
    &["todesk"],
    &["cursor"],
    &["notion"],
    &["obsidian"],
    &["figma"],
    &["photoshop", "ps"],
];

/// Strip conversational desktop prefixes (like "桌面上的", "打开") and note
/// whether the user specifically asked for a desktop shortcut.
pub(crate) fn clean_app_query(raw: &str) -> (String, bool) {
    let mut s = raw.trim().to_string();
    let prefer_desktop = s.contains("桌面") || s.to_ascii_lowercase().contains("desktop");
    for prefix in [
        "打开桌面上的",
        "打开桌面的",
        "打开桌面",
        "桌面上的",
        "桌面的",
        "桌面",
        "打开",
        "启动",
    ] {
        if let Some(rest) = s.strip_prefix(prefix) {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                s = trimmed.to_string();
            }
        }
    }
    for suffix in ["软件", "应用", "客户端", "快捷方式", ".lnk", ".exe", ".app"] {
        if let Some(rest) = s.strip_suffix(suffix) {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                s = trimmed.to_string();
            }
        }
    }
    (s.trim().to_lowercase(), prefer_desktop)
}

/// Expand a cleaned app query into normalized search terms including known
/// Chinese/English aliases.
pub(crate) fn app_query_terms(raw: &str) -> (Vec<String>, bool) {
    let (cleaned, prefer_desktop) = clean_app_query(raw);
    if cleaned.is_empty() {
        return (Vec::new(), prefer_desktop);
    }
    let mut terms = vec![cleaned.clone()];
    for group in APP_ALIAS_GROUPS {
        if group.iter().any(|alias| *alias == cleaned) {
            for alias in *group {
                let lowered = alias.to_lowercase();
                if !terms.contains(&lowered) {
                    terms.push(lowered);
                }
            }
        }
    }
    (terms, prefer_desktop)
}

/// Score how well a candidate window or launchable app matches `query`.
/// Higher score = stronger match; `0` means no match.
pub(crate) fn score_app_match(
    query: &str,
    candidate_name: &str,
    candidate_key_or_target: &str,
    candidate_title: &str,
    source: &str,
) -> u32 {
    let (terms, prefer_desktop) = app_query_terms(query);
    if terms.is_empty() {
        return 0;
    }
    let name = candidate_name.trim().to_lowercase();
    let name_stem = name
        .strip_suffix(".lnk")
        .or_else(|| name.strip_suffix(".exe"))
        .or_else(|| name.strip_suffix(".app"))
        .unwrap_or(&name)
        .trim()
        .to_string();
    let key = candidate_key_or_target.trim().to_lowercase();
    let key_base = key
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(&key)
        .strip_suffix(".exe")
        .or_else(|| key.rsplit(['\\', '/']).next().unwrap_or(&key).strip_suffix(".lnk"))
        .or_else(|| key.rsplit(['\\', '/']).next().unwrap_or(&key).strip_suffix(".app"))
        .unwrap_or(key.rsplit(['\\', '/']).next().unwrap_or(&key))
        .to_string();
    let title = candidate_title.trim().to_lowercase();

    let mut best = 0u32;
    for (idx, term) in terms.iter().enumerate() {
        let is_primary = idx == 0;
        let bonus = if is_primary { 20 } else { 0 };
        let mut score = 0u32;
        if !name_stem.is_empty() && name_stem == *term {
            score = 100 + bonus;
        } else if !key_base.is_empty() && key_base == *term {
            score = 95 + bonus;
        } else if !name_stem.is_empty() && name_stem.starts_with(term.as_str()) {
            score = 80 + bonus;
        } else if !name_stem.is_empty() && name_stem.contains(term.as_str()) {
            score = 70 + bonus;
        } else if !key_base.is_empty() && key_base.contains(term.as_str()) {
            score = 65 + bonus;
        } else if !title.is_empty() && title.contains(term.as_str()) {
            score = 45 + bonus;
        }
        if score > best {
            best = score;
        }
    }

    if best > 0 {
        if prefer_desktop && source == "desktop" {
            best += 30;
        } else if source == "desktop" {
            best += 10;
        } else if source == "start-menu" {
            best += 5;
        }
    }
    best
}

/// Map common Windows built-in application queries directly to safe executables
/// or URIs when no desktop/Start Menu shortcut matched.
pub(crate) fn builtin_windows_launch_target(query: &str) -> Option<&'static str> {
    let (cleaned, _) = clean_app_query(query);
    match cleaned.as_str() {
        "记事本" | "notepad" => Some("notepad.exe"),
        "计算器" | "calc" | "calculator" => Some("calc.exe"),
        "画图" | "paint" | "mspaint" => Some("mspaint.exe"),
        "文件资源管理器" | "资源管理器" | "我的电脑" | "explorer" => Some("explorer.exe"),
        "设置" | "系统设置" | "settings" | "ms-settings:" => Some("ms-settings:"),
        "命令提示符" | "cmd" => Some("cmd.exe"),
        "powershell" => Some("powershell.exe"),
        "edge" | "msedge" | "microsoft edge" | "微软浏览器" => Some("msedge.exe"),
        "chrome" | "google chrome" | "谷歌浏览器" => Some("chrome.exe"),
        _ => None,
    }
}

/// Ensure a fallback raw launch string contains no shell injection characters.
pub(crate) fn is_safe_launch_target(target: &str) -> bool {
    let trimmed = target.trim();
    if trimmed.is_empty() || trimmed.len() > 512 {
        return false;
    }
    !trimmed.chars().any(|ch| {
        matches!(
            ch,
            '\0' | '\r' | '\n' | '&' | '|' | ';' | '>' | '<' | '`' | '$' | '"' | '\''
        )
    })
}

/// Strictly validate `open_url` targets so only `http://` and `https://` URLs
/// may ever be passed to the OS shell.
pub(crate) fn is_safe_http_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.len() < 10 || trimmed.len() > 2_000 {
        return false;
    }
    if trimmed.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_chords_accept_safe_keys_and_refuse_shell_escapes() {
        assert_eq!(
            parse_chord("ctrl+a"),
            Some(WindowsKeyChord {
                modifiers: vec![VK_CONTROL],
                key: b'A' as u16,
            })
        );
        assert_eq!(
            parse_chord("Shift+Tab"),
            Some(WindowsKeyChord {
                modifiers: vec![VK_SHIFT],
                key: VK_TAB,
            })
        );
        assert_eq!(
            parse_chord("ctrl+shift+v"),
            Some(WindowsKeyChord {
                modifiers: vec![VK_CONTROL, VK_SHIFT],
                key: b'V' as u16,
            })
        );
        assert_eq!(
            parse_chord("enter"),
            Some(WindowsKeyChord {
                modifiers: vec![],
                key: VK_RETURN,
            })
        );
        assert_eq!(
            parse_chord("f5"),
            Some(WindowsKeyChord {
                modifiers: vec![],
                key: VK_F1 + 4,
            })
        );

        for forbidden in [
            "",
            "ctrl",
            "ctrl+",
            "ctrl+a+b",
            "win+r",
            "win+l",
            "super+d",
            "cmd+a",
            "meta+space",
            "ctrl+alt+delete",
            "alt+f4",
            "f13",
        ] {
            assert!(
                parse_chord(forbidden).is_none(),
                "should refuse chord: {forbidden}"
            );
        }
    }

    #[test]
    fn virtual_desktop_normalization_supports_negative_monitors() {
        let virtual_screen = Rect {
            x: -1920.0,
            y: 0.0,
            width: 3840.0,
            height: 1080.0,
        };
        assert_eq!(
            normalize_virtual_desktop_coord(-1920.0, 0.0, virtual_screen),
            Some((0, 0))
        );
        assert_eq!(
            normalize_virtual_desktop_coord(1919.0, 1079.0, virtual_screen),
            Some((65_535, 65_535))
        );
        let (mid_x, mid_y) =
            normalize_virtual_desktop_coord(0.0, 540.0, virtual_screen).expect("midpoint");
        assert!((mid_x - 32_776).abs() <= 20, "unexpected mid_x={mid_x}");
        assert!((mid_y - 32_798).abs() <= 40, "unexpected mid_y={mid_y}");
    }

    #[test]
    fn uia_patterns_map_to_actions_and_protect_passwords() {
        let edit_actions = supported_actions(
            UiaPatternFlags {
                value: true,
                value_read_only: false,
                ..Default::default()
            },
            50004,
            true,
            true,
        );
        assert!(edit_actions.contains(&ActionKind::SetValue));
        assert!(edit_actions.contains(&ActionKind::Click));

        let password_actions = supported_actions(
            UiaPatternFlags {
                value: true,
                value_read_only: false,
                is_password: true,
                ..Default::default()
            },
            50004,
            true,
            true,
        );
        assert!(
            !password_actions.contains(&ActionKind::SetValue),
            "password fields must not advertise SetValue"
        );

        let button_actions = supported_actions(
            UiaPatternFlags {
                invoke: true,
                ..Default::default()
            },
            50000,
            true,
            true,
        );
        assert_eq!(button_actions, vec![ActionKind::Click]);

        let list_item = supported_actions(UiaPatternFlags::default(), 50007, true, true);
        assert!(list_item.contains(&ActionKind::DoubleClick));
        assert!(list_item.contains(&ActionKind::RightClick));
    }

    #[test]
    fn uia_filter_skips_empty_containers_and_offscreen_nodes() {
        assert!(!should_emit_uia_node(50033, None, None, false, false, false, true));
        assert!(!should_emit_uia_node(50026, Some("Container"), None, false, false, false, true));
        assert!(!should_emit_uia_node(50000, Some("Offscreen"), None, true, false, true, true));
        assert!(should_emit_uia_node(50000, Some("Send"), None, true, false, false, true));
        assert!(should_emit_uia_node(50020, Some("Hello"), None, false, false, false, true));
        assert!(should_emit_uia_node(50004, None, None, false, true, true, true));
    }

    #[test]
    fn app_matching_resolves_chinese_aliases_and_prefers_desktop_when_requested() {
        let desktop_score = score_app_match(
            "打开桌面的微信",
            "微信",
            r"C:\Users\tal\Desktop\微信.lnk",
            "",
            "desktop",
        );
        let start_score = score_app_match(
            "打开桌面的微信",
            "WeChat",
            r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\WeChat\WeChat.lnk",
            "",
            "start-menu",
        );
        assert!(desktop_score > start_score && start_score > 0);

        let wechat_window = score_app_match("微信", "WeChat", "wechat.exe", "WeChat", "running");
        assert!(wechat_window >= 90);
        assert_eq!(builtin_windows_launch_target("打开记事本"), Some("notepad.exe"));
    }

    #[test]
    fn clipboard_paste_heuristic_selects_cjk_and_multiline_text() {
        assert!(should_use_clipboard_paste("你好世界"));
        assert!(should_use_clipboard_paste("line 1\nline 2"));
        assert!(should_use_clipboard_paste("long ascii text"));
        assert!(!should_use_clipboard_paste("abc"));
    }

    #[test]
    fn url_and_launch_target_validators_reject_unsafe_inputs() {
        assert!(is_safe_http_url("https://starlinkaisite.com/download"));
        assert!(!is_safe_http_url("file:///C:/Windows/win.ini"));
        assert!(!is_safe_http_url("javascript:alert(1)"));
        assert!(is_safe_launch_target(r"C:\Users\tal\Desktop\微信.lnk"));
        assert!(!is_safe_launch_target("notepad.exe & calc.exe"));
    }

    #[test]
    fn process_name_extraction_preserves_exe_in_app_key() {
        assert_eq!(
            extract_process_names(r"C:\Windows\System32\CredentialUIBroker.exe"),
            ("CredentialUIBroker".into(), "credentialuibroker.exe".into())
        );
        assert_eq!(
            extract_process_names(r"C:\Program Files\StarAI\StarAI.exe"),
            ("StarAI".into(), "starai.exe".into())
        );
    }

    #[test]
    fn elevation_comparison_flags_higher_integrity() {
        const MEDIUM_RID: u32 = 0x2000;
        const HIGH_RID: u32 = 0x3000;
        assert!(!is_elevated_integrity_rid(MEDIUM_RID, MEDIUM_RID));
        assert!(is_elevated_integrity_rid(HIGH_RID, MEDIUM_RID));
    }

    #[test]
    fn wheel_deltas_invert_vertical_direction_for_win32() {
        assert!(vertical_wheel_delta(120.0) < 0, "positive dy scrolls down (negative Win32 wheel)");
        assert!(vertical_wheel_delta(-120.0) > 0, "negative dy scrolls up (positive Win32 wheel)");
        assert_eq!(vertical_wheel_delta(0.0), 0);
        assert!(horizontal_wheel_delta(80.0) > 0);
    }
}
