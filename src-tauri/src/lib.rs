mod alt_tab;
mod office_engine;
mod pdf_edit;

use tauri::{Emitter, Manager, WindowEvent};

/// Extract the first non-flag file path argument from CLI arguments (preserving spaces).
fn extract_file_arg<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().skip(1).find_map(|raw| {
        let trimmed = raw.as_ref().trim().trim_matches('"');
        if trimmed.is_empty() || trimmed.starts_with('-') {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

/// Returns the file path passed on initial launch (e.g. double-clicked in Explorer).
#[tauri::command]
fn get_initial_file() -> Option<String> {
    extract_file_arg(std::env::args())
}

/// Reads raw file bytes from disk for any user-opened document.
#[tauri::command]
fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
    std::fs::read(&path).map_err(|e| format!("Failed to read '{}': {}", path, e))
}

/// Writes raw file bytes back to disk.
#[tauri::command]
fn write_file_bytes(path: String, bytes: Vec<u8>) -> Result<(), String> {
    std::fs::write(&path, bytes).map_err(|e| format!("Failed to write '{}': {}", path, e))
}

#[cfg(target_os = "windows")]
mod win_frame {
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_STYLE, SC_KEYMENU,
        SWP_FRAMECHANGED, SWP_NOMOVE, SWP_NOZORDER, SWP_NOSIZE, WM_NCACTIVATE, WM_NCCALCSIZE,
        WM_SYSCOMMAND, WS_BORDER, WS_CAPTION, WS_DLGFRAME, WS_THICKFRAME,
    };

    const SUBCLASS_ID: usize = 0xD0C5_0002;
    pub static IS_FULLSCREEN: AtomicBool = AtomicBool::new(false);

    unsafe extern "system" fn frameless_subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uid_subclass: usize,
        _dw_ref_data: usize,
    ) -> LRESULT {
        unsafe {
            // Eliminate the Windows non-client titlebar strip completely
            if msg == WM_NCCALCSIZE && wparam != 0 {
                return 0;
            }
            // Prevent DefWindowProcW from painting a gray classic titlebar in fullscreen
            if msg == WM_NCACTIVATE && IS_FULLSCREEN.load(Ordering::Relaxed) {
                return 1;
            }
            // Prevent Alt key from invoking SC_KEYMENU or stealing focus in fullscreen
            if msg == WM_SYSCOMMAND
                && ((wparam as u32) & 0xFFF0) == SC_KEYMENU
                && IS_FULLSCREEN.load(Ordering::Relaxed)
            {
                return 0;
            }
            DefSubclassProc(hwnd, msg, wparam, lparam)
        }
    }

    pub fn install_subclass(window: &tauri::WebviewWindow) {
        if let Ok(hwnd_wrapper) = window.hwnd() {
            let hwnd = hwnd_wrapper.0 as HWND;
            unsafe {
                let res = SetWindowSubclass(hwnd, Some(frameless_subclass_proc), SUBCLASS_ID, 0);
                if res == 0 {
                    eprintln!("[win_frame] Failed to install frameless subclass");
                }
            }
        }
    }

    pub fn sync_hwnd_style(hwnd_raw: isize, is_fullscreen: bool) {
        IS_FULLSCREEN.store(is_fullscreen, Ordering::Relaxed);
        let hwnd = hwnd_raw as HWND;
        if hwnd.is_null() {
            return;
        }
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let next_style = if is_fullscreen {
                style & !((WS_CAPTION | WS_THICKFRAME | WS_BORDER | WS_DLGFRAME) as isize)
            } else {
                (style & !((WS_CAPTION | WS_DLGFRAME) as isize)) | (WS_THICKFRAME as isize)
            };
            if next_style != style {
                SetWindowLongPtrW(hwnd, GWL_STYLE, next_style);
            }
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
            );
        }
    }
}

/// Toggles fullscreen and immediately re-enforces frameless DWM styles afterward.
#[tauri::command]
fn set_fullscreen_mode(window: tauri::WebviewWindow, fullscreen: bool) -> Result<(), String> {
    window
        .set_fullscreen(fullscreen)
        .map_err(|e| format!("Failed to set fullscreen: {e}"))?;
    let _ = window.set_decorations(false);
    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = window.hwnd() {
        win_frame::sync_hwnd_style(hwnd.0 as isize, fullscreen);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if let Some(file_path) = extract_file_arg(args) {
                let resolved = if std::path::Path::new(&file_path).is_absolute() || cwd.is_empty() {
                    file_path
                } else {
                    std::path::Path::new(&cwd)
                        .join(&file_path)
                        .to_string_lossy()
                        .to_string()
                };
                let _ = app.emit("open-file", resolved);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::Focused(focused) = event {
                    alt_tab::set_app_focused(*focused);
                }
                if matches!(event, WindowEvent::Focused(true) | WindowEvent::Resized(_)) {
                    let is_fullscreen = window.is_fullscreen().unwrap_or(false);
                    let _ = window.set_decorations(false);
                    #[cfg(target_os = "windows")]
                    if let Ok(hwnd) = window.hwnd() {
                        win_frame::sync_hwnd_style(hwnd.0 as isize, is_fullscreen);
                    }
                }
            }
        })
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                {
                    // Prefer Windows 11 Mica dark; fall back to Acrylic on older builds.
                    if window_vibrancy::apply_mica(&window, Some(true)).is_err() {
                        let _ = window_vibrancy::apply_acrylic(&window, Some((18, 18, 22, 180)));
                    }
                    win_frame::install_subclass(&window);
                    if let Ok(hwnd) = window.hwnd() {
                        alt_tab::set_main_hwnd(hwnd.0 as isize);
                    }
                }
                alt_tab::init_alt_tab_hook(&window, app.handle().clone());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_initial_file,
            read_file_bytes,
            write_file_bytes,
            set_fullscreen_mode,
            alt_tab::set_fullscreen_tab_bar_active,
            pdf_edit::check_pdf_text_editable,
            pdf_edit::replace_pdf_text_in_stream,
            office_engine::get_office_engine_status,
            office_engine::install_office_engine,
            office_engine::convert_office_to_pdf_bytes,
            office_engine::convert_docx_to_pdf_bytes
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
