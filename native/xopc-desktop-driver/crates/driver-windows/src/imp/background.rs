use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::UI::Accessibility::{
    IUIAutomationElement, IUIAutomationValuePattern, UIA_DocumentControlTypeId,
    UIA_EditControlTypeId, UIA_ValuePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, MAPVK_VK_TO_VSC_EX, MapVirtualKeyW, VK_BACK, VK_CONTROL, VK_LWIN, VK_MENU,
    VK_RWIN, VK_SHIFT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GA_ROOT, GUITHREADINFO, GetAncestor, GetForegroundWindow, GetGUIThreadInfo,
    GetWindowThreadProcessId, RealGetWindowClassW, SMTO_ABORTIFHUNG, SMTO_BLOCK, SMTO_ERRORONEXIT,
    SendMessageTimeoutW, WM_CHAR, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP,
    WindowFromPoint,
};
use windows::core::BSTR;
use xopc_driver_core::{AxInspectOptions, DriverError, DriverResult, PlatformBackend};
use xopc_driver_protocol::{GuiAction, MouseButton, Point, WindowEntry};

use super::{WindowsBackend, create_uia, target_hwnd, vk_from_key};

const UNSUPPORTED: &str = "COMPUTER_BACKGROUND_INPUT_UNSUPPORTED";
const EDITABLE_REQUIRED: &str = "COMPUTER_EDITABLE_TARGET_REQUIRED";

fn not_dispatched(code: &'static str) -> DriverError {
    DriverError::NotDispatched(code)
}

fn in_rect(point: Point, bounds: xopc_driver_protocol::Bounds) -> bool {
    point.x >= bounds.x
        && point.x < bounds.x + bounds.width
        && point.y >= bounds.y
        && point.y < bounds.y + bounds.height
}

fn target_thread(window: &WindowEntry, root: HWND) -> DriverResult<u32> {
    let mut pid = 0;
    let thread = unsafe { GetWindowThreadProcessId(root, Some(&mut pid)) };
    if thread == 0 || pid != window.pid {
        return Err(not_dispatched("COMPUTER_WINDOW_CHANGED"));
    }
    Ok(thread)
}

fn scoped_message_target(
    window: &WindowEntry,
    root: HWND,
    element: &IUIAutomationElement,
) -> DriverResult<HWND> {
    let thread = target_thread(window, root)?;
    let handle =
        unsafe { element.CurrentNativeWindowHandle() }.map_err(|_| not_dispatched(UNSUPPORTED))?;
    // WPF elements share the HWND of their containing window.
    let handle = if handle.0.is_null() { root } else { handle };
    let mut pid = 0;
    let recipient_thread = unsafe { GetWindowThreadProcessId(handle, Some(&mut pid)) };
    if recipient_thread != thread
        || pid != window.pid
        || unsafe { GetAncestor(handle, GA_ROOT) != root }
    {
        return Err(not_dispatched("COMPUTER_WINDOW_CHANGED"));
    }
    if unsafe { GetForegroundWindow() } != root {
        return Err(not_dispatched("COMPUTER_WINDOW_NOT_FOCUSED"));
    }
    Ok(handle)
}

fn modifiers_released() -> DriverResult<()> {
    if [VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
        .into_iter()
        .any(|key| unsafe { GetAsyncKeyState(i32::from(key.0)) } < 0)
    {
        return Err(not_dispatched(UNSUPPORTED));
    }
    Ok(())
}

fn require_editor_focus(element: &IUIAutomationElement) -> DriverResult<()> {
    if !unsafe { element.CurrentHasKeyboardFocus() }.is_ok_and(|value| value.as_bool()) {
        return Err(not_dispatched("COMPUTER_OBSERVATION_CHANGED"));
    }
    Ok(())
}

fn recheck_key_recipient(
    window: &WindowEntry,
    root: HWND,
    target: HWND,
    element: &IUIAutomationElement,
) -> DriverResult<()> {
    if scoped_message_target(window, root, element).ok() != Some(target)
        || require_editor_focus(element).is_err()
    {
        return Err(DriverError::Coded("COMPUTER_OBSERVATION_CHANGED"));
    }
    Ok(())
}

fn is_native_edit(window: HWND) -> bool {
    let mut name = [0u16; 256];
    let length = unsafe { RealGetWindowClassW(window, &mut name) } as usize;
    let name = String::from_utf16_lossy(&name[..length]).to_ascii_lowercase();
    if name == "edit" {
        return true;
    }
    // WinForms registers a superclass of the standard Edit control.
    let Some(suffix) = name.strip_prefix("windowsforms10.edit.app.0.") else {
        return false;
    };
    let Some((id, runtime)) = suffix.split_once("_r") else {
        return false;
    };
    let Some((runtime, domain)) = runtime.split_once("_ad") else {
        return false;
    };
    !id.is_empty()
        && id.bytes().all(|byte| byte.is_ascii_hexdigit())
        && !runtime.is_empty()
        && runtime.bytes().all(|byte| byte.is_ascii_digit())
        && !domain.is_empty()
        && domain.bytes().all(|byte| byte.is_ascii_digit())
}

impl WindowsBackend {
    fn background_editor(
        &self,
        window: &WindowEntry,
        root: HWND,
        point: Option<Point>,
        expected_focused_ref: Option<&str>,
    ) -> DriverResult<(IUIAutomationElement, IUIAutomationValuePattern)> {
        let snapshot = self
            .inspect_ax(window, &AxInspectOptions::default())
            .map_err(|err| not_dispatched(err.code()))?;
        let mut matches = snapshot.elements.iter().filter(|node| {
            node.input_allowed
                && if let Some(point) = point {
                    node.bounds.is_some_and(|bounds| in_rect(point, bounds))
                } else {
                    node.focused
                }
        });
        let node = matches
            .next()
            .ok_or_else(|| not_dispatched(EDITABLE_REQUIRED))?;
        if matches.next().is_some() {
            return Err(not_dispatched(EDITABLE_REQUIRED));
        }
        if point.is_none() && expected_focused_ref != Some(node.ref_id.as_str()) {
            return Err(not_dispatched("COMPUTER_OBSERVATION_CHANGED"));
        }
        let rid = self
            .runtime_ids
            .lock()
            .unwrap()
            .get(&(window.pid, window.window_id.clone(), node.ref_id.clone()))
            .cloned()
            .ok_or_else(|| not_dispatched(EDITABLE_REQUIRED))?;
        let uia = create_uia().map_err(|err| not_dispatched(err.code()))?;
        let element = self
            .find_element_by_runtime_id(&uia, root, &rid)
            .map_err(|err| not_dispatched(err.code()))?;

        let certified = unsafe {
            element
                .CurrentProcessId()
                .is_ok_and(|pid| pid as u32 == window.pid)
                && element
                    .CurrentIsEnabled()
                    .is_ok_and(|value| value.as_bool())
                && element
                    .CurrentIsPassword()
                    .is_ok_and(|value| !value.as_bool())
                && element
                    .CurrentIsOffscreen()
                    .is_ok_and(|value| !value.as_bool())
                && element.CurrentControlType().is_ok_and(|kind| {
                    kind == UIA_EditControlTypeId || kind == UIA_DocumentControlTypeId
                })
        };
        let still_targeted = unsafe {
            if let Some(point) = point {
                element.CurrentBoundingRectangle().is_ok_and(|rect| {
                    let x = window.bounds.x + point.x;
                    let y = window.bounds.y + point.y;
                    x >= rect.left as f64
                        && x < rect.right as f64
                        && y >= rect.top as f64
                        && y < rect.bottom as f64
                })
            } else {
                uia.GetFocusedElement().is_ok_and(|focused| {
                    uia.CompareElements(&element, &focused)
                        .is_ok_and(|same| same.as_bool())
                })
            }
        };
        if !certified || !still_targeted {
            return Err(not_dispatched(EDITABLE_REQUIRED));
        }
        let value =
            unsafe { element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }
                .map_err(|_| not_dispatched(EDITABLE_REQUIRED))?;
        if !unsafe { value.CurrentIsReadOnly() }.is_ok_and(|read_only| !read_only.as_bool()) {
            return Err(not_dispatched(EDITABLE_REQUIRED));
        }
        Ok((element, value))
    }

    pub(super) fn perform_background_gui(
        &self,
        window: &WindowEntry,
        action: &GuiAction,
        check_active: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<()> {
        let root = target_hwnd(window).map_err(|err| not_dispatched(err.code()))?;
        let thread = target_thread(window, root)?;
        match action {
            GuiAction::TypeText {
                text,
                point,
                expected_focused_ref,
            } => {
                if text.contains('\0') {
                    return Err(not_dispatched("COMPUTER_INVALID_INPUT"));
                }
                let (element, value) =
                    self.background_editor(window, root, *point, expected_focused_ref.as_deref())?;
                let existing = unsafe { value.CurrentValue() }
                    .map_err(|_| not_dispatched(EDITABLE_REQUIRED))?;
                let mut combined = existing.to_string();
                let text = text.replace("\r\n", "\n").replace('\n', "\r\n");
                if combined.len().saturating_add(text.len()) > 65_536 {
                    return Err(not_dispatched("COMPUTER_INPUT_LIMIT"));
                }
                combined.push_str(&text);
                if !unsafe { value.CurrentValue() }.is_ok_and(|latest| latest == existing) {
                    return Err(not_dispatched("COMPUTER_OBSERVATION_CHANGED"));
                }
                if point.is_none() {
                    require_editor_focus(&element)?;
                }
                target_thread(window, root)?;
                check_active().map_err(|err| not_dispatched(err.code()))?;
                // UI Automation writes to the certified control without changing desktop focus.
                unsafe { value.SetValue(&BSTR::from(combined.as_str())) }
                    .map_err(|_| DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))
            }
            GuiAction::Click {
                point,
                button: MouseButton::Left,
                count: 1,
                modifiers,
                require_focused_window: false,
            } if modifiers.is_empty() => {
                let (element, _) = self.background_editor(window, root, Some(*point), None)?;
                let target = scoped_message_target(window, root, &element)?;
                let mut client = POINT {
                    x: (window.bounds.x + point.x).round() as i32,
                    y: (window.bounds.y + point.y).round() as i32,
                };
                if unsafe { WindowFromPoint(client) } != target {
                    return Err(not_dispatched("COMPUTER_WINDOW_NOT_HIT"));
                }
                if !unsafe { ScreenToClient(target, &mut client) }.as_bool() {
                    return Err(not_dispatched(UNSUPPORTED));
                }
                let x = i16::try_from(client.x).map_err(|_| not_dispatched(UNSUPPORTED))? as u16;
                let y = i16::try_from(client.y).map_err(|_| not_dispatched(UNSUPPORTED))? as u16;
                let parameter = LPARAM((u32::from(x) | (u32::from(y) << 16)) as isize);
                modifiers_released()?;
                check_active().map_err(|err| not_dispatched(err.code()))?;
                send_window_message(target, WM_LBUTTONDOWN, WPARAM(1), parameter)?;
                if scoped_message_target(window, root, &element).ok() != Some(target) {
                    return Err(DriverError::Coded("COMPUTER_WINDOW_CHANGED"));
                }
                check_active()?;
                send_window_message(target, WM_LBUTTONUP, WPARAM(0), parameter)
            }
            GuiAction::PressKeys {
                keys,
                expected_focused_ref,
            } => {
                let [key] = keys.as_slice() else {
                    return Err(not_dispatched(UNSUPPORTED));
                };
                if !matches!(
                    key.as_str(),
                    "home"
                        | "end"
                        | "left"
                        | "right"
                        | "up"
                        | "down"
                        | "pageup"
                        | "pagedown"
                        | "delete"
                        | "backspace"
                ) {
                    return Err(not_dispatched(UNSUPPORTED));
                }
                let (element, value) =
                    self.background_editor(window, root, None, expected_focused_ref.as_deref())?;
                let target = scoped_message_target(window, root, &element)?;
                let mut info = GUITHREADINFO {
                    cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                    ..Default::default()
                };
                if unsafe { GetGUIThreadInfo(thread, &mut info).is_err() }
                    || info.hwndFocus != target
                {
                    return Err(not_dispatched("COMPUTER_WINDOW_NOT_FOCUSED"));
                }
                let vk = vk_from_key(key).ok_or_else(|| not_dispatched(UNSUPPORTED))?;
                let before_backspace = if vk == VK_BACK && target != root {
                    if !is_native_edit(target) {
                        return Err(not_dispatched(UNSUPPORTED));
                    }
                    Some(
                        unsafe { value.CurrentValue() }
                            .map_err(|_| not_dispatched(EDITABLE_REQUIRED))?,
                    )
                } else {
                    None
                };
                let scan = unsafe { MapVirtualKeyW(u32::from(vk.0), MAPVK_VK_TO_VSC_EX) };
                if scan == 0 {
                    return Err(not_dispatched(UNSUPPORTED));
                }
                let parameter =
                    1 | ((scan & 0xff) << 16) | (u32::from(scan & 0xff00 == 0xe000) << 24);
                modifiers_released()?;
                require_editor_focus(&element)?;
                check_active().map_err(|err| not_dispatched(err.code()))?;
                let key = WPARAM(vk.0 as usize);
                send_window_message(target, WM_KEYDOWN, key, LPARAM(parameter as isize))?;
                if let Some(before) = before_backspace {
                    let current = unsafe { value.CurrentValue() }
                        .map_err(|_| DriverError::Coded("COMPUTER_NATIVE_ACTION_FAILED"))?;
                    if current == before {
                        if !unsafe { value.CurrentIsReadOnly() }.is_ok_and(|flag| !flag.as_bool())
                            || !unsafe { element.CurrentIsPassword() }
                                .is_ok_and(|flag| !flag.as_bool())
                            || !unsafe { element.CurrentIsEnabled() }
                                .is_ok_and(|flag| flag.as_bool())
                        {
                            return Err(DriverError::Coded("COMPUTER_EDITABLE_TARGET_REQUIRED"));
                        }
                        modifiers_released().map_err(|err| DriverError::Coded(err.code()))?;
                        recheck_key_recipient(window, root, target, &element)?;
                        check_active()?;
                        // Synchronous key messages bypass TranslateMessage, which supplies Backspace to Edit.
                        send_window_message(target, WM_CHAR, key, LPARAM(parameter as isize))?;
                    }
                }
                recheck_key_recipient(window, root, target, &element)?;
                check_active()?;
                send_window_message(
                    target,
                    WM_KEYUP,
                    key,
                    LPARAM((parameter | 0xc000_0000) as isize),
                )
            }
            _ => Err(not_dispatched(UNSUPPORTED)),
        }
    }
}

fn send_window_message(target: HWND, message: u32, key: WPARAM, data: LPARAM) -> DriverResult<()> {
    // A timeout after a send cannot prove that the target did not process it.
    let result = unsafe {
        SendMessageTimeoutW(
            target,
            message,
            key,
            data,
            SMTO_BLOCK | SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT,
            1_000,
            None,
        )
    };
    if result.0 == 0 {
        return Err(DriverError::Coded("COMPUTER_NATIVE_ACTION_FAILED"));
    }
    Ok(())
}
