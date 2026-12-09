use std::collections::HashMap;
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use image::{DynamicImage, GenericImageView, ImageFormat, RgbaImage};
use windows::Win32::Foundation::{FILETIME, HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS,
    DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject,
};
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, SAFEARRAY,
};
use windows::Win32::System::Ole::{
    SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetLBound, SafeArrayGetUBound,
    SafeArrayUnaccessData,
};
use windows::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationExpandCollapsePattern,
    IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern,
    IUIAutomationValuePattern, TreeScope_Children, UIA_ButtonControlTypeId,
    UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId, UIA_DocumentControlTypeId,
    UIA_EditControlTypeId, UIA_ExpandCollapsePatternId, UIA_HyperlinkControlTypeId,
    UIA_InvokePatternId, UIA_MenuBarControlTypeId, UIA_MenuControlTypeId,
    UIA_MenuItemControlTypeId, UIA_RadioButtonControlTypeId, UIA_SelectionItemPatternId,
    UIA_SliderControlTypeId, UIA_TabItemControlTypeId, UIA_TextControlTypeId,
    UIA_TogglePatternId, UIA_ValuePatternId, UIA_WindowControlTypeId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput,
    VIRTUAL_KEY, VK_BACK, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_HOME, VK_LEFT,
    VK_MENU, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GA_ROOT, GetAncestor, GetForegroundWindow, GetGUIThreadInfo, GUITHREADINFO,
    GetSystemMetrics, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, WindowFromPoint,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, PW_RENDERFULLCONTENT,
    SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    SetForegroundWindow, ShowWindow, SW_RESTORE,
};
use windows::core::{BOOL, BSTR, PWSTR};
use xopc_driver_core::{
    AxInspectOptions, CaptureOptions, DriverError, DriverResult, LiveElementBinding,
    PlatformBackend, now_ms, sha256_hex,
};
use xopc_driver_protocol::*;

mod background;

const XOPC_WIN_EXTRA_INFO: usize = 0x584F_5043;

fn target_hwnd(window: &WindowEntry) -> DriverResult<HWND> {
    window.window_id.parse::<usize>().map(|raw| HWND(raw as *mut _))
        .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))
}

fn require_keyboard_window(window: &WindowEntry) -> DriverResult<()> {
    let hwnd = target_hwnd(window)?;
    let mut info = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    if unsafe { GetForegroundWindow() == hwnd && GetGUIThreadInfo(0, &mut info).is_ok()
        && (info.hwndFocus == hwnd || GetAncestor(info.hwndFocus, GA_ROOT) == hwnd) }
    {
        return Ok(());
    }
    Err(DriverError::Coded("COMPUTER_WINDOW_NOT_FOCUSED"))
}

fn require_mouse_window(window: &WindowEntry, x: f64, y: f64) -> DriverResult<()> {
    let target = target_hwnd(window)?;
    let hit = unsafe { WindowFromPoint(POINT { x: x.round() as i32, y: y.round() as i32 }) };
    if hit == target || unsafe { GetAncestor(hit, GA_ROOT) } == target {
        return Ok(());
    }
    Err(DriverError::Coded("COMPUTER_WINDOW_NOT_HIT"))
}

fn send_keyboard_inputs(inputs: &[INPUT]) -> DriverResult<()> {
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err(DriverError::Coded("COMPUTER_DRIVER_KEY_REFUSED"))
    }
}

fn init_com() {
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
}

fn read_and_free_safe_array_i32(psa: *mut SAFEARRAY) -> Vec<i32> {
    if psa.is_null() {
        return Vec::new();
    }
    unsafe {
        let mut out = Vec::new();
        if let (Ok(lb), Ok(ub)) = (SafeArrayGetLBound(psa, 1), SafeArrayGetUBound(psa, 1))
            && ub >= lb
        {
            let len = (ub - lb + 1) as usize;
            let mut ptr = std::ptr::null_mut();
            if SafeArrayAccessData(psa, &mut ptr).is_ok() && !ptr.is_null() {
                let slice = std::slice::from_raw_parts(ptr as *const i32, len);
                out.extend_from_slice(slice);
                let _ = SafeArrayUnaccessData(psa);
            }
        }
        let _ = SafeArrayDestroy(psa);
        out
    }
}

fn create_uia() -> DriverResult<IUIAutomation> {
    init_com();
    unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
        .map_err(|_| DriverError::Coded("COMPUTER_OS_PERMISSION_REQUIRED"))
}

fn win_process_identity(pid: u32) -> DriverResult<(String, String)> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
            .map_err(|_| DriverError::Coded("COMPUTER_PROCESS_CHANGED"))?;
        let mut created = FILETIME::default();
        let mut exit = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        let _ = GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user);
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            windows::Win32::System::Threading::PROCESS_NAME_FORMAT(0),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        );
        let _ = windows::Win32::Foundation::CloseHandle(handle);
        let exe = if ok.is_ok() {
            String::from_utf16_lossy(&buf[..len as usize])
        } else {
            format!("pid.{pid}")
        };
        let ts = ((created.dwHighDateTime as u64) << 32) | (created.dwLowDateTime as u64);
        Ok((format!("win32:{pid}:{ts}:{exe}"), exe))
    }
}

fn uia_role_name(control_type: i32) -> &'static str {
    match control_type {
        x if x == UIA_WindowControlTypeId.0 as i32 => "AXWindow",
        x if x == UIA_ButtonControlTypeId.0 as i32 => "AXButton",
        x if x == UIA_TextControlTypeId.0 as i32 => "AXStaticText",
        x if x == UIA_EditControlTypeId.0 as i32 => "AXTextField",
        x if x == UIA_DocumentControlTypeId.0 as i32 => "AXTextArea",
        x if x == UIA_CheckBoxControlTypeId.0 as i32 => "AXCheckBox",
        x if x == UIA_RadioButtonControlTypeId.0 as i32 => "AXRadioButton",
        x if x == UIA_ComboBoxControlTypeId.0 as i32 => "AXPopUpButton",
        x if x == UIA_TabItemControlTypeId.0 as i32 => "AXTab",
        x if x == UIA_HyperlinkControlTypeId.0 as i32 => "AXLink",
        x if x == UIA_SliderControlTypeId.0 as i32 => "AXSlider",
        x if x == UIA_MenuControlTypeId.0 as i32 => "AXMenu",
        x if x == UIA_MenuItemControlTypeId.0 as i32 => "AXMenuItem",
        x if x == UIA_MenuBarControlTypeId.0 as i32 => "AXMenuBar",
        _ => "AXGroup",
    }
}

fn vk_from_key(key: &str) -> Option<VIRTUAL_KEY> {
    let lower = key.to_ascii_lowercase();
    Some(match lower.as_str() {
        "return" => VK_RETURN,
        "tab" => VK_TAB,
        "escape" => VK_ESCAPE,
        "space" => VK_SPACE,
        "backspace" => VK_BACK,
        "delete" => VK_DELETE,
        "up" => VK_UP,
        "down" => VK_DOWN,
        "left" => VK_LEFT,
        "right" => VK_RIGHT,
        "home" => VK_HOME,
        "end" => VK_END,
        "pageup" => VK_PRIOR,
        "pagedown" => VK_NEXT,
        "ctrl" => VK_CONTROL,
        "alt" => VK_MENU,
        "shift" => VK_SHIFT,
        "comma" => VIRTUAL_KEY(0xBC),
        "period" => VIRTUAL_KEY(0xBE),
        "semicolon" => VIRTUAL_KEY(0xBA),
        "slash" => VIRTUAL_KEY(0xBF),
        "minus" => VIRTUAL_KEY(0xBD),
        "equal" => VIRTUAL_KEY(0xBB),
        "bracketleft" => VIRTUAL_KEY(0xDB),
        "bracketright" => VIRTUAL_KEY(0xDD),
        "quote" => VIRTUAL_KEY(0xDE),
        "backslash" => VIRTUAL_KEY(0xDC),
        "grave" => VIRTUAL_KEY(0xC0),
        s if s.len() == 1 && s.as_bytes()[0].is_ascii_alphanumeric() => {
            VIRTUAL_KEY(s.as_bytes()[0].to_ascii_uppercase() as u16)
        }
        s if s.starts_with('f') => {
            let n: u16 = s[1..].parse().ok()?;
            if (1..=12).contains(&n) {
                VIRTUAL_KEY(0x6F + n)
            } else {
                return None;
            }
        }
        _ => return None,
    })
}

fn send_mouse_abs(screen_x: f64, screen_y: f64, flags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS, mouse_data: u32) {
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN) as f64;
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN) as f64;
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1) as f64;
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1) as f64;
        let dx = (((screen_x - vx) * 65535.0) / vw).round() as i32;
        let dy = (((screen_y - vy) * 65535.0) / vh).round() as i32;
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx,
                    dy,
                    mouseData: mouse_data,
                    dwFlags: flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    time: 0,
                    dwExtraInfo: XOPC_WIN_EXTRA_INFO,
                },
            },
        };
        let _ = SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}

pub struct WindowsBackend {
    runtime_ids: Mutex<HashMap<(u32, String, String), Vec<i32>>>,
    arbiter_active: Arc<AtomicBool>,
}

impl WindowsBackend {
    pub fn new() -> Self {
        Self {
            runtime_ids: Mutex::new(HashMap::new()),
            arbiter_active: Arc::new(AtomicBool::new(false)),
        }
    }

    fn find_element_by_runtime_id(
        &self,
        uia: &IUIAutomation,
        hwnd: HWND,
        target_rid: &[i32],
    ) -> DriverResult<IUIAutomationElement> {
        unsafe {
            let root = uia
                .ElementFromHandle(hwnd)
                .map_err(|_| DriverError::Coded("COMPUTER_WINDOW_CHANGED"))?;
            let mut stack = vec![root];
            while let Some(el) = stack.pop() {
                if let Ok(rid_arr) = el.GetRuntimeId() {
                    let slice = read_and_free_safe_array_i32(rid_arr);
                    if slice.as_slice() == target_rid {
                        return Ok(el);
                    }
                }
                if let Ok(true_cond) = uia.CreateTrueCondition()
                    && let Ok(children) = el.FindAll(TreeScope_Children, &true_cond)
                    && let Ok(len) = children.Length()
                {
                    for i in (0..len).rev() {
                        if let Ok(child) = children.GetElement(i) {
                            stack.push(child);
                        }
                    }
                }
            }
            Err(DriverError::Coded("COMPUTER_STALE_ELEMENT_REF"))
        }
    }
}

impl Default for WindowsBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl PlatformBackend for WindowsBackend {
    fn platform_name(&self) -> &'static str {
        "win32"
    }

    fn capabilities(&self) -> Vec<String> {
        vec![
            "ax.complete_coverage.v1".into(),
            "ax.batch.64.v1".into(),
            "ax.diff.v1".into(),
            "ax.query.v1".into(),
            "gui.zoom.native.v1".into(),
            "gui.batch.v1".into(),
            "gui.stale_guard.v1".into(),
            "scope.child_windows.v1".into(),
        ]
    }

    fn check_permissions(&self, _host_bundle_id: &str) -> DriverResult<PermissionStatus> {
        let uia_ok = create_uia().is_ok();
        Ok(PermissionStatus {
            platform: "win32".into(),
            accessibility: uia_ok,
            screen_recording: true,
            uia: uia_ok,
            at_spi: false,
            host_attributed: true,
        })
    }

    fn list_apps(&self, query: Option<&str>, _running_only: bool) -> DriverResult<Vec<AppEntry>> {
        let mut found: Vec<(u32, String)> = Vec::new();
        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            unsafe {
                if !IsWindowVisible(hwnd).as_bool() {
                    return BOOL(1);
                }
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, Some(&mut pid));
                if pid == 0 {
                    return BOOL(1);
                }
                let len = GetWindowTextLengthW(hwnd);
                if len <= 0 {
                    return BOOL(1);
                }
                let mut buf = vec![0u16; (len + 1) as usize];
                let n = GetWindowTextW(hwnd, &mut buf);
                let title = String::from_utf16_lossy(&buf[..n as usize]);
                let vec = &mut *(lparam.0 as *mut Vec<(u32, String)>);
                vec.push((pid, title));
                BOOL(1)
            }
        }
        unsafe {
            let _ = EnumWindows(Some(enum_proc), LPARAM((&mut found as *mut Vec<(u32, String)>) as isize));
        }
        let mut by_pid: HashMap<u32, AppEntry> = HashMap::new();
        for (pid, title) in found {
            if by_pid.contains_key(&pid) {
                continue;
            }
            let (_, exe) = win_process_identity(pid).unwrap_or((format!("win32:{pid}"), format!("pid.{pid}")));
            let name = std::path::Path::new(&exe)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&title)
                .to_string();
            by_pid.insert(
                pid,
                AppEntry {
                    app_id: exe.clone(),
                    name,
                    pid,
                    running: true,
                    active: false,
                    bundle_path: Some(exe),
                },
            );
        }
        let needle = query.map(|q| q.trim().to_ascii_lowercase()).filter(|q| !q.is_empty());
        let mut apps: Vec<AppEntry> = by_pid
            .into_values()
            .filter(|a| {
                needle.as_ref().is_none_or(|n| {
                    a.name.to_ascii_lowercase().contains(n) || a.app_id.to_ascii_lowercase().contains(n)
                })
            })
            .collect();
        apps.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(apps)
    }

    fn list_windows(&self, pid: u32, _include_child_surfaces: bool) -> DriverResult<Vec<WindowEntry>> {
        let (identity, exe) = win_process_identity(pid)?;
        struct Ctx {
            pid: u32,
            identity: String,
            app_id: String,
            out: Vec<WindowEntry>,
        }
        let mut ctx = Ctx {
            pid,
            identity,
            app_id: exe,
            out: Vec::new(),
        };
        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            unsafe {
                let ctx = &mut *(lparam.0 as *mut Ctx);
                let mut wpid = 0u32;
                GetWindowThreadProcessId(hwnd, Some(&mut wpid));
                if wpid != ctx.pid {
                    return BOOL(1);
                }
                let mut rect = RECT::default();
                if GetWindowRect(hwnd, &mut rect).is_err() {
                    return BOOL(1);
                }
                let w = (rect.right - rect.left) as f64;
                let h = (rect.bottom - rect.top) as f64;
                if w < 20.0 || h < 20.0 {
                    return BOOL(1);
                }
                let len = GetWindowTextLengthW(hwnd);
                let mut buf = vec![0u16; (len.max(0) + 1) as usize];
                let n = if len > 0 { GetWindowTextW(hwnd, &mut buf) } else { 0 };
                let title = String::from_utf16_lossy(&buf[..n as usize]);
                let visible = IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool();
                ctx.out.push(WindowEntry {
                    window_id: (hwnd.0 as usize).to_string(),
                    pid: ctx.pid,
                    app_id: ctx.app_id.clone(),
                    process_identity: ctx.identity.clone(),
                    title,
                    bounds: Bounds {
                        x: rect.left as f64,
                        y: rect.top as f64,
                        width: w,
                        height: h,
                    },
                    is_on_screen: visible,
                    on_current_space: visible,
                    layer: 0,
                    is_child_surface: false,
                    parent_window_id: None,
                });
                BOOL(1)
            }
        }
        unsafe {
            let _ = EnumWindows(Some(enum_proc), LPARAM((&mut ctx as *mut Ctx) as isize));
        }
        Ok(ctx.out)
    }

    fn process_identity(&self, pid: u32) -> DriverResult<String> {
        Ok(win_process_identity(pid)?.0)
    }

    fn prepare_app(&self, app_id: &str) -> DriverResult<()> {
        let _ = std::process::Command::new(app_id)
            .spawn()
            .map_err(|_| DriverError::Coded("COMPUTER_APP_PREPARATION_REFUSED"))?;
        Ok(())
    }

    fn focus_window(&self, window: &WindowEntry) -> DriverResult<()> {
        let raw: usize = window
            .window_id
            .parse()
            .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
        let hwnd = HWND(raw as *mut _);
        unsafe {
            let _ = ShowWindow(hwnd, SW_RESTORE);
            let _ = SetForegroundWindow(hwnd);
        }
        Ok(())
    }

    fn inspect_ax(&self, window: &WindowEntry, opts: &AxInspectOptions) -> DriverResult<AxSnapshot> {
        let uia = create_uia()?;
        let raw: usize = window
            .window_id
            .parse()
            .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
        let hwnd = HWND(raw as *mut _);
        let root = unsafe {
            uia.ElementFromHandle(hwnd)
                .map_err(|_| DriverError::Coded("COMPUTER_WINDOW_CHANGED"))?
        };
        let true_cond = unsafe {
            uia.CreateTrueCondition()
                .map_err(|_| DriverError::Coded("COMPUTER_OBSERVE_FAILED"))?
        };

        let mut elements = Vec::new();
        let mut rids = HashMap::new();
        let mut lines = Vec::new();
        let mut truncated = false;
        let mut truncation_reason = None;
        let mut next_index = 1u64;

        let mut stack = vec![(root, None::<u64>, 0u32)];
        while let Some((el, parent_index, depth)) = stack.pop() {
            if elements.len() >= opts.max_elements {
                truncated = true;
                truncation_reason = Some("node_budget".into());
                break;
            }
            unsafe {
                let ctype = el.CurrentControlType().map(|c| c.0 as i32).unwrap_or(0);
                let native_role = uia_role_name(ctype);
                let editable_role = matches!(native_role, "AXTextField" | "AXTextArea");
                let password = el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(editable_role);
                let enabled = el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(false);
                let offscreen = el.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(editable_role);
                if offscreen && !opts.include_offscreen && depth > 0 {
                    continue;
                }
                let focused = el.CurrentHasKeyboardFocus().map(|b| b.as_bool()).unwrap_or(false);
                let label = el.CurrentName().ok().map(|b| b.to_string()).filter(|s| !s.is_empty());
                let rect = el.CurrentBoundingRectangle().ok();
                let bounds = rect.and_then(|r| {
                    let w = (r.right - r.left) as f64;
                    let h = (r.bottom - r.top) as f64;
                    if w > 0.0 && h > 0.0 {
                        Some(Bounds {
                            x: r.left as f64 - window.bounds.x,
                            y: r.top as f64 - window.bounds.y,
                            width: w,
                            height: h,
                        })
                    } else {
                        None
                    }
                });

                let mut semantic_actions = Vec::new();
                let mut value = None;
                let mut read_only = editable_role;
                let mut selected = None;
                if enabled && !password {
                    if el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId).is_ok() {
                        semantic_actions.push("activate".into());
                    }
                    if let Ok(vp) = el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) {
                        read_only = vp.CurrentIsReadOnly().map(|b| b.as_bool()).unwrap_or(true);
                        value = vp.CurrentValue().ok().map(|b| b.to_string());
                        if !read_only {
                            semantic_actions.push("setValue".into());
                        }
                    }
                    if el.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId).is_ok() {
                        semantic_actions.push("toggle".into());
                    }
                    if let Ok(sp) = el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
                        selected = sp.CurrentIsSelected().ok().map(|b| b.as_bool());
                        semantic_actions.push("select".into());
                    }
                    if el.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId).is_ok() {
                        semantic_actions.push("expand".into());
                    }
                }
                let input_allowed = editable_role
                    && enabled
                    && !password
                    && !read_only
                    && !offscreen;
                let role = if password {
                    "AXSecureTextField"
                } else if editable_role && !input_allowed {
                    "UIAUnverifiedEdit"
                } else {
                    native_role
                }.to_string();

                let idx = next_index;
                next_index += 1;
                let runtime_id = el.GetRuntimeId().ok().map(read_and_free_safe_array_i32)
                    .filter(|id| !id.is_empty());
                let ref_id = match runtime_id {
                    Some(id) => {
                        let fingerprint = serde_json::to_vec(&(&window.process_identity, &window.window_id, &id)).unwrap();
                        let id_ref = format!("uia-{}", sha256_hex(&fingerprint));
                        rids.insert((window.pid, window.window_id.clone(), id_ref.clone()), id);
                        id_ref
                    }
                    None => format!("unbound-{idx}"),
                };

                let indent = "  ".repeat(depth.min(16) as usize);
                let mut line = format!("{indent}- [{ref_id}] {role}");
                if let Some(ref l) = label {
                    line.push_str(&format!(" {:?}", l));
                }
                if let Some(ref v) = value {
                    line.push_str(&format!(" = {:?}", v));
                }
                lines.push(line);

                elements.push(AxElement {
                    ref_id,
                    element_index: idx,
                    parent_index,
                    role,
                    native_role: Some(format!("UIA({ctype})")),
                    depth,
                    label,
                    value,
                    value_description: None,
                    enabled,
                    selected,
                    focused,
                    password,
                    read_only,
                    in_web_content: false,
                    offscreen,
                    input_allowed,
                    bounds,
                    semantic_actions,
                });

                if depth < opts.max_depth
                    && let Ok(children) = el.FindAll(TreeScope_Children, &true_cond)
                    && let Ok(len) = children.Length()
                {
                    for i in (0..len).rev() {
                        if let Ok(child) = children.GetElement(i) {
                            stack.push((child, Some(idx), depth + 1));
                        }
                    }
                }
            }
        }

        {
            let mut guard = self.runtime_ids.lock().unwrap();
            guard.retain(|(p, w, _), _| !(*p == window.pid && *w == window.window_id));
            guard.extend(rids);
        }

        let tree_digest = sha256_hex(serde_json::to_string(&elements).unwrap_or_default().as_bytes());
        Ok(AxSnapshot {
            window: window.clone(),
            elements,
            elements_complete: !truncated,
            truncated,
            truncation_reason,
            text: lines.join("\n"),
            tree_digest,
            captured_at_ms: now_ms(),
        })
    }

    fn perform_ax(
        &self,
        window: &WindowEntry,
        binding: &LiveElementBinding,
        step: &AxBatchStep,
        _delivery_mode: DeliveryMode,
        check_active: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<()> {
        let uia = create_uia()?;
        let raw: usize = window
            .window_id
            .parse()
            .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
        let hwnd = HWND(raw as *mut _);
        let rid = {
            let guard = self.runtime_ids.lock().unwrap();
            guard
                .get(&(window.pid, window.window_id.clone(), binding.ref_id.clone()))
                .cloned()
                .ok_or(DriverError::Coded("COMPUTER_STALE_ELEMENT_REF"))?
        };
        let el = self.find_element_by_runtime_id(&uia, hwnd, &rid)?;
        check_active()?;
        unsafe {
            match step {
                AxBatchStep::Activate { .. } => {
                    if let Ok(inv) = el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
                        inv.Invoke().map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))?;
                        return Ok(());
                    }
                    if let Ok(sel) = el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
                        sel.Select().map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))?;
                        return Ok(());
                    }
                    Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNSUPPORTED"))
                }
                AxBatchStep::Toggle { .. } => {
                    let t = el
                        .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                        .map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNSUPPORTED"))?;
                    t.Toggle().map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))
                }
                AxBatchStep::Expand { .. } => {
                    let e = el
                        .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
                        .map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNSUPPORTED"))?;
                    e.Expand().map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))
                }
                AxBatchStep::SetValue { text, .. } => {
                    let vp = el
                        .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                        .map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNSUPPORTED"))?;
                    vp.SetValue(&BSTR::from(text.as_str()))
                        .map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))
                }
                AxBatchStep::Focus { .. } => {
                    el.SetFocus().map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))
                }
                AxBatchStep::SelectOption { label, .. } => {
                    if let Ok(exp) = el.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId) {
                        let _ = exp.Expand();
                        thread::sleep(Duration::from_millis(60));
                    }
                    let true_cond = uia.CreateTrueCondition().map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))?;
                    if let Ok(children) = el.FindAll(TreeScope_Children, &true_cond)
                        && let Ok(len) = children.Length()
                    {
                        for i in 0..len {
                            if let Ok(child) = children.GetElement(i)
                                && child.CurrentName().ok().map(|b| b.to_string()).as_deref() == Some(label.as_str())
                                && let Ok(sel) = child.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
                            {
                                sel.Select().map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))?;
                                return Ok(());
                            }
                        }
                    }
                    Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))
                }
                AxBatchStep::ShowMenu { .. } => Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNSUPPORTED")),
                AxBatchStep::WaitUntil { .. } => Ok(()),
            }
        }
    }

    fn capture_window(&self, window: &WindowEntry, opts: &CaptureOptions) -> DriverResult<CaptureFrame> {
        let raw: usize = window
            .window_id
            .parse()
            .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
        let hwnd = HWND(raw as *mut _);
        let width = window.bounds.width.round().max(1.0) as i32;
        let height = window.bounds.height.round().max(1.0) as i32;
        let rgba = unsafe {
            let hdc_screen = GetDC(Some(hwnd));
            let hdc_mem = CreateCompatibleDC(Some(hdc_screen));
            let hbm = CreateCompatibleBitmap(hdc_screen, width, height);
            let old = SelectObject(hdc_mem, hbm.into());
            let ok = PrintWindow(hwnd, hdc_mem, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool();
            let mut bi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bgra = vec![0u8; (width * height * 4) as usize];
            if ok {
                let _ = GetDIBits(hdc_mem, hbm, 0, height as u32, Some(bgra.as_mut_ptr() as *mut _), &mut bi, DIB_RGB_COLORS);
            }
            SelectObject(hdc_mem, old);
            let _ = DeleteObject(hbm.into());
            let _ = DeleteDC(hdc_mem);
            ReleaseDC(Some(hwnd), hdc_screen);
            if !ok {
                return Err(DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"));
            }
            for px in bgra.chunks_exact_mut(4) {
                px.swap(0, 2);
                px[3] = 255;
            }
            RgbaImage::from_raw(width as u32, height as u32, bgra)
                .ok_or(DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?
        };

        let img = DynamicImage::ImageRgba8(rgba);
        let (phys_w, phys_h) = img.dimensions();
        let (final_img, affine) = if let Some(region) = opts.region {
            let rx = region.x.round().clamp(0.0, (phys_w - 1) as f64) as u32;
            let ry = region.y.round().clamp(0.0, (phys_h - 1) as f64) as u32;
            let rw = region.width.round().max(1.0).min((phys_w - rx) as f64) as u32;
            let rh = region.height.round().max(1.0).min((phys_h - ry) as f64) as u32;
            (img.crop_imm(rx, ry, rw, rh), [1.0, 0.0, 0.0, 1.0, rx as f64, ry as f64])
        } else if let Some(max_dim) = opts.max_dimension
            && (phys_w > max_dim || phys_h > max_dim)
        {
            let ratio = (max_dim as f64 / phys_w.max(phys_h) as f64).min(1.0);
            let nw = ((phys_w as f64 * ratio).round() as u32).max(1);
            let nh = ((phys_h as f64 * ratio).round() as u32).max(1);
            (
                img.resize_exact(nw, nh, image::imageops::FilterType::Triangle),
                [window.bounds.width / nw as f64, 0.0, 0.0, window.bounds.height / nh as f64, 0.0, 0.0],
            )
        } else {
            (img, [1.0, 0.0, 0.0, 1.0, 0.0, 0.0])
        };

        let (out_w, out_h) = final_img.dimensions();
        let mut buf = Cursor::new(Vec::new());
        final_img
            .write_to(&mut buf, ImageFormat::Png)
            .map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        let bytes = buf.into_inner();
        let sha256 = sha256_hex(&bytes);
        Ok(CaptureFrame {
            window: window.clone(),
            image_base64: BASE64.encode(&bytes),
            mime_type: "image/png".into(),
            width: out_w,
            height: out_h,
            scale_factor: 1.0,
            image_to_window: affine,
            region: opts.region,
            sha256,
            captured_at_ms: now_ms(),
        })
    }

    fn perform_gui(
        &self,
        window: &WindowEntry,
        action: &GuiAction,
        delivery_mode: DeliveryMode,
        check_active: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<()> {
        if delivery_mode == DeliveryMode::Background {
            return self.perform_background_gui(window, action, check_active);
        }
        check_active()?;
        match action {
            GuiAction::Click { point, button, count, modifiers, require_focused_window } => {
                if *require_focused_window {
                    require_keyboard_window(window)?;
                }
                let sx = window.bounds.x + point.x;
                let sy = window.bounds.y + point.y;
                require_mouse_window(window, sx, sy)?;
                let (down, up) = match button {
                    MouseButton::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
                    MouseButton::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
                    MouseButton::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
                };
                let mod_vks: Vec<VIRTUAL_KEY> = modifiers.iter().filter_map(|m| vk_from_key(m)).collect();
                if !mod_vks.is_empty() {
                    require_keyboard_window(window)?;
                }
                check_active()?;
                for vk in &mod_vks {
                    let inp = INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: *vk, dwExtraInfo: XOPC_WIN_EXTRA_INFO, ..Default::default() } } };
                    unsafe { let _ = SendInput(&[inp], std::mem::size_of::<INPUT>() as i32); }
                }
                let clicked = (|| -> DriverResult<()> {
                    for _ in 0..*count {
                        require_mouse_window(window, sx, sy)?;
                        check_active()?;
                        send_mouse_abs(sx, sy, MOUSEEVENTF_MOVE | down, 0);
                        send_mouse_abs(sx, sy, up, 0);
                        thread::sleep(Duration::from_millis(25));
                    }
                    Ok(())
                })();
                for vk in mod_vks.iter().rev() {
                    let inp = INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: *vk, dwFlags: KEYEVENTF_KEYUP, dwExtraInfo: XOPC_WIN_EXTRA_INFO, ..Default::default() } } };
                    unsafe { let _ = SendInput(&[inp], std::mem::size_of::<INPUT>() as i32); }
                }
                clicked
            }
            GuiAction::Hover { point } => {
                let x = window.bounds.x + point.x;
                let y = window.bounds.y + point.y;
                require_mouse_window(window, x, y)?;
                check_active()?;
                send_mouse_abs(x, y, MOUSEEVENTF_MOVE, 0);
                Ok(())
            }
            GuiAction::Drag { from, to, duration_ms } => {
                let sx = window.bounds.x + from.x;
                let sy = window.bounds.y + from.y;
                let ex = window.bounds.x + to.x;
                let ey = window.bounds.y + to.y;
                require_mouse_window(window, sx, sy)?;
                require_mouse_window(window, ex, ey)?;
                check_active()?;
                send_mouse_abs(sx, sy, MOUSEEVENTF_MOVE | MOUSEEVENTF_LEFTDOWN, 0);
                let steps = 16usize;
                let mut last = (sx, sy);
                let moved = (|| -> DriverResult<()> {
                    for i in 1..=steps {
                        let t = i as f64 / steps as f64;
                        let next = (sx + (ex - sx) * t, sy + (ey - sy) * t);
                        require_mouse_window(window, next.0, next.1)?;
                        check_active()?;
                        send_mouse_abs(next.0, next.1, MOUSEEVENTF_MOVE, 0);
                        last = next;
                        thread::sleep(Duration::from_millis((*duration_ms / steps as u64).max(8)));
                    }
                    Ok(())
                })();
                send_mouse_abs(last.0, last.1, MOUSEEVENTF_LEFTUP, 0);
                moved
            }
            GuiAction::Scroll { point, delta_x, delta_y } => {
                let sx = window.bounds.x + point.x;
                let sy = window.bounds.y + point.y;
                require_mouse_window(window, sx, sy)?;
                check_active()?;
                if *delta_y != 0 {
                    send_mouse_abs(sx, sy, MOUSEEVENTF_MOVE | MOUSEEVENTF_WHEEL, (-*delta_y) as u32);
                }
                if *delta_x != 0 {
                    send_mouse_abs(sx, sy, MOUSEEVENTF_MOVE | MOUSEEVENTF_HWHEEL, (*delta_x) as u32);
                }
                Ok(())
            }
            GuiAction::PressKeys { keys, .. } => {
                require_keyboard_window(window)?;
                let vks: Vec<VIRTUAL_KEY> = keys
                    .iter()
                    .map(|k| vk_from_key(k).ok_or(DriverError::Coded("COMPUTER_KEY_NOT_SUPPORTED")))
                    .collect::<DriverResult<Vec<_>>>()?;
                let mut inputs = Vec::with_capacity(vks.len() * 2);
                for vk in &vks {
                    inputs.push(INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: *vk, dwExtraInfo: XOPC_WIN_EXTRA_INFO, ..Default::default() } } });
                }
                for vk in vks.iter().rev() {
                    inputs.push(INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: *vk, dwFlags: KEYEVENTF_KEYUP, dwExtraInfo: XOPC_WIN_EXTRA_INFO, ..Default::default() } } });
                }
                check_active()?;
                send_keyboard_inputs(&inputs)?;
                Ok(())
            }
            GuiAction::TypeText { text, point, .. } => {
                if let Some(pt) = point {
                    self.perform_gui(
                        window,
                        &GuiAction::Click { point: *pt, button: MouseButton::Left, count: 1, modifiers: vec![], require_focused_window: false },
                        delivery_mode,
                        check_active,
                    )?;
                    thread::sleep(Duration::from_millis(30));
                }
                let mut inputs = Vec::new();
                for unit in text.encode_utf16() {
                    inputs.push(INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wScan: unit, dwFlags: KEYEVENTF_UNICODE, dwExtraInfo: XOPC_WIN_EXTRA_INFO, ..Default::default() } } });
                    inputs.push(INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wScan: unit, dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, dwExtraInfo: XOPC_WIN_EXTRA_INFO, ..Default::default() } } });
                }
                for chunk in inputs.chunks(40) {
                    require_keyboard_window(window)?;
                    check_active()?;
                    send_keyboard_inputs(chunk)?;
                }
                Ok(())
            }
            GuiAction::Wait { .. } => Ok(()),
        }
    }

    fn ocr_window(&self, _window: &WindowEntry, _region: Option<Bounds>) -> DriverResult<Vec<OcrBlock>> {
        Ok(Vec::new())
    }

    fn arm_input_arbiter(&self, _stop_flag: Arc<AtomicBool>, _human_flag: Arc<AtomicBool>) -> DriverResult<()> {
        self.arbiter_active.store(true, Ordering::SeqCst);
        Ok(())
    }

    fn disarm_input_arbiter(&self) {
        self.arbiter_active.store(false, Ordering::SeqCst);
    }

    fn emergency_release_inputs(&self) {
        let mut inputs = Vec::new();
        for vk in [VK_CONTROL, VK_MENU, VK_SHIFT] {
            inputs.push(INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: KEYEVENTF_KEYUP, dwExtraInfo: XOPC_WIN_EXTRA_INFO, ..Default::default() } } });
        }
        unsafe { let _ = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32); }
    }
}
