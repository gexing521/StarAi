//! Windows application discovery (Desktop, Start Menu, Registry App Paths) and
//! shell launching via `ShellExecuteW`.

use std::collections::HashSet;
use std::ffi::c_void;
use std::path::{Path, PathBuf};

use walkdir::WalkDir;
use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER,
    HKEY_LOCAL_MACHINE, KEY_READ, REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE,
};
use windows::Win32::UI::Shell::{
    FOLDERID_CommonPrograms, FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_PublicDesktop,
    SHGetKnownFolderPath, ShellExecuteW, KF_FLAG_DEFAULT,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use super::super::backend::DesktopError;
use super::super::LaunchableApp;

const MAX_DISCOVERED_APPS: usize = 200;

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
pub(super) fn discover_windows_apps() -> Vec<LaunchableApp> {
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

pub(super) fn shell_open(target: &str) -> Result<(), DesktopError> {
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
