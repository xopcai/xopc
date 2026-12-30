use std::{
    collections::HashMap,
    ffi::CString,
    os::raw::c_char,
    panic::{AssertUnwindSafe, catch_unwind},
    ptr,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

use xopc_net_core::{NetCommand, XopcNetRuntime, system_now_ms};

use super::{json_err, read_c_str, to_c_string};

/// Opaque handle for a shared `XopcNetRuntime` instance.
pub struct XopcNetHandle {
    _private: [u8; 0],
}

static NEXT_NET_HANDLE_ID: AtomicUsize = AtomicUsize::new(1);
static NET_HANDLES: LazyLock<Mutex<HashMap<usize, Arc<Mutex<XopcNetRuntime>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn insert_net_handle(runtime: XopcNetRuntime) -> *mut XopcNetHandle {
    let entry = Arc::new(Mutex::new(runtime));
    let mut table = NET_HANDLES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    loop {
        let id = NEXT_NET_HANDLE_ID.fetch_add(1, Ordering::Relaxed);
        if id == 0 || table.contains_key(&id) {
            continue;
        }
        table.insert(id, entry);
        return ptr::without_provenance_mut(id);
    }
}

fn lookup_net_handle(handle: *mut XopcNetHandle) -> Option<Arc<Mutex<XopcNetRuntime>>> {
    if handle.is_null() {
        return None;
    }
    let id = handle.addr();
    let table = NET_HANDLES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    table.get(&id).cloned()
}

fn remove_net_handle(handle: *mut XopcNetHandle) {
    if handle.is_null() {
        return;
    }
    let id = handle.addr();
    let mut table = NET_HANDLES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    table.remove(&id);
}

#[unsafe(no_mangle)]
pub extern "C" fn xopc_net_runtime_create() -> *mut XopcNetHandle {
    match catch_unwind(AssertUnwindSafe(|| insert_net_handle(XopcNetRuntime::new()))) {
        Ok(ptr) => ptr,
        Err(_) => ptr::null_mut(),
    }
}

/// Executes a JSON `NetCommand` against `handle` and returns a JSON response string
/// that must be freed with `xopc_link_string_free`.
///
/// # Safety
/// `command_json` must be a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_net_runtime_command(
    handle: *mut XopcNetHandle,
    command_json: *const c_char,
) -> *mut c_char {
    match catch_unwind(AssertUnwindSafe(|| {
        let Some(entry) = lookup_net_handle(handle) else {
            return json_err("invalid or closed XopcNetHandle");
        };
        let raw = match unsafe { read_c_str(command_json) } {
            Ok(text) => text,
            Err(err) => return json_err(err),
        };
        let cmd: NetCommand = match serde_json::from_str(&raw) {
            Ok(parsed) => parsed,
            Err(err) => return json_err(format!("invalid NetCommand JSON: {err}")),
        };
        let mut guard = entry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let response = guard.execute(cmd, system_now_ms());
        to_c_string(response.to_string())
    })) {
        Ok(ptr) => ptr,
        Err(_) => CString::new(r#"{"ok":false,"error":"panic in xopc_net_runtime_command"}"#)
            .unwrap()
            .into_raw(),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn xopc_net_runtime_destroy(handle: *mut XopcNetHandle) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        remove_net_handle(handle);
    }));
}

#[cfg(test)]
mod tests {
    use std::ffi::CStr;

    use super::*;
    use crate::xopc_link_string_free;

    #[test]
    fn c_ffi_net_runtime_round_trips_commands_and_destroys_cleanly() {
        let handle = xopc_net_runtime_create();
        assert!(!handle.is_null());

        let cmd = CString::new(r#"{"cmd":"record_sample","rttMs":1200,"failed":false}"#).unwrap();
        let out_ptr = unsafe { xopc_net_runtime_command(handle, cmd.as_ptr()) };
        assert!(!out_ptr.is_null());
        let text = unsafe { CStr::from_ptr(out_ptr) }.to_str().unwrap().to_string();
        unsafe { xopc_link_string_free(out_ptr) };

        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["quality"], "poor");
        assert_eq!(parsed["policy"]["pauseP2Background"], true);

        xopc_net_runtime_destroy(handle);

        // Post-destroy command fails safely without crashing
        let err_ptr = unsafe { xopc_net_runtime_command(handle, cmd.as_ptr()) };
        let err_text = unsafe { CStr::from_ptr(err_ptr) }.to_str().unwrap().to_string();
        unsafe { xopc_link_string_free(err_ptr) };
        let err_json: serde_json::Value = serde_json::from_str(&err_text).unwrap();
        assert_eq!(err_json["ok"], false);
    }
}
