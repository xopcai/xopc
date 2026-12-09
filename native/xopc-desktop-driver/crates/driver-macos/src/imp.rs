use std::collections::HashMap;
use std::ffi::c_void;
use std::fs;
use std::io::Cursor;
use std::hash::{Hash, Hasher};
use std::process::Command;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use core_foundation::array::CFArray;
use core_foundation::base::{CFEqual, CFHash, CFRelease, CFRetain, CFType, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_graphics::event::{
    CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, EventField,
};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::{CGPoint, CGSize};
use foreign_types_shared::ForeignType;
use core_graphics::window::{
    CGWindowID, kCGNullWindowID, kCGWindowListExcludeDesktopElements, kCGWindowListOptionAll,
    kCGWindowListOptionOnScreenOnly,
};
use image::{DynamicImage, GenericImageView, ImageFormat};
use xopc_driver_core::{
    AxInspectOptions, CaptureOptions, DriverError, DriverResult, LiveElementBinding,
    PlatformBackend, now_ms, sha256_hex,
};
use xopc_driver_protocol::*;

type AXUIElementRef = *const c_void;
type AXValueRef = *const c_void;
type AXError = i32;

const K_AX_ERROR_SUCCESS: AXError = 0;
const K_AX_VALUE_CGPOINT_TYPE: u32 = 1;
const K_AX_VALUE_CGSIZE_TYPE: u32 = 2;
const CG_DOCK_WINDOW_LEVEL_KEY: i32 = 7;
const CG_CURSOR_WINDOW_LEVEL_KEY: i32 = 19;

const XOPC_SYNTHETIC_EVENT_TAG: i64 = 0x584F_5043; // "XOPC"

fn is_emergency_stop_key(keycode: i64, flags: CGEventFlags) -> bool {
    let modifiers = CGEventFlags::CGEventFlagControl
        | CGEventFlags::CGEventFlagAlternate
        | CGEventFlags::CGEventFlagCommand
        | CGEventFlags::CGEventFlagShift
        | CGEventFlags::CGEventFlagSecondaryFn;
    let shortcut = CGEventFlags::CGEventFlagControl | CGEventFlags::CGEventFlagAlternate;
    keycode == 0x35 && flags & modifiers == shortcut
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emergency_stop_uses_only_control_and_option_with_escape() {
        let stop = CGEventFlags::CGEventFlagControl | CGEventFlags::CGEventFlagAlternate;

        assert!(is_emergency_stop_key(0x35, stop));
        assert!(!is_emergency_stop_key(0x24, stop));
        assert!(!is_emergency_stop_key(0x35, stop | CGEventFlags::CGEventFlagShift));
        assert!(!is_emergency_stop_key(0x35, stop | CGEventFlags::CGEventFlagCommand));
        assert!(!is_emergency_stop_key(0x35, stop | CGEventFlags::CGEventFlagSecondaryFn));
        let force_quit = CGEventFlags::CGEventFlagCommand
            | CGEventFlags::CGEventFlagAlternate
            | CGEventFlags::CGEventFlagShift;
        assert!(!is_emergency_stop_key(0x35, force_quit));
    }
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCreateSystemWide() -> AXUIElementRef;
    fn AXUIElementGetPid(element: AXUIElementRef, pid: *mut i32) -> AXError;
    fn AXUIElementCopyElementAtPosition(
        application: AXUIElementRef, x: f32, y: f32, element: *mut AXUIElementRef,
    ) -> AXError;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: *const c_void,
        value: *mut CFTypeRef,
    ) -> AXError;
    fn AXUIElementSetAttributeValue(
        element: AXUIElementRef,
        attribute: *const c_void,
        value: CFTypeRef,
    ) -> AXError;
    fn AXUIElementCopyActionNames(element: AXUIElementRef, names: *mut CFTypeRef) -> AXError;
    fn AXUIElementPerformAction(element: AXUIElementRef, action: *const c_void) -> AXError;
    fn AXValueGetValue(value: AXValueRef, value_type: u32, value_ptr: *mut c_void) -> bool;
    fn _AXUIElementGetWindow(element: AXUIElementRef, window_id: *mut CGWindowID) -> AXError;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGWindowListCopyWindowInfo(option: u32, relative_to: CGWindowID) -> CFTypeRef;
    fn CGWindowLevelForKey(key: i32) -> i32;
    fn CGEventPostToPid(pid: i32, event: *mut c_void);
    fn CGEventKeyboardSetUnicodeString(event: *mut c_void, len: usize, chars: *const u16);
    fn CGEventCreateScrollWheelEvent2(
        source: *const c_void,
        units: u32,
        wheel_count: u32,
        wheel1: i32,
        wheel2: i32,
        wheel3: i32,
    ) -> *mut c_void;
    fn CGEventSetIntegerValueField(event: *mut c_void, field: u32, value: i64);
    fn CGEventSetLocation(event: *mut c_void, location: CGPoint);
    fn CGEventPost(tap: u32, event: *mut c_void);
}

struct OwnedAxRef(AXUIElementRef);
unsafe impl Send for OwnedAxRef {}
unsafe impl Sync for OwnedAxRef {}

impl OwnedAxRef {
    fn retain(raw: AXUIElementRef) -> Self {
        unsafe { CFRetain(raw) };
        Self(raw)
    }

    fn take(raw: AXUIElementRef) -> Self {
        Self(raw)
    }

    fn as_ptr(&self) -> AXUIElementRef {
        self.0
    }
}

impl Clone for OwnedAxRef {
    fn clone(&self) -> Self {
        Self::retain(self.0)
    }
}

impl PartialEq for OwnedAxRef {
    fn eq(&self, other: &Self) -> bool {
        unsafe { CFEqual(self.0, other.0) != 0 }
    }
}

impl Eq for OwnedAxRef {}

impl Hash for OwnedAxRef {
    fn hash<H: Hasher>(&self, state: &mut H) {
        unsafe { CFHash(self.0) }.hash(state);
    }
}

impl Drop for OwnedAxRef {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

fn ax_copy_attr(el: AXUIElementRef, attr: &str) -> Option<CFType> {
    let key = CFString::new(attr);
    let mut out: CFTypeRef = ptr::null();
    let err = unsafe {
        AXUIElementCopyAttributeValue(el, key.as_concrete_TypeRef() as *const c_void, &mut out)
    };
    if err == K_AX_ERROR_SUCCESS && !out.is_null() {
        Some(unsafe { CFType::wrap_under_create_rule(out) })
    } else {
        None
    }
}

fn ax_attr_string(el: AXUIElementRef, attr: &str) -> Option<String> {
    let val = ax_copy_attr(el, attr)?;
    val.downcast::<CFString>().map(|s| s.to_string())
}

fn ax_attr_bool(el: AXUIElementRef, attr: &str) -> Option<bool> {
    let val = ax_copy_attr(el, attr)?;
    val.downcast::<CFBoolean>().map(|b| b.into())
}

fn ax_attr_bounds(el: AXUIElementRef) -> Option<Bounds> {
    let pos_val = ax_copy_attr(el, "AXPosition")?;
    let size_val = ax_copy_attr(el, "AXSize")?;
    let mut pt = CGPoint::new(0.0, 0.0);
    let mut sz = CGSize::new(0.0, 0.0);
    let ok_p = unsafe {
        AXValueGetValue(
            pos_val.as_CFTypeRef(),
            K_AX_VALUE_CGPOINT_TYPE,
            (&mut pt as *mut CGPoint).cast(),
        )
    };
    let ok_s = unsafe {
        AXValueGetValue(
            size_val.as_CFTypeRef(),
            K_AX_VALUE_CGSIZE_TYPE,
            (&mut sz as *mut CGSize).cast(),
        )
    };
    if ok_p && ok_s && sz.width > 0.0 && sz.height > 0.0 {
        Some(Bounds {
            x: pt.x,
            y: pt.y,
            width: sz.width,
            height: sz.height,
        })
    } else {
        None
    }
}

fn ax_actions(el: AXUIElementRef) -> Vec<String> {
    let mut out: CFTypeRef = ptr::null();
    let err = unsafe { AXUIElementCopyActionNames(el, &mut out) };
    if err != K_AX_ERROR_SUCCESS || out.is_null() {
        return Vec::new();
    }
    let arr: CFArray<CFString> = unsafe { CFArray::wrap_under_create_rule(out as *const _) };
    arr.iter().map(|s| s.to_string()).collect()
}

fn ax_children(el: AXUIElementRef) -> Vec<OwnedAxRef> {
    let Some(val) = ax_copy_attr(el, "AXChildren") else {
        return Vec::new();
    };
    let Some(arr) = val.downcast::<CFArray>() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len() as usize);
    for item in arr.iter() {
        let raw = *item;
        if !raw.is_null() {
            out.push(OwnedAxRef::retain(raw));
        }
    }
    out
}

fn ax_window_id(el: AXUIElementRef) -> Option<u32> {
    let mut wid: CGWindowID = 0;
    let err = unsafe { _AXUIElementGetWindow(el, &mut wid) };
    if err == K_AX_ERROR_SUCCESS && wid > 0 {
        Some(wid)
    } else {
        None
    }
}

fn require_keyboard_window(window: &WindowEntry, mode: DeliveryMode) -> DriverResult<()> {
    let error = DriverError::Coded("COMPUTER_WINDOW_NOT_FOCUSED");
    let app = OwnedAxRef::take(unsafe { AXUIElementCreateApplication(window.pid as i32) });
    if app.as_ptr().is_null() {
        return Err(error);
    }
    if mode == DeliveryMode::ManagedForeground {
        let system = OwnedAxRef::take(unsafe { AXUIElementCreateSystemWide() });
        if system.as_ptr().is_null() {
            return Err(error);
        }
        let Some(focused) = ax_copy_attr(system.as_ptr(), "AXFocusedApplication") else {
            return Err(error);
        };
        let mut pid = 0;
        if unsafe { AXUIElementGetPid(focused.as_CFTypeRef(), &mut pid) } != K_AX_ERROR_SUCCESS
            || pid as u32 != window.pid {
            return Err(error);
        }
    }
    let Some(focused) = ax_copy_attr(app.as_ptr(), "AXFocusedWindow") else {
        return Err(error);
    };
    if ax_window_id(focused.as_CFTypeRef()).is_some_and(|id| Ok(id) == window.window_id.parse::<u32>()) {
        return Ok(());
    }
    Err(error)
}

fn require_mouse_window(window: &WindowEntry, point: CGPoint, mode: DeliveryMode) -> DriverResult<()> {
    let raw = unsafe { CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID,
    ) };
    if !raw.is_null() {
        let windows: CFArray<CFType> = unsafe { CFArray::wrap_under_create_rule(raw as *const _) };
        for item in windows.iter() {
            let Some(raw_dict) = item.downcast::<CFDictionary>() else { continue };
            let dict: CFDictionary<CFString, CFType> = unsafe {
                CFDictionary::wrap_under_get_rule(raw_dict.as_concrete_TypeRef() as *const _)
            };
            let pid = dict_i64(&dict, "kCGWindowOwnerPID");
            if mode == DeliveryMode::Background && pid != Some(window.pid as i64) {
                continue;
            }
            let Some(bounds) = dict_bounds(&dict) else { continue };
            if point.x < bounds.x || point.y < bounds.y
                || point.x >= bounds.x + bounds.width || point.y >= bounds.y + bounds.height {
                continue;
            }
            if pid == Some(window.pid as i64)
                && dict_i64(&dict, "kCGWindowNumber").is_some_and(|id| Ok(id) == window.window_id.parse::<i64>()) {
                return Ok(());
            }
            if let (Some(pid), Some(layer)) = (pid.and_then(|value| i32::try_from(value).ok()), dict_i64(&dict, "kCGWindowLayer")) {
                // WindowServer draws the cursor without receiving clicks there.
                if layer == i64::from(unsafe { CGWindowLevelForKey(CG_CURSOR_WINDOW_LEVEL_KEY) })
                    && owns_system_window(pid, b"/System/Library/PrivateFrameworks/SkyLight.framework/", b"/Resources/WindowServer")
                {
                    continue;
                }
                // The Dock can report full-display bounds even where it does not receive input.
                if layer == i64::from(unsafe { CGWindowLevelForKey(CG_DOCK_WINDOW_LEVEL_KEY) })
                    && owns_system_window(pid, b"/System/Library/CoreServices/Dock.app/", b"/Contents/MacOS/Dock")
                    && ax_hit_matches(window, point)
                {
                    continue;
                }
            }
            break;
        }
    }
    Err(DriverError::Coded("COMPUTER_WINDOW_NOT_HIT"))
}

fn ax_hit_matches(window: &WindowEntry, point: CGPoint) -> bool {
    let system = OwnedAxRef::take(unsafe { AXUIElementCreateSystemWide() });
    if system.as_ptr().is_null() {
        return false;
    }
    let mut hit = ptr::null();
    let result = unsafe { AXUIElementCopyElementAtPosition(system.as_ptr(), point.x as f32, point.y as f32, &mut hit) };
    if result != K_AX_ERROR_SUCCESS || hit.is_null() {
        return false;
    }
    let hit = OwnedAxRef::take(hit);
    let mut pid = 0;
    if unsafe { AXUIElementGetPid(hit.as_ptr(), &mut pid) } != K_AX_ERROR_SUCCESS || pid as u32 != window.pid {
        return false;
    }
    let id = ax_copy_attr(hit.as_ptr(), "AXWindow")
        .and_then(|parent| ax_window_id(parent.as_CFTypeRef()))
        .or_else(|| ax_window_id(hit.as_ptr()));
    id.is_some_and(|id| Ok(id) == window.window_id.parse::<u32>())
}

fn owns_system_window(pid: i32, directory: &[u8], executable_suffix: &[u8]) -> bool {
    let mut path = [0; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length = unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
    if length <= 0 {
        return false;
    }
    let path = path.split(|byte| *byte == 0).next().unwrap_or_default();
    path.starts_with(directory) && path.ends_with(executable_suffix)
}

fn dict_string(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<String> {
    let k = CFString::new(key);
    dict.find(k)?.downcast::<CFString>().map(|s| s.to_string())
}

fn dict_i64(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<i64> {
    let k = CFString::new(key);
    dict.find(k)?.downcast::<CFNumber>()?.to_i64()
}

fn dict_bool(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<bool> {
    let k = CFString::new(key);
    dict.find(k)?.downcast::<CFBoolean>().map(|b| b.into())
}

fn dict_bounds(dict: &CFDictionary<CFString, CFType>) -> Option<Bounds> {
    let k = CFString::new("kCGWindowBounds");
    let raw = dict.find(k)?;
    let bdict = raw.downcast::<CFDictionary>()?;
    let typed: CFDictionary<CFString, CFType> =
        unsafe { CFDictionary::wrap_under_get_rule(bdict.as_concrete_TypeRef() as *const _) };
    let num = |name: &str| -> Option<f64> {
        let nk = CFString::new(name);
        typed.find(nk)?.downcast::<CFNumber>()?.to_f64()
    };
    let x = num("X")?;
    let y = num("Y")?;
    let width = num("Width")?;
    let height = num("Height")?;
    if width > 0.0 && height > 0.0 {
        Some(Bounds { x, y, width, height })
    } else {
        None
    }
}

fn kernel_process_identity(pid: u32) -> DriverResult<String> {
    let out = Command::new("/bin/ps")
        .args(["-o", "lstart=", "-p", &pid.to_string()])
        .output()
        .map_err(|_| DriverError::Coded("COMPUTER_PROCESS_CHANGED"))?;
    if !out.status.success() {
        return Err(DriverError::Coded("COMPUTER_PROCESS_CHANGED"));
    }
    let started = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if started.is_empty() {
        return Err(DriverError::Coded("COMPUTER_PROCESS_CHANGED"));
    }
    Ok(format!("darwin:{pid}:{started}"))
}

fn bundle_id_for_pid(pid: u32) -> Option<String> {
    let out = Command::new("/usr/bin/lsappinfo")
        .args(["info", "-only", "bundleid", &format!("#{pid}")])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let quoted = text.split('"').nth(3)?;
    if quoted.is_empty() {
        None
    } else {
        Some(quoted.to_string())
    }
}

fn macos_keycode(key: &str) -> Option<u16> {
    Some(match key.to_ascii_lowercase().as_str() {
        "a" => 0x00, "s" => 0x01, "d" => 0x02, "f" => 0x03, "h" => 0x04, "g" => 0x05,
        "z" => 0x06, "x" => 0x07, "c" => 0x08, "v" => 0x09, "b" => 0x0B, "q" => 0x0C,
        "w" => 0x0D, "e" => 0x0E, "r" => 0x0F, "y" => 0x10, "t" => 0x11, "1" => 0x12,
        "2" => 0x13, "3" => 0x14, "4" => 0x15, "6" => 0x16, "5" => 0x17, "equal" => 0x18,
        "9" => 0x19, "7" => 0x1A, "minus" => 0x1B, "8" => 0x1C, "0" => 0x1D,
        "bracketright" => 0x1E, "o" => 0x1F, "u" => 0x20, "bracketleft" => 0x21,
        "i" => 0x22, "p" => 0x23, "return" => 0x24, "l" => 0x25, "j" => 0x26,
        "quote" => 0x27, "k" => 0x28, "semicolon" => 0x29, "backslash" => 0x2A,
        "comma" => 0x2B, "slash" => 0x2C, "n" => 0x2D, "m" => 0x2E, "period" => 0x2F,
        "tab" => 0x30, "space" => 0x31, "grave" => 0x32, "delete" | "backspace" => 0x33,
        "escape" => 0x35,
        "f1" => 0x7A, "f2" => 0x78, "f3" => 0x63, "f4" => 0x76, "f5" => 0x60, "f6" => 0x61,
        "f7" => 0x62, "f8" => 0x64, "f9" => 0x65, "f10" => 0x6D, "f11" => 0x67, "f12" => 0x6F,
        "home" => 0x73, "pageup" => 0x74, "end" => 0x77, "pagedown" => 0x79,
        "left" => 0x7B, "right" => 0x7C, "down" => 0x7D, "up" => 0x7E,
        _ => return None,
    })
}

fn flags_from_modifiers(mods: &[String]) -> CGEventFlags {
    let mut flags = CGEventFlags::CGEventFlagNull;
    for m in mods {
        match m.to_ascii_lowercase().as_str() {
            "cmd" => flags |= CGEventFlags::CGEventFlagCommand,
            "ctrl" => flags |= CGEventFlags::CGEventFlagControl,
            "alt" => flags |= CGEventFlags::CGEventFlagAlternate,
            "shift" => flags |= CGEventFlags::CGEventFlagShift,
            "fn" => flags |= CGEventFlags::CGEventFlagSecondaryFn,
            _ => {}
        }
    }
    flags
}

fn post_event(ev: &CGEvent, pid: u32, delivery_mode: DeliveryMode) {
    ev.set_integer_value_field(EventField::EVENT_SOURCE_USER_DATA, XOPC_SYNTHETIC_EVENT_TAG);
    match delivery_mode {
        DeliveryMode::Background => unsafe {
            CGEventPostToPid(pid as i32, ev.as_ptr() as *mut c_void);
        },
        DeliveryMode::ManagedForeground => {
            ev.post(CGEventTapLocation::HID);
        }
    }
}

pub struct MacOsBackend {
    live_elements: Mutex<HashMap<(u32, String, String), OwnedAxRef>>,
    next_ref: AtomicU64,
    arbiter_active: Mutex<Option<Arc<AtomicBool>>>,
}

impl MacOsBackend {
    pub fn new() -> Self {
        Self {
            live_elements: Mutex::new(HashMap::new()),
            next_ref: AtomicU64::new(1),
            arbiter_active: Mutex::new(None),
        }
    }

    fn find_ax_window(&self, pid: u32, target_wid: u32) -> DriverResult<OwnedAxRef> {
        let app_ref = OwnedAxRef::take(unsafe { AXUIElementCreateApplication(pid as i32) });
        if app_ref.as_ptr().is_null() {
            return Err(DriverError::Coded("COMPUTER_WINDOW_CHANGED"));
        }
        let Some(windows_val) = ax_copy_attr(app_ref.as_ptr(), "AXWindows") else {
            return Err(DriverError::Coded("COMPUTER_WINDOW_CHANGED"));
        };
        let Some(arr) = windows_val.downcast::<CFArray>() else {
            return Err(DriverError::Coded("COMPUTER_WINDOW_CHANGED"));
        };
        for item in arr.iter() {
            let ptr = *item;
            if !ptr.is_null() && ax_window_id(ptr) == Some(target_wid) {
                return Ok(OwnedAxRef::retain(ptr));
            }
        }
        // Check focused sheet / modal child windows when window ID is a child surface.
        if let Some(focused) = ax_copy_attr(app_ref.as_ptr(), "AXFocusedWindow")
            && ax_window_id(focused.as_CFTypeRef()) == Some(target_wid)
        {
            return Ok(OwnedAxRef::retain(focused.as_CFTypeRef()));
        }
        Err(DriverError::Coded("COMPUTER_WINDOW_CHANGED"))
    }
}

impl Default for MacOsBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl PlatformBackend for MacOsBackend {
    fn platform_name(&self) -> &'static str {
        "darwin"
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
            "ocr.native.v1".into(),
            "input.arbiter.v1".into(),
            "stop.global_hotkey.v1".into(),
            "scope.child_windows.v1".into(),
        ]
    }

    fn check_permissions(&self, _host_bundle_id: &str) -> DriverResult<PermissionStatus> {
        let accessibility = unsafe { AXIsProcessTrusted() };
        let screen_recording = unsafe { CGPreflightScreenCaptureAccess() };
        Ok(PermissionStatus {
            platform: "darwin".into(),
            accessibility,
            screen_recording,
            uia: false,
            at_spi: false,
            host_attributed: true,
        })
    }

    fn list_apps(&self, query: Option<&str>, _running_only: bool) -> DriverResult<Vec<AppEntry>> {
        let raw = unsafe {
            CGWindowListCopyWindowInfo(
                kCGWindowListOptionAll | kCGWindowListExcludeDesktopElements,
                kCGNullWindowID,
            )
        };
        if raw.is_null() {
            return Ok(Vec::new());
        }
        let arr: CFArray<CFType> = unsafe { CFArray::wrap_under_create_rule(raw as *const _) };
        let mut by_pid: HashMap<u32, AppEntry> = HashMap::new();
        for item in arr.iter() {
            let Some(dict_raw) = item.downcast::<CFDictionary>() else {
                continue;
            };
            let dict: CFDictionary<CFString, CFType> = unsafe {
                CFDictionary::wrap_under_get_rule(dict_raw.as_concrete_TypeRef() as *const _)
            };
            let Some(pid) = dict_i64(&dict, "kCGWindowOwnerPID").and_then(|v| u32::try_from(v).ok())
            else {
                continue;
            };
            if by_pid.contains_key(&pid) {
                continue;
            }
            let name = dict_string(&dict, "kCGWindowOwnerName").unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            let app_id = bundle_id_for_pid(pid).unwrap_or_else(|| format!("pid.{pid}.{name}"));
            by_pid.insert(
                pid,
                AppEntry {
                    app_id,
                    name,
                    pid,
                    running: true,
                    active: false,
                    bundle_path: None,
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

    fn list_windows(&self, pid: u32, include_child_surfaces: bool) -> DriverResult<Vec<WindowEntry>> {
        let identity = kernel_process_identity(pid)?;
        let app_id = bundle_id_for_pid(pid).unwrap_or_else(|| format!("pid.{pid}"));

        let on_screen_ids = {
            let raw = unsafe {
                CGWindowListCopyWindowInfo(
                    kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
                    kCGNullWindowID,
                )
            };
            let mut set = std::collections::HashSet::new();
            if !raw.is_null() {
                let arr: CFArray<CFType> = unsafe { CFArray::wrap_under_create_rule(raw as *const _) };
                for item in arr.iter() {
                    if let Some(d) = item.downcast::<CFDictionary>() {
                        let typed: CFDictionary<CFString, CFType> = unsafe {
                            CFDictionary::wrap_under_get_rule(d.as_concrete_TypeRef() as *const _)
                        };
                        if let Some(wid) = dict_i64(&typed, "kCGWindowNumber") {
                            set.insert(wid);
                        }
                    }
                }
            }
            set
        };

        let raw = unsafe {
            CGWindowListCopyWindowInfo(
                kCGWindowListOptionAll | kCGWindowListExcludeDesktopElements,
                kCGNullWindowID,
            )
        };
        if raw.is_null() {
            return Ok(Vec::new());
        }
        let arr: CFArray<CFType> = unsafe { CFArray::wrap_under_create_rule(raw as *const _) };
        let mut out = Vec::new();
        for item in arr.iter() {
            let Some(dict_raw) = item.downcast::<CFDictionary>() else {
                continue;
            };
            let dict: CFDictionary<CFString, CFType> = unsafe {
                CFDictionary::wrap_under_get_rule(dict_raw.as_concrete_TypeRef() as *const _)
            };
            let Some(owner_pid) = dict_i64(&dict, "kCGWindowOwnerPID").and_then(|v| u32::try_from(v).ok()) else {
                continue;
            };
            let owner_name = dict_string(&dict, "kCGWindowOwnerName").unwrap_or_default();
            let is_panel_service = include_child_surfaces
                && owner_name.contains("openAndSavePanelService");
            if owner_pid != pid && !is_panel_service {
                continue;
            }
            let layer = dict_i64(&dict, "kCGWindowLayer").unwrap_or(0) as i32;
            if layer != 0 && !include_child_surfaces {
                continue;
            }
            let Some(wid) = dict_i64(&dict, "kCGWindowNumber") else {
                continue;
            };
            let Some(bounds) = dict_bounds(&dict) else {
                continue;
            };
            if bounds.width < 20.0 || bounds.height < 20.0 {
                continue;
            }
            let is_on_screen = dict_bool(&dict, "kCGWindowIsOnscreen").unwrap_or(false)
                || on_screen_ids.contains(&wid);
            out.push(WindowEntry {
                window_id: wid.to_string(),
                pid: owner_pid,
                app_id: app_id.clone(),
                process_identity: if owner_pid == pid {
                    identity.clone()
                } else {
                    kernel_process_identity(owner_pid).unwrap_or_else(|_| identity.clone())
                },
                title: dict_string(&dict, "kCGWindowName").unwrap_or_default(),
                bounds,
                is_on_screen,
                on_current_space: on_screen_ids.contains(&wid) || is_on_screen,
                layer,
                is_child_surface: is_panel_service || layer != 0,
                parent_window_id: None,
            });
        }
        Ok(out)
    }

    fn process_identity(&self, pid: u32) -> DriverResult<String> {
        kernel_process_identity(pid)
    }

    fn prepare_app(&self, app_id: &str) -> DriverResult<()> {
        let status = Command::new("/usr/bin/open")
            .args(["-b", app_id])
            .status()
            .map_err(|_| DriverError::Coded("COMPUTER_APP_PREPARATION_REFUSED"))?;
        if status.success() {
            Ok(())
        } else {
            Err(DriverError::Coded("COMPUTER_APP_PREPARATION_REFUSED"))
        }
    }

    fn focus_window(&self, window: &WindowEntry) -> DriverResult<()> {
        let wid: u32 = window
            .window_id
            .parse()
            .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
        let ax_win = self.find_ax_window(window.pid, wid)?;
        let app = OwnedAxRef::take(unsafe { AXUIElementCreateApplication(window.pid as i32) });
        if app.as_ptr().is_null() {
            return Err(DriverError::Coded("COMPUTER_WINDOW_NOT_FOCUSED"));
        }
        let frontmost = CFString::new("AXFrontmost");
        let action = CFString::new("AXRaise");
        let (frontmost_err, raised) = unsafe {
            let frontmost_err = AXUIElementSetAttributeValue(
                app.as_ptr(), frontmost.as_concrete_TypeRef() as *const c_void,
                CFBoolean::true_value().as_CFTypeRef(),
            );
            let raised = AXUIElementPerformAction(ax_win.as_ptr(), action.as_concrete_TypeRef() as *const c_void);
            (frontmost_err, raised)
        };
        if frontmost_err == K_AX_ERROR_SUCCESS && raised == K_AX_ERROR_SUCCESS {
            return Ok(());
        }
        require_keyboard_window(window, DeliveryMode::ManagedForeground)
    }

    fn inspect_ax(&self, window: &WindowEntry, opts: &AxInspectOptions) -> DriverResult<AxSnapshot> {
        let wid: u32 = window
            .window_id
            .parse()
            .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
        let ax_root = self.find_ax_window(window.pid, wid)?;

        let mut elements = Vec::new();
        let mut identities: HashMap<OwnedAxRef, String> = self.live_elements.lock().unwrap()
            .iter()
            .filter(|((pid, wid, _), _)| *pid == window.pid && *wid == window.window_id)
            .map(|((_, _, id), element)| (element.clone(), id.clone()))
            .collect();
        let mut live_map = HashMap::new();
        let mut lines = Vec::new();
        let mut truncated = false;
        let mut truncation_reason: Option<String> = None;
        let mut next_index = 1u64;

        struct Frame {
            el: OwnedAxRef,
            parent_index: Option<u64>,
            depth: u32,
            in_web: bool,
        }

        let mut stack = vec![Frame {
            el: ax_root,
            parent_index: None,
            depth: 0,
            in_web: false,
        }];

        while let Some(frame) = stack.pop() {
            if elements.len() >= opts.max_elements {
                truncated = true;
                truncation_reason = Some("node_budget".into());
                break;
            }
            let raw = frame.el.as_ptr();
            let role = ax_attr_string(raw, "AXRole").unwrap_or_else(|| "AXUnknown".into());
            let subrole = ax_attr_string(raw, "AXSubrole");
            let in_web = frame.in_web || role == "AXWebArea";
            let label = ax_attr_string(raw, "AXTitle")
                .filter(|s| !s.is_empty())
                .or_else(|| ax_attr_string(raw, "AXDescription").filter(|s| !s.is_empty()))
                .or_else(|| ax_attr_string(raw, "AXPlaceholderValue").filter(|s| !s.is_empty()));
            let is_password = role == "AXSecureTextField"
                || subrole.as_deref() == Some("AXSecureTextField");
            let value = if is_password {
                None
            } else {
                ax_attr_string(raw, "AXValue")
                    .filter(|s| !s.is_empty() || matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox"))
            };
            let value_description = ax_attr_string(raw, "AXValueDescription");
            let enabled = ax_attr_bool(raw, "AXEnabled").unwrap_or(true);
            let selected = ax_attr_bool(raw, "AXSelected");
            let focused = ax_attr_bool(raw, "AXFocused").unwrap_or(false);
            let raw_bounds = ax_attr_bounds(raw);
            let rel_bounds = raw_bounds.map(|b| Bounds {
                x: b.x - window.bounds.x,
                y: b.y - window.bounds.y,
                width: b.width,
                height: b.height,
            });
            let offscreen = rel_bounds.is_some_and(|b| {
                b.x + b.width <= 0.0
                    || b.y + b.height <= 0.0
                    || b.x >= window.bounds.width
                    || b.y >= window.bounds.height
            });
            if offscreen && !opts.include_offscreen && frame.depth > 0 {
                continue;
            }
            let native_actions = ax_actions(raw);
            let is_editable = matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox")
                && !is_password
                && enabled
                && !in_web;
            let mut semantic_actions = Vec::new();
            if enabled && !is_password && !in_web {
                if native_actions.iter().any(|a| a == "AXPress") {
                    semantic_actions.push("activate".into());
                }
                if native_actions.iter().any(|a| a == "AXShowMenu") {
                    semantic_actions.push("showMenu".into());
                }
                if is_editable {
                    semantic_actions.push("setValue".into());
                }
            }

            let ref_id = identities.entry(frame.el.clone()).or_insert_with(|| {
                format!("ax-{}", self.next_ref.fetch_add(1, Ordering::Relaxed))
            }).clone();
            let key = (window.pid, window.window_id.clone(), ref_id.clone());
            if live_map.insert(key, frame.el.clone()).is_some() {
                continue;
            }
            let idx = next_index;
            next_index += 1;

            let indent = "  ".repeat(frame.depth.min(16) as usize);
            let mut line = format!("{indent}- [{ref_id}] {role}");
            if let Some(ref l) = label {
                line.push_str(&format!(" {:?}", l));
            }
            if let Some(ref v) = value {
                let preview = &v[..v.floor_char_boundary(200)];
                line.push_str(&format!(" = {:?}", preview));
            }
            lines.push(line);

            elements.push(AxElement {
                ref_id,
                element_index: idx,
                parent_index: frame.parent_index,
                role,
                native_role: subrole,
                depth: frame.depth,
                label,
                value,
                value_description,
                enabled,
                selected,
                focused,
                password: is_password,
                read_only: !is_editable && matches!(ax_attr_string(raw, "AXRole").as_deref(), Some("AXTextField" | "AXTextArea")),
                in_web_content: in_web,
                offscreen,
                input_allowed: is_editable,
                bounds: rel_bounds,
                semantic_actions,
            });

            if frame.depth < opts.max_depth {
                let children = ax_children(raw);
                for child in children.into_iter().rev() {
                    stack.push(Frame {
                        el: child,
                        parent_index: Some(idx),
                        depth: frame.depth + 1,
                        in_web,
                    });
                }
            } else if !ax_children(raw).is_empty() {
                truncated = true;
                truncation_reason.get_or_insert_with(|| "depth_budget".into());
            }
        }

        {
            let mut guard = self.live_elements.lock().unwrap();
            guard.retain(|(p, w, _), _| !(*p == window.pid && *w == window.window_id));
            guard.extend(live_map);
        }

        let elements_complete = !truncated;
        let tree_digest = sha256_hex(serde_json::to_string(&elements).unwrap_or_default().as_bytes());
        Ok(AxSnapshot {
            window: window.clone(),
            elements,
            elements_complete,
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
        let ax_el = {
            let guard = self.live_elements.lock().unwrap();
            guard
                .get(&(window.pid, window.window_id.clone(), binding.ref_id.clone()))
                .cloned()
                .ok_or(DriverError::Coded("COMPUTER_STALE_ELEMENT_REF"))?
        };
        check_active()?;
        match step {
            AxBatchStep::Activate { .. } | AxBatchStep::Toggle { .. } | AxBatchStep::Expand { .. } => {
                let action = CFString::new("AXPress");
                let err = unsafe {
                    AXUIElementPerformAction(ax_el.as_ptr(), action.as_concrete_TypeRef() as *const c_void)
                };
                if err != K_AX_ERROR_SUCCESS {
                    return Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"));
                }
                Ok(())
            }
            AxBatchStep::ShowMenu { .. } => {
                let action = CFString::new("AXShowMenu");
                let err = unsafe {
                    AXUIElementPerformAction(ax_el.as_ptr(), action.as_concrete_TypeRef() as *const c_void)
                };
                if err != K_AX_ERROR_SUCCESS {
                    return Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"));
                }
                Ok(())
            }
            AxBatchStep::SetValue { text, .. } => {
                let attr = CFString::new("AXValue");
                let val = CFString::new(text);
                let err = unsafe {
                    AXUIElementSetAttributeValue(
                        ax_el.as_ptr(),
                        attr.as_concrete_TypeRef() as *const c_void,
                        val.as_CFTypeRef(),
                    )
                };
                if err != K_AX_ERROR_SUCCESS {
                    return Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"));
                }
                Ok(())
            }
            AxBatchStep::Focus { .. } => {
                let attr = CFString::new("AXFocused");
                let val = CFBoolean::true_value();
                let err = unsafe {
                    AXUIElementSetAttributeValue(
                        ax_el.as_ptr(),
                        attr.as_concrete_TypeRef() as *const c_void,
                        val.as_CFTypeRef(),
                    )
                };
                if err != K_AX_ERROR_SUCCESS {
                    return Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"));
                }
                Ok(())
            }
            AxBatchStep::SelectOption { label, .. } => {
                // Press popup to open menu, then locate and press the uniquely labelled AXMenuItem.
                let press = CFString::new("AXPress");
                let err = unsafe {
                    AXUIElementPerformAction(ax_el.as_ptr(), press.as_concrete_TypeRef() as *const c_void)
                };
                if err != K_AX_ERROR_SUCCESS {
                    return Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"));
                }
                thread::sleep(Duration::from_millis(80));
                check_active()?;
                for menu in ax_children(ax_el.as_ptr()) {
                    if ax_attr_string(menu.as_ptr(), "AXRole").as_deref() != Some("AXMenu") {
                        continue;
                    }
                    let items: Vec<OwnedAxRef> = ax_children(menu.as_ptr())
                        .into_iter()
                        .filter(|item| {
                            ax_attr_string(item.as_ptr(), "AXTitle").as_deref() == Some(label.as_str())
                        })
                        .collect();
                    if items.len() == 1 {
                        check_active()?;
                        let e2 = unsafe {
                            AXUIElementPerformAction(
                                items[0].as_ptr(),
                                press.as_concrete_TypeRef() as *const c_void,
                            )
                        };
                        if e2 == K_AX_ERROR_SUCCESS {
                            return Ok(());
                        }
                    }
                }
                Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"))
            }
            AxBatchStep::WaitUntil { .. } => Ok(()),
        }
    }

    fn capture_window(&self, window: &WindowEntry, opts: &CaptureOptions) -> DriverResult<CaptureFrame> {
        let tmp_path = std::env::temp_dir().join(format!(
            "xopc-cap-{}-{}.png",
            std::process::id(),
            now_ms()
        ));
        let status = Command::new("/usr/sbin/screencapture")
            .args([
                "-l",
                &window.window_id,
                "-x",
                "-o",
                "-t",
                "png",
                tmp_path.to_str().unwrap_or("/tmp/xopc-cap.png"),
            ])
            .status()
            .map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        if !status.success() {
            let _ = fs::remove_file(&tmp_path);
            return Err(DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"));
        }
        let raw_png = fs::read(&tmp_path)
            .map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        let _ = fs::remove_file(&tmp_path);

        let img = image::load_from_memory(&raw_png)
            .map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        let (phys_w, phys_h) = img.dimensions();
        if phys_w == 0 || phys_h == 0 {
            return Err(DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"));
        }
        let scale_x = phys_w as f64 / window.bounds.width.max(1.0);
        let scale_y = phys_h as f64 / window.bounds.height.max(1.0);

        let (final_img, affine): (DynamicImage, [f64; 6]) = if let Some(region) = opts.region {
            // True 1:1 physical Retina crop directly from OS window pixels!
            let rx = (region.x * scale_x).round().clamp(0.0, (phys_w - 1) as f64) as u32;
            let ry = (region.y * scale_y).round().clamp(0.0, (phys_h - 1) as f64) as u32;
            let rw = (region.width * scale_x).round().max(1.0).min((phys_w - rx) as f64) as u32;
            let rh = (region.height * scale_y).round().max(1.0).min((phys_h - ry) as f64) as u32;
            let cropped = img.crop_imm(rx, ry, rw, rh);
            (
                cropped,
                [1.0 / scale_x, 0.0, 0.0, 1.0 / scale_y, rx as f64 / scale_x, ry as f64 / scale_y],
            )
        } else if let Some(max_dim) = opts.max_dimension
            && (phys_w > max_dim || phys_h > max_dim)
        {
            let ratio = (max_dim as f64 / phys_w.max(phys_h) as f64).min(1.0);
            let nw = ((phys_w as f64 * ratio).round() as u32).max(1);
            let nh = ((phys_h as f64 * ratio).round() as u32).max(1);
            let resized = img.resize_exact(nw, nh, image::imageops::FilterType::Triangle);
            (
                resized,
                [window.bounds.width / nw as f64, 0.0, 0.0, window.bounds.height / nh as f64, 0.0, 0.0],
            )
        } else {
            (
                img,
                [window.bounds.width / phys_w as f64, 0.0, 0.0, window.bounds.height / phys_h as f64, 0.0, 0.0],
            )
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
            scale_factor: scale_x,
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
        let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
            .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_CLICK_REFUSED"))?;

        match action {
            GuiAction::Click {
                point,
                button,
                count,
                modifiers,
                require_focused_window,
            } => {
                let pt = CGPoint::new(window.bounds.x + point.x, window.bounds.y + point.y);
                let (down_ty, up_ty, btn) = match button {
                    MouseButton::Left => (CGEventType::LeftMouseDown, CGEventType::LeftMouseUp, CGMouseButton::Left),
                    MouseButton::Right => (CGEventType::RightMouseDown, CGEventType::RightMouseUp, CGMouseButton::Right),
                    MouseButton::Middle => (CGEventType::OtherMouseDown, CGEventType::OtherMouseUp, CGMouseButton::Center),
                };
                let flags = flags_from_modifiers(modifiers);
                for click_idx in 1..=(*count as i64) {
                    if *require_focused_window {
                        require_keyboard_window(window, DeliveryMode::ManagedForeground).map_err(|err| {
                            if click_idx == 1 {
                                DriverError::NotDispatched(err.code())
                            } else {
                                err
                            }
                        })?;
                    }
                    require_mouse_window(window, pt, delivery_mode)?;
                    check_active()?;
                    let down = CGEvent::new_mouse_event(source.clone(), down_ty, pt, btn)
                        .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_CLICK_REFUSED"))?;
                    down.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, click_idx);
                    if !modifiers.is_empty() {
                        down.set_flags(flags);
                    }
                    post_event(&down, window.pid, delivery_mode);

                    let up = CGEvent::new_mouse_event(source.clone(), up_ty, pt, btn)
                        .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_CLICK_REFUSED"))?;
                    up.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, click_idx);
                    if !modifiers.is_empty() {
                        up.set_flags(flags);
                    }
                    post_event(&up, window.pid, delivery_mode);
                    thread::sleep(Duration::from_millis(25));
                }
                Ok(())
            }
            GuiAction::Hover { point } => {
                let pt = CGPoint::new(window.bounds.x + point.x, window.bounds.y + point.y);
                require_mouse_window(window, pt, delivery_mode)?;
                check_active()?;
                let ev = CGEvent::new_mouse_event(
                    source,
                    CGEventType::MouseMoved,
                    pt,
                    CGMouseButton::Left,
                )
                .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_CLICK_REFUSED"))?;
                post_event(&ev, window.pid, delivery_mode);
                Ok(())
            }
            GuiAction::Drag { from, to, duration_ms } => {
                let start = CGPoint::new(window.bounds.x + from.x, window.bounds.y + from.y);
                let end = CGPoint::new(window.bounds.x + to.x, window.bounds.y + to.y);
                require_mouse_window(window, start, delivery_mode)?;
                require_mouse_window(window, end, delivery_mode)?;
                check_active()?;
                let down = CGEvent::new_mouse_event(source.clone(), CGEventType::LeftMouseDown, start, CGMouseButton::Left)
                    .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_CLICK_REFUSED"))?;
                post_event(&down, window.pid, delivery_mode);
                let steps = 16usize;
                let step_delay = Duration::from_millis((*duration_ms / steps as u64).max(8));
                let mut last = start;
                let moved = (|| -> DriverResult<()> {
                    for i in 1..=steps {
                        let t = i as f64 / steps as f64;
                        let cur = CGPoint::new(start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t);
                        require_mouse_window(window, cur, delivery_mode)?;
                        check_active()?;
                        let drag = CGEvent::new_mouse_event(source.clone(), CGEventType::LeftMouseDragged, cur, CGMouseButton::Left)
                            .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_CLICK_REFUSED"))?;
                        post_event(&drag, window.pid, delivery_mode);
                        last = cur;
                        thread::sleep(step_delay);
                    }
                    Ok(())
                })();
                let up = CGEvent::new_mouse_event(source, CGEventType::LeftMouseUp, last, CGMouseButton::Left)
                    .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_CLICK_REFUSED"))?;
                post_event(&up, window.pid, delivery_mode);
                moved
            }
            GuiAction::Scroll { point, delta_x, delta_y } => {
                let pt = CGPoint::new(window.bounds.x + point.x, window.bounds.y + point.y);
                require_mouse_window(window, pt, delivery_mode)?;
                check_active()?;
                let move_ev = CGEvent::new_mouse_event(source.clone(), CGEventType::MouseMoved, pt, CGMouseButton::Left)
                    .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_SCROLL_REFUSED"))?;
                post_event(&move_ev, window.pid, delivery_mode);
                let lines_y = if *delta_y == 0 { 0 } else { (-*delta_y / 40).clamp(-10, 10) };
                let lines_x = if *delta_x == 0 { 0 } else { (-*delta_x / 40).clamp(-10, 10) };
                unsafe {
                    // kCGScrollEventUnitLine = 1, kCGEventSourceUserData = 42, kCGHIDEventTap = 0.
                    let ev = CGEventCreateScrollWheelEvent2(ptr::null(), 1, 2, lines_y, lines_x, 0);
                    if ev.is_null() {
                        return Err(DriverError::Coded("COMPUTER_DRIVER_SCROLL_REFUSED"));
                    }
                    CGEventSetLocation(ev, pt);
                    CGEventSetIntegerValueField(ev, 42, XOPC_SYNTHETIC_EVENT_TAG);
                    match delivery_mode {
                        DeliveryMode::Background => CGEventPostToPid(window.pid as i32, ev),
                        DeliveryMode::ManagedForeground => CGEventPost(0, ev),
                    }
                    CFRelease(ev as CFTypeRef);
                }
                Ok(())
            }
            GuiAction::PressKeys { keys, .. } => {
                require_keyboard_window(window, delivery_mode)
                    .map_err(|_| DriverError::NotDispatched("COMPUTER_WINDOW_NOT_FOCUSED"))?;
                check_active()?;
                let main = keys.last().ok_or(DriverError::Coded("COMPUTER_KEY_NOT_SUPPORTED"))?;
                let code = macos_keycode(main).ok_or(DriverError::Coded("COMPUTER_KEY_NOT_SUPPORTED"))?;
                let flags = flags_from_modifiers(&keys[..keys.len() - 1]);
                let down = CGEvent::new_keyboard_event(source.clone(), code, true)
                    .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_KEY_REFUSED"))?;
                down.set_flags(flags);
                post_event(&down, window.pid, delivery_mode);
                let up = CGEvent::new_keyboard_event(source, code, false)
                    .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_KEY_REFUSED"))?;
                up.set_flags(flags);
                post_event(&up, window.pid, delivery_mode);
                Ok(())
            }
            GuiAction::TypeText { text, point, .. } => {
                if let Some(pt) = point {
                    self.perform_gui(
                        window,
                        &GuiAction::Click {
                            point: *pt,
                            button: MouseButton::Left,
                            count: 1,
                            modifiers: vec![],
                            require_focused_window: false,
                        },
                        delivery_mode,
                        check_active,
                    )?;
                    thread::sleep(Duration::from_millis(30));
                }
                let utf16: Vec<u16> = text.encode_utf16().collect();
                for (index, chunk) in utf16.chunks(20).enumerate() {
                    require_keyboard_window(window, delivery_mode).map_err(|err| {
                        // A click or an earlier text chunk may already have reached the window.
                        if index == 0 && point.is_none() {
                            DriverError::NotDispatched("COMPUTER_WINDOW_NOT_FOCUSED")
                        } else {
                            err
                        }
                    })?;
                    check_active()?;
                    let down = CGEvent::new_keyboard_event(source.clone(), 0, true)
                        .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_KEY_REFUSED"))?;
                    unsafe {
                        CGEventKeyboardSetUnicodeString(down.as_ptr() as *mut c_void, chunk.len(), chunk.as_ptr());
                    }
                    post_event(&down, window.pid, delivery_mode);
                    let up = CGEvent::new_keyboard_event(source.clone(), 0, false)
                        .map_err(|_| DriverError::Coded("COMPUTER_DRIVER_KEY_REFUSED"))?;
                    post_event(&up, window.pid, delivery_mode);
                }
                Ok(())
            }
            GuiAction::Wait { .. } => Ok(()),
        }
    }

    fn ocr_window(&self, window: &WindowEntry, region: Option<Bounds>) -> DriverResult<Vec<OcrBlock>> {
        // Capture the window/region and run macOS native Vision OCR via swift in-process script.
        let frame = self.capture_window(
            window,
            &CaptureOptions {
                max_dimension: None,
                region,
                native_scale: true,
            },
        )?;
        let bytes = BASE64
            .decode(&frame.image_base64)
            .map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        let tmp_path = std::env::temp_dir().join(format!(
            "xopc-ocr-{}-{}.png",
            std::process::id(),
            now_ms()
        ));
        fs::write(&tmp_path, &bytes).map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        let swift_src = r#"
import Foundation
import Vision
import AppKit
let path = CommandLine.arguments[1]
guard let img = NSImage(contentsOfFile: path),
      let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(1) }
let req = VNRecognizeTextRequest()
req.recognitionLevel = .fast
req.usesLanguageCorrection = false
let handler = VNImageRequestHandler(cgImage: cg, options: [:])
try handler.perform([req])
var results: [[String: Any]] = []
for obs in req.results ?? [] {
    guard let top = obs.topCandidates(1).first else { continue }
    let box = obs.boundingBox
    results.append([
        "text": top.string,
        "confidence": top.confidence,
        "x": box.origin.x,
        "y": 1.0 - box.origin.y - box.size.height,
        "w": box.size.width,
        "h": box.size.height
    ])
}
let data = try JSONSerialization.data(withJSONObject: results)
print(String(data: data, encoding: .utf8)!)
"#;
        let out = Command::new("/usr/bin/swift")
            .args(["-e", swift_src, tmp_path.to_str().unwrap_or("")])
            .output();
        let _ = fs::remove_file(&tmp_path);
        let Ok(out) = out else {
            return Ok(Vec::new());
        };
        if !out.status.success() {
            return Ok(Vec::new());
        }
        #[derive(serde::Deserialize)]
        struct RawOcr {
            text: String,
            confidence: f32,
            x: f64,
            y: f64,
            w: f64,
            h: f64,
        }
        let parsed: Vec<RawOcr> = serde_json::from_slice(&out.stdout).unwrap_or_default();
        let offset_x = region.map(|r| r.x).unwrap_or(0.0);
        let offset_y = region.map(|r| r.y).unwrap_or(0.0);
        let span_w = region.map(|r| r.width).unwrap_or(window.bounds.width);
        let span_h = region.map(|r| r.height).unwrap_or(window.bounds.height);
        Ok(parsed
            .into_iter()
            .map(|r| OcrBlock {
                text: r.text,
                confidence: r.confidence,
                bounds: Bounds {
                    x: offset_x + r.x * span_w,
                    y: offset_y + r.y * span_h,
                    width: r.w * span_w,
                    height: r.h * span_h,
                },
            })
            .collect())
    }

    fn arm_input_arbiter(&self, stop_flag: Arc<AtomicBool>, human_flag: Arc<AtomicBool>) -> DriverResult<()> {
        let mut arbiter = self.arbiter_active.lock().unwrap();
        if arbiter.is_some() {
            return Ok(());
        }
        let active = Arc::new(AtomicBool::new(true));
        let running = Arc::clone(&active);
        let (ready, started) = mpsc::sync_channel(1);
        // Monitor real physical mouse/keyboard events via CGEventTap on a dedicated runloop thread.
        // Any non-XOPC physical event immediately triggers human_flag. Match the Electron Control+Opt+Esc binding for stop_flag.
        thread::spawn(move || {
            use core_graphics::event::{
                CGEventTap, CGEventTapOptions, CGEventTapPlacement,
            };
            use core_foundation::runloop::{CFRunLoop, kCFRunLoopDefaultMode};
            let monitor = Arc::clone(&running);
            let failed = Arc::clone(&human_flag);
            let tap = CGEventTap::new(
                CGEventTapLocation::HID,
                CGEventTapPlacement::HeadInsertEventTap,
                CGEventTapOptions::ListenOnly,
                vec![
                    CGEventType::KeyDown,
                    CGEventType::LeftMouseDown,
                    CGEventType::RightMouseDown,
                    CGEventType::OtherMouseDown,
                    CGEventType::MouseMoved,
                    CGEventType::LeftMouseDragged,
                    CGEventType::RightMouseDragged,
                    CGEventType::OtherMouseDragged,
                    CGEventType::ScrollWheel,
                ],
                move |_proxy, ty, event| {
                    if !monitor.load(Ordering::SeqCst) {
                        return None;
                    }
                    if matches!(ty, CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput) {
                        human_flag.store(true, Ordering::SeqCst);
                        return None;
                    }
                    let tag = event.get_integer_value_field(EventField::EVENT_SOURCE_USER_DATA);
                    if tag == XOPC_SYNTHETIC_EVENT_TAG {
                        return None;
                    }
                    if matches!(ty, CGEventType::KeyDown) {
                        let keycode = event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE);
                        let flags = event.get_flags();
                        if is_emergency_stop_key(keycode, flags) {
                            stop_flag.store(true, Ordering::SeqCst);
                            return None;
                        }
                    }
                    human_flag.store(true, Ordering::SeqCst);
                    None
                },
            );
            if let Ok(tap) = tap
                && let Ok(source) = tap.mach_port.create_runloop_source(0)
            {
                let rl = CFRunLoop::get_current();
                unsafe { rl.add_source(&source, kCFRunLoopDefaultMode) };
                tap.enable();
                if ready.send(()).is_ok() {
                    while running.load(Ordering::SeqCst) {
                        if CFRunLoop::run_in_mode(
                            unsafe { kCFRunLoopDefaultMode }, Duration::from_millis(50), false,
                        ) == core_foundation::runloop::CFRunLoopRunResult::Finished {
                            failed.store(true, Ordering::SeqCst);
                            break;
                        }
                    }
                }
            }
        });
        if started.recv_timeout(Duration::from_millis(500)).is_err() {
            active.store(false, Ordering::SeqCst);
            return Err(DriverError::Coded("COMPUTER_INPUT_ARBITER_UNAVAILABLE"));
        }
        *arbiter = Some(active);
        Ok(())
    }

    fn disarm_input_arbiter(&self) {
        if let Some(active) = self.arbiter_active.lock().unwrap().take() {
            active.store(false, Ordering::SeqCst);
        }
    }

    fn emergency_release_inputs(&self) {
        if let Ok(source) = CGEventSource::new(CGEventSourceStateID::HIDSystemState) {
            for code in [0x37u16, 0x38, 0x3A, 0x3B] {
                if let Ok(up) = CGEvent::new_keyboard_event(source.clone(), code, false) {
                    up.set_integer_value_field(EventField::EVENT_SOURCE_USER_DATA, XOPC_SYNTHETIC_EVENT_TAG);
                    up.post(CGEventTapLocation::HID);
                }
            }
        }
    }
}
