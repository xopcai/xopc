use std::{
    collections::{HashMap, HashSet},
    ffi::{CStr, CString},
    net::SocketAddr,
    os::raw::c_char,
    panic::{AssertUnwindSafe, catch_unwind},
    ptr,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, Result};
use iroh::{EndpointAddr, EndpointId, RelayUrl, SecretKey, TransportAddr};
use serde::{Deserialize, Serialize};
use tokio::runtime::Runtime;
use url::Url;
use xopc_link_core::{LinkEndpointConfig, XopcLinkClient, generate_secret_key};

#[cfg(target_os = "android")]
mod android;
pub mod net;
pub mod voice;

const START_TIMEOUT: Duration = Duration::from_secs(15);
const ENSURE_PEER_PROXY_TIMEOUT: Duration = Duration::from_secs(10);
const NETWORK_CHANGED_TIMEOUT: Duration = Duration::from_secs(8);
const PEER_PATH_TIMEOUT: Duration = Duration::from_secs(5);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
const RUNTIME_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);

/// Opaque FFI handle marker. Never dereferenced directly; stores a non-zero ID into `HANDLES`.
pub struct XopcLinkHandle {
    _private: [u8; 0],
}

#[derive(Default)]
struct ChildVoiceHandles {
    closed: bool,
    ids: HashSet<usize>,
}

pub(crate) struct ClientRuntime {
    rt: Option<Runtime>,
    pub(crate) client: XopcLinkClient,
    child_voice_handles: Mutex<ChildVoiceHandles>,
}

impl ClientRuntime {
    pub(crate) fn rt(&self) -> &Runtime {
        self.rt.as_ref().expect("Tokio runtime alive until Drop")
    }

    pub(crate) fn register_voice_handle(&self, voice_id: usize) -> bool {
        let mut guard = self
            .child_voice_handles
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.closed {
            return false;
        }
        guard.ids.insert(voice_id);
        true
    }

    pub(crate) fn unregister_voice_handle(&self, voice_id: usize) {
        let mut guard = self
            .child_voice_handles
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.ids.remove(&voice_id);
    }

    pub(crate) fn take_voice_handles_and_mark_closed(&self) -> Vec<usize> {
        let mut guard = self
            .child_voice_handles
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.closed = true;
        guard.ids.drain().collect()
    }
}

impl Drop for ClientRuntime {
    fn drop(&mut self) {
        if let Some(rt) = self.rt.take() {
            rt.shutdown_timeout(RUNTIME_SHUTDOWN_TIMEOUT);
        }
    }
}

static NEXT_HANDLE_ID: AtomicUsize = AtomicUsize::new(1);
static HANDLES: LazyLock<Mutex<HashMap<usize, Arc<ClientRuntime>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn insert_handle(runtime: ClientRuntime) -> *mut XopcLinkHandle {
    let entry = Arc::new(runtime);
    let mut table = HANDLES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    loop {
        let id = NEXT_HANDLE_ID.fetch_add(1, Ordering::Relaxed);
        if id == 0 || table.contains_key(&id) {
            continue;
        }
        table.insert(id, entry);
        return ptr::without_provenance_mut(id);
    }
}

pub(crate) fn lookup_handle(handle: *mut XopcLinkHandle) -> Result<Arc<ClientRuntime>> {
    if handle.is_null() {
        anyhow::bail!("null XopcLinkHandle");
    }
    let id = handle.addr();
    let table = HANDLES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    table
        .get(&id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("invalid or closed XopcLinkHandle"))
}

fn remove_handle(handle: *mut XopcLinkHandle) -> Option<Arc<ClientRuntime>> {
    if handle.is_null() {
        return None;
    }
    let id = handle.addr();
    let mut table = HANDLES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    table.remove(&id)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartConfig {
    secret_key_hex: Option<String>,
    #[serde(default)]
    relay_urls: Vec<String>,
    discovery_url: Option<String>,
    #[serde(default)]
    discovery_urls: Vec<String>,
    #[serde(default)]
    disable_relays: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PeerConnectRequest {
    endpoint_id: String,
    relay_url: Option<String>,
    #[serde(default)]
    direct_addrs: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StartResponse {
    ok: bool,
    client_endpoint_id: String,
    local_guard_token: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxyResponse {
    ok: bool,
    local_base_url: String,
    local_ws_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorResponse {
    ok: bool,
    error: String,
}

fn to_c_string(s: String) -> *mut c_char {
    CString::new(s)
        .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"interior nul byte"}"#).unwrap())
        .into_raw()
}

pub(crate) fn json_err_string(err: impl ToString) -> String {
    let payload = ErrorResponse {
        ok: false,
        error: err.to_string(),
    };
    serde_json::to_string(&payload).unwrap_or_else(|_| r#"{"ok":false}"#.into())
}

fn json_err(err: impl ToString) -> *mut c_char {
    to_c_string(json_err_string(err))
}

unsafe fn read_c_str(ptr: *const c_char) -> Result<String> {
    if ptr.is_null() {
        anyhow::bail!("null pointer argument");
    }
    let cstr = unsafe { CStr::from_ptr(ptr) };
    Ok(cstr.to_str().context("invalid UTF-8 string")?.to_string())
}

fn parse_secret_key(hex_opt: Option<&str>) -> Result<SecretKey> {
    match hex_opt.map(str::trim).filter(|s| !s.is_empty()) {
        Some(hex_str) => {
            let decoded = hex::decode(hex_str).context("invalid secretKeyHex")?;
            let bytes: [u8; 32] = decoded
                .try_into()
                .map_err(|_| anyhow::anyhow!("secretKeyHex must decode to 32 bytes"))?;
            Ok(SecretKey::from_bytes(&bytes))
        }
        None => Ok(generate_secret_key()),
    }
}

fn build_peer_addr(req: &PeerConnectRequest) -> Result<EndpointAddr> {
    let peer_id: EndpointId = req
        .endpoint_id
        .trim()
        .parse()
        .context("invalid peer endpointId")?;
    let mut addr = EndpointAddr::new(peer_id);
    if let Some(relay_str) = req
        .relay_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let relay: RelayUrl = relay_str.parse().context("invalid peer relayUrl")?;
        addr = addr.with_relay_url(relay);
    }
    for raw_sock in &req.direct_addrs {
        if let Ok(sock) = raw_sock.trim().parse::<SocketAddr>() {
            addr = addr.with_addrs([TransportAddr::Ip(sock)]);
        }
    }
    Ok(addr)
}

#[unsafe(no_mangle)]
pub extern "C" fn xopc_link_generate_secret_key_hex() -> *mut c_char {
    match catch_unwind(AssertUnwindSafe(|| {
        let key = generate_secret_key();
        to_c_string(hex::encode(key.to_bytes()))
    })) {
        Ok(ptr) => ptr,
        Err(_) => ptr::null_mut(),
    }
}

/// Starts an xopc-link client runtime and returns an opaque handle.
///
/// # Safety
/// `config_json` must be a valid NUL-terminated UTF-8 C string. If `out_json` is non-null,
/// it must point to writable memory that can receive an owned C string pointer (freed via
/// `xopc_link_string_free`).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_start(
    config_json: *const c_char,
    out_json: *mut *mut c_char,
) -> *mut XopcLinkHandle {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let result: Result<(ClientRuntime, StartResponse)> = (|| {
            let raw = unsafe { read_c_str(config_json)? };
            let parsed: StartConfig =
                serde_json::from_str(&raw).context("failed to parse StartConfig JSON")?;
            let secret_key = parse_secret_key(parsed.secret_key_hex.as_deref())?;
            let relay_urls: Vec<RelayUrl> = if parsed.disable_relays {
                Vec::new()
            } else {
                parsed
                    .relay_urls
                    .iter()
                    .map(|s| {
                        s.parse::<RelayUrl>()
                            .with_context(|| format!("invalid relay URL: {s}"))
                    })
                    .collect::<Result<Vec<_>>>()?
            };
            let pkarr_relay_url = if parsed.disable_relays {
                None
            } else {
                match parsed.discovery_url.as_deref().map(str::trim) {
                    Some(s) if !s.is_empty() => {
                        Some(Url::parse(s).with_context(|| format!("invalid discovery URL: {s}"))?)
                    }
                    _ => None,
                }
            };
            let pkarr_relay_urls: Vec<Url> = if parsed.disable_relays {
                Vec::new()
            } else {
                parsed
                    .discovery_urls
                    .iter()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| Url::parse(s).with_context(|| format!("invalid discovery URL: {s}")))
                    .collect::<Result<Vec<_>>>()?
            };

            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .context("failed to build Tokio runtime")?;

            let cfg = LinkEndpointConfig {
                secret_key,
                relay_urls,
                pkarr_relay_url,
                pkarr_relay_urls,
                disable_relays: parsed.disable_relays,
                alpns: Vec::new(),
            };

            let client = match rt
                .block_on(async { tokio::time::timeout(START_TIMEOUT, XopcLinkClient::start(cfg)).await })
            {
                Ok(Ok(client)) => client,
                Ok(Err(err)) => {
                    rt.shutdown_timeout(RUNTIME_SHUTDOWN_TIMEOUT);
                    return Err(err);
                }
                Err(_) => {
                    rt.shutdown_timeout(RUNTIME_SHUTDOWN_TIMEOUT);
                    anyhow::bail!("client start timed out");
                }
            };

            let resp = StartResponse {
                ok: true,
                client_endpoint_id: client.endpoint_id().to_string(),
                local_guard_token: client.local_guard_token().to_string(),
            };
            Ok((
                ClientRuntime {
                    rt: Some(rt),
                    client,
                    child_voice_handles: Mutex::new(ChildVoiceHandles::default()),
                },
                resp,
            ))
        })();

        match result {
            Ok((runtime, resp)) => {
                if !out_json.is_null() {
                    let serialized =
                        serde_json::to_string(&resp).unwrap_or_else(json_err_string);
                    unsafe {
                        *out_json = to_c_string(serialized);
                    }
                }
                insert_handle(runtime)
            }
            Err(err) => {
                if !out_json.is_null() {
                    unsafe {
                        *out_json = json_err(err);
                    }
                }
                ptr::null_mut()
            }
        }
    }));

    match outcome {
        Ok(handle) => handle,
        Err(_) => {
            if !out_json.is_null() {
                unsafe {
                    *out_json = json_err("internal panic in xopc_link_client_start");
                }
            }
            ptr::null_mut()
        }
    }
}

/// Starts the local loopback proxy and warms the peer connection asynchronously.
/// The caller still needs to verify the Gateway over the returned origin.
///
/// # Safety
/// `peer_json` must be a valid NUL-terminated UTF-8 C string. `handle` must be null or an
/// opaque handle returned by `xopc_link_client_start`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_ensure_peer_proxy(
    handle: *mut XopcLinkHandle,
    peer_json: *const c_char,
) -> *mut c_char {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let result: Result<ProxyResponse> = (|| {
            let entry = lookup_handle(handle)?;
            let raw = unsafe { read_c_str(peer_json)? };
            let req: PeerConnectRequest =
                serde_json::from_str(&raw).context("failed to parse PeerConnectRequest JSON")?;
            let peer_addr = build_peer_addr(&req)?;
            let local_addr = entry.rt().block_on(async {
                tokio::time::timeout(
                    ENSURE_PEER_PROXY_TIMEOUT,
                    entry.client.prepare_peer_proxy(peer_addr),
                )
                .await
                .context("loopback proxy setup timed out")?
            })?;
            Ok(ProxyResponse {
                ok: true,
                local_base_url: format!("http://{local_addr}"),
                local_ws_url: format!("ws://{local_addr}"),
            })
        })();

        match result {
            Ok(resp) => to_c_string(serde_json::to_string(&resp).unwrap_or_else(json_err_string)),
            Err(err) => json_err(err),
        }
    }));

    outcome.unwrap_or_else(|_| json_err("internal panic in xopc_link_client_ensure_peer_proxy"))
}

/// Notifies Iroh of an OS network change and schedules recovery for existing proxies.
///
/// # Safety
/// `handle` must be null or an opaque handle returned by `xopc_link_client_start`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_network_changed(
    handle: *mut XopcLinkHandle,
) -> *mut c_char {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let result: Result<()> = (|| {
            let entry = lookup_handle(handle)?;
            entry.rt().block_on(async {
                tokio::time::timeout(NETWORK_CHANGED_TIMEOUT, entry.client.network_change())
                    .await
                    .context("network_changed timed out")
            })?;
            Ok(())
        })();

        match result {
            Ok(()) => to_c_string(r#"{"ok":true}"#.to_string()),
            Err(err) => json_err(err),
        }
    }));

    outcome.unwrap_or_else(|_| json_err("internal panic in xopc_link_client_network_changed"))
}

/// Queries the live path snapshot for `peer_endpoint_id_hex`.
///
/// # Safety
/// `peer_endpoint_id_hex` must be a valid NUL-terminated UTF-8 C string. `handle` must be null
/// or an opaque handle returned by `xopc_link_client_start`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_peer_path(
    handle: *mut XopcLinkHandle,
    peer_endpoint_id_hex: *const c_char,
) -> *mut c_char {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let result: Result<String> = (|| {
            let entry = lookup_handle(handle)?;
            let raw_id = unsafe { read_c_str(peer_endpoint_id_hex)? };
            let peer_id: EndpointId = raw_id.trim().parse().context("invalid peer EndpointId")?;
            let snap = entry.rt().block_on(async {
                tokio::time::timeout(PEER_PATH_TIMEOUT, entry.client.peer_path_snapshot(&peer_id))
                    .await
                    .context("peer_path timed out")
            })?;
            Ok(serde_json::to_string(&serde_json::json!({
                "ok": true,
                "path": snap,
            }))?)
        })();

        match result {
            Ok(json) => to_c_string(json),
            Err(err) => json_err(err),
        }
    }));

    outcome.unwrap_or_else(|_| json_err("internal panic in xopc_link_client_peer_path"))
}

/// Closes and removes an opaque handle from the runtime table. Safe on null or repeated calls.
///
/// # Safety
/// `handle` must be null or an opaque handle returned by `xopc_link_client_start`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_close(handle: *mut XopcLinkHandle) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let Some(entry) = remove_handle(handle) else {
            return;
        };
        // Close all child voice handles first so their background QUIC tasks terminate
        // immediately rather than stalling runtime shutdown or leaking VOICE_HANDLES entries.
        let child_voice_ids = entry.take_voice_handles_and_mark_closed();
        voice::close_voice_handles_by_id(&child_voice_ids);
        entry.rt().block_on(async {
            let _ = tokio::time::timeout(CLOSE_TIMEOUT, entry.client.shutdown()).await;
        });
        // Dropping the last `Arc<ClientRuntime>` invokes `Runtime::shutdown_timeout(2s)`.
        drop(entry);
    }));
}

/// Frees a C string previously returned by an `xopc_link_*` FFI function.
///
/// # Safety
/// `ptr` must be null or a pointer previously returned by this library and not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_string_free(ptr: *mut c_char) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !ptr.is_null() {
            unsafe {
                let _ = CString::from_raw(ptr);
            }
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn take_c_string(ptr: *mut c_char) -> String {
        assert!(!ptr.is_null());
        let text = unsafe { CStr::from_ptr(ptr).to_str().unwrap().to_string() };
        unsafe { xopc_link_string_free(ptr) };
        text
    }

    #[test]
    fn ffi_lifecycle_start_network_change_and_close() {
        let key_hex = take_c_string(xopc_link_generate_secret_key_hex());
        assert_eq!(key_hex.len(), 64);

        let cfg = CString::new(
            serde_json::json!({
                "secretKeyHex": key_hex,
                "disableRelays": true
            })
            .to_string(),
        )
        .unwrap();

        let mut out_ptr: *mut c_char = ptr::null_mut();
        let handle = unsafe { xopc_link_client_start(cfg.as_ptr(), &mut out_ptr) };
        assert!(!handle.is_null());
        let out_str = take_c_string(out_ptr);
        let parsed: serde_json::Value = serde_json::from_str(&out_str).unwrap();
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["clientEndpointId"].as_str().unwrap().len(), 64);
        assert_eq!(parsed["localGuardToken"].as_str().unwrap().len(), 64);

        let net_str = take_c_string(unsafe { xopc_link_client_network_changed(handle) });
        assert_eq!(net_str, r#"{"ok":true}"#);

        unsafe { xopc_link_client_close(handle) };
    }

    #[test]
    fn ffi_keeps_the_same_proxy_origin_before_the_remote_peer_is_reachable() {
        let cfg = CString::new(r#"{"disableRelays":true}"#).unwrap();
        let mut out = ptr::null_mut();
        let handle = unsafe { xopc_link_client_start(cfg.as_ptr(), &mut out) };
        assert!(!handle.is_null());
        let _ = take_c_string(out);
        let peer = CString::new(
            serde_json::json!({"endpointId": generate_secret_key().public().to_string()})
                .to_string(),
        )
        .unwrap();
        let ensure =
            || take_c_string(unsafe { xopc_link_client_ensure_peer_proxy(handle, peer.as_ptr()) });
        let first = ensure();
        let result: serde_json::Value = serde_json::from_str(&first).unwrap();
        assert_eq!(result["ok"], true);
        let origin = Url::parse(result["localBaseUrl"].as_str().unwrap()).unwrap();
        std::net::TcpStream::connect(("127.0.0.1", origin.port().unwrap())).unwrap();
        assert_eq!(
            take_c_string(unsafe { xopc_link_client_network_changed(handle) }),
            r#"{"ok":true}"#
        );
        assert_eq!(ensure(), first);
        unsafe { xopc_link_client_close(handle) };
    }

    #[test]
    fn ffi_double_close_and_use_after_close_are_safe() {
        let cfg = CString::new(r#"{"disableRelays":true}"#).unwrap();
        let mut out_ptr: *mut c_char = ptr::null_mut();
        let handle = unsafe { xopc_link_client_start(cfg.as_ptr(), &mut out_ptr) };
        assert!(!handle.is_null());
        let _ = take_c_string(out_ptr);

        // Close twice: second close must be a safe no-op.
        unsafe { xopc_link_client_close(handle) };
        unsafe { xopc_link_client_close(handle) };

        // Using a closed handle must return a JSON error rather than UAF.
        let after_net = take_c_string(unsafe { xopc_link_client_network_changed(handle) });
        let parsed: serde_json::Value = serde_json::from_str(&after_net).unwrap();
        assert_eq!(parsed["ok"], false);

        let fake_peer = CString::new("00".repeat(32)).unwrap();
        let after_path =
            take_c_string(unsafe { xopc_link_client_peer_path(handle, fake_peer.as_ptr()) });
        let parsed_path: serde_json::Value = serde_json::from_str(&after_path).unwrap();
        assert_eq!(parsed_path["ok"], false);
    }

    #[test]
    fn ffi_concurrent_calls_and_close_do_not_uaf() {
        let cfg = CString::new(r#"{"disableRelays":true}"#).unwrap();
        let mut out_ptr: *mut c_char = ptr::null_mut();
        let handle = unsafe { xopc_link_client_start(cfg.as_ptr(), &mut out_ptr) };
        assert!(!handle.is_null());
        let _ = take_c_string(out_ptr);

        let handle_addr = handle.addr();
        let worker = std::thread::spawn(move || {
            let h = ptr::without_provenance_mut::<XopcLinkHandle>(handle_addr);
            for _ in 0..8 {
                let res = take_c_string(unsafe { xopc_link_client_network_changed(h) });
                let parsed: serde_json::Value = serde_json::from_str(&res).unwrap();
                assert!(parsed.get("ok").is_some());
            }
        });

        unsafe { xopc_link_client_close(handle) };
        worker.join().unwrap();
    }
}
