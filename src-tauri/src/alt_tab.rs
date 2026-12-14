use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, WebviewWindow};

static INTERCEPT_ALT_TAB: AtomicBool = AtomicBool::new(false);
static SWITCHER_OPEN: AtomicBool = AtomicBool::new(false);
static APP_FOCUSED: AtomicBool = AtomicBool::new(true);
static MAIN_HWND_RAW: AtomicIsize = AtomicIsize::new(0);
static HOOK_TX: OnceLock<Sender<HookEvent>> = OnceLock::new();

enum HookEvent {
    Cycle(bool),
    Commit,
}

#[derive(Clone, Serialize)]
struct AltTabCyclePayload {
    reverse: bool,
}

#[tauri::command]
pub fn set_fullscreen_tab_bar_active(active: bool) {
    if active {
        APP_FOCUSED.store(true, Ordering::SeqCst);
    }
    INTERCEPT_ALT_TAB.store(active, Ordering::Relaxed);
}

pub fn set_app_focused(focused: bool) {
    APP_FOCUSED.store(focused, Ordering::SeqCst);
}

pub fn set_main_hwnd(hwnd_raw: isize) {
    MAIN_HWND_RAW.store(hwnd_raw, Ordering::Relaxed);
}

#[cfg(target_os = "windows")]
mod win_hook {
    use super::*;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LMENU, VK_MENU, VK_RMENU, VK_SHIFT, VK_TAB,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetAncestor, GetForegroundWindow, GetMessageW,
        GetWindowThreadProcessId, IsChild, SetWindowsHookExW, TranslateMessage, GA_ROOT,
        GA_ROOTOWNER, KBDLLHOOKSTRUCT, LLKHF_ALTDOWN, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP,
        WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    #[inline]
    unsafe fn is_docrust_foreground(main_hwnd: HWND) -> (bool, HWND) {
        unsafe {
            let fg = GetForegroundWindow();
            if APP_FOCUSED.load(Ordering::SeqCst) {
                return (true, fg);
            }
            if main_hwnd.is_null() || fg.is_null() {
                return (false, fg);
            }
            let root = GetAncestor(fg, GA_ROOT);
            if fg == main_hwnd
                || root == main_hwnd
                || GetAncestor(fg, GA_ROOTOWNER) == main_hwnd
                || IsChild(main_hwnd, fg) != 0
            {
                return (true, fg);
            }
            let my_pid = std::process::id();
            let mut fg_pid: u32 = 0;
            GetWindowThreadProcessId(fg, &mut fg_pid);
            if fg_pid != 0 && fg_pid == my_pid {
                return (true, fg);
            }
            if !root.is_null() {
                let mut root_pid: u32 = 0;
                GetWindowThreadProcessId(root, &mut root_pid);
                if root_pid != 0 && root_pid == my_pid {
                    return (true, fg);
                }
            }
            (false, fg)
        }
    }

    unsafe extern "system" fn ll_keyboard_proc(
        code: i32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        unsafe {
            if code < 0 {
                return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
            }

            let msg_type = wparam as u32;
            let kb = &*(lparam as *const KBDLLHOOKSTRUCT);

            let is_alt_release = (kb.vkCode == VK_LMENU as u32 || kb.vkCode == VK_RMENU as u32)
                && (msg_type == WM_KEYUP || msg_type == WM_SYSKEYUP);
            if is_alt_release && SWITCHER_OPEN.swap(false, Ordering::Relaxed) {
                if let Some(tx) = HOOK_TX.get() {
                    let _ = tx.send(HookEvent::Commit);
                }
                return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
            }

            let is_tab_up = kb.vkCode == VK_TAB as u32
                && (msg_type == WM_KEYUP || msg_type == WM_SYSKEYUP);
            if is_tab_up && SWITCHER_OPEN.load(Ordering::Relaxed) {
                return 1;
            }

            let alt_down = (kb.flags & LLKHF_ALTDOWN) != 0
                || ((GetAsyncKeyState(VK_MENU as i32) as u16) & 0x8000) != 0;
            let is_tab_down = kb.vkCode == VK_TAB as u32
                && (msg_type == WM_KEYDOWN || msg_type == WM_SYSKEYDOWN)
                && alt_down;

            if is_tab_down {
                let intercept = INTERCEPT_ALT_TAB.load(Ordering::Relaxed);
                if intercept {
                    let main_hwnd = MAIN_HWND_RAW.load(Ordering::Relaxed) as HWND;
                    let (is_fg, _fg_hwnd) = is_docrust_foreground(main_hwnd);
                    if is_fg {
                        let shift_down =
                            (GetAsyncKeyState(VK_SHIFT as i32) as u16 & 0x8000) != 0;
                        SWITCHER_OPEN.store(true, Ordering::Relaxed);
                        if let Some(tx) = HOOK_TX.get() {
                            let _ = tx.send(HookEvent::Cycle(shift_down));
                        }
                        return 1;
                    }
                }
            }

            CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
        }
    }

    pub fn install(window: &WebviewWindow, app: AppHandle) {
        if let Ok(hwnd) = window.hwnd() {
            set_main_hwnd(hwnd.0 as isize);
        } else {
            eprintln!("[alt_tab] Failed to query main window HWND during hook setup");
        }

        let (tx, rx) = mpsc::channel::<HookEvent>();
        let _ = HOOK_TX.set(tx);

        // Dedicated worker thread handles IPC emission so ll_keyboard_proc never blocks
        std::thread::spawn(move || {
            while let Ok(ev) = rx.recv() {
                match ev {
                    HookEvent::Cycle(reverse) => {
                        let _ = app.emit("doc-alt-tab-cycle", AltTabCyclePayload { reverse });
                    }
                    HookEvent::Commit => {
                        let _ = app.emit("doc-alt-tab-commit", ());
                    }
                }
            }
        });

        std::thread::spawn(|| unsafe {
            let hmod = GetModuleHandleW(std::ptr::null());
            let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(ll_keyboard_proc), hmod, 0);
            if hook.is_null() {
                eprintln!("[alt_tab] Failed to install WH_KEYBOARD_LL hook");
                return;
            }
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
    }
}

pub fn init_alt_tab_hook(window: &WebviewWindow, app: AppHandle) {
    #[cfg(target_os = "windows")]
    {
        win_hook::install(window, app);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, app);
    }
}
