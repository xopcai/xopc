use std::{
    ffi::{CStr, CString},
    net::SocketAddr,
    os::raw::c_char,
    ptr,
};

use anyhow::{Context, Result};
use iroh::{EndpointAddr, EndpointId, RelayUrl, SecretKey, TransportAddr};
use serde::{Deserialize, Serialize};
use tokio::runtime::Runtime;
use url::Url;
use xopc_link_core::{LinkEndpointConfig, XopcLinkClient, generate_secret_key};

pub struct XopcLinkHandle {
    rt: Runtime,
    client: Option<XopcLinkClient>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartConfig {
    secret_key_hex: Option<String>,
    #[serde(default)]
    relay_urls: Vec<String>,
    discovery_url: Option<String>,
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

fn json_err(err: impl ToString) -> *mut c_char {
    let payload = ErrorResponse {
        ok: false,
        error: err.to_string(),
    };
    to_c_string(serde_json::to_string(&payload).unwrap_or_else(|_| r#"{"ok":false}"#.into()))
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
    if let Some(relay_str) = req.relay_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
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
    let key = generate_secret_key();
    to_c_string(hex::encode(key.to_bytes()))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_start(
    config_json: *const c_char,
    out_json: *mut *mut c_char,
) -> *mut XopcLinkHandle {
    let result: Result<(XopcLinkHandle, StartResponse)> = (|| {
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
                .map(|s| s.parse::<RelayUrl>().with_context(|| format!("invalid relay URL: {s}")))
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

        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .context("failed to build Tokio runtime")?;

        let cfg = LinkEndpointConfig {
            secret_key,
            relay_urls,
            pkarr_relay_url,
            disable_relays: parsed.disable_relays,
            alpns: Vec::new(),
        };

        let client = rt.block_on(XopcLinkClient::start(cfg))?;
        let resp = StartResponse {
            ok: true,
            client_endpoint_id: client.endpoint_id().to_string(),
            local_guard_token: client.local_guard_token().to_string(),
        };
        Ok((
            XopcLinkHandle {
                rt,
                client: Some(client),
            },
            resp,
        ))
    })();

    match result {
        Ok((handle, resp)) => {
            if !out_json.is_null() {
                unsafe {
                    *out_json = to_c_string(serde_json::to_string(&resp).unwrap());
                }
            }
            Box::into_raw(Box::new(handle))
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
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_ensure_peer_proxy(
    handle: *mut XopcLinkHandle,
    peer_json: *const c_char,
) -> *mut c_char {
    let result: Result<ProxyResponse> = (|| {
        if handle.is_null() {
            anyhow::bail!("null XopcLinkHandle");
        }
        let handle = unsafe { &*handle };
        let client = handle
            .client
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("client already closed"))?;
        let raw = unsafe { read_c_str(peer_json)? };
        let req: PeerConnectRequest =
            serde_json::from_str(&raw).context("failed to parse PeerConnectRequest JSON")?;
        let peer_addr = build_peer_addr(&req)?;
        let local_addr = handle.rt.block_on(client.ensure_peer_proxy(peer_addr))?;
        Ok(ProxyResponse {
            ok: true,
            local_base_url: format!("http://{local_addr}"),
            local_ws_url: format!("ws://{local_addr}"),
        })
    })();

    match result {
        Ok(resp) => to_c_string(serde_json::to_string(&resp).unwrap()),
        Err(err) => json_err(err),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_network_changed(
    handle: *mut XopcLinkHandle,
) -> *mut c_char {
    if handle.is_null() {
        return json_err("null XopcLinkHandle");
    }
    let handle = unsafe { &*handle };
    let Some(client) = handle.client.as_ref() else {
        return json_err("client already closed");
    };
    handle.rt.block_on(client.network_change());
    to_c_string(r#"{"ok":true}"#.to_string())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_peer_path(
    handle: *mut XopcLinkHandle,
    peer_endpoint_id_hex: *const c_char,
) -> *mut c_char {
    let result: Result<String> = (|| {
        if handle.is_null() {
            anyhow::bail!("null XopcLinkHandle");
        }
        let handle = unsafe { &*handle };
        let client = handle
            .client
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("client already closed"))?;
        let raw_id = unsafe { read_c_str(peer_endpoint_id_hex)? };
        let peer_id: EndpointId = raw_id.trim().parse().context("invalid peer EndpointId")?;
        let snap = handle.rt.block_on(client.peer_path_snapshot(&peer_id));
        Ok(serde_json::to_string(&serde_json::json!({
            "ok": true,
            "path": snap,
        }))?)
    })();

    match result {
        Ok(json) => to_c_string(json),
        Err(err) => json_err(err),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_client_close(handle: *mut XopcLinkHandle) {
    if handle.is_null() {
        return;
    }
    let mut boxed = unsafe { Box::from_raw(handle) };
    if let Some(client) = boxed.client.take() {
        boxed.rt.block_on(client.close());
    }
    drop(boxed);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_link_string_free(ptr: *mut c_char) {
    if !ptr.is_null() {
        unsafe {
            let _ = CString::from_raw(ptr);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffi_lifecycle_start_network_change_and_close() {
        let key_ptr = xopc_link_generate_secret_key_hex();
        let key_hex = unsafe { CStr::from_ptr(key_ptr).to_str().unwrap().to_string() };
        unsafe { xopc_link_string_free(key_ptr) };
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
        let out_str = unsafe { CStr::from_ptr(out_ptr).to_str().unwrap().to_string() };
        unsafe { xopc_link_string_free(out_ptr) };
        let parsed: serde_json::Value = serde_json::from_str(&out_str).unwrap();
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["clientEndpointId"].as_str().unwrap().len(), 64);
        assert_eq!(parsed["localGuardToken"].as_str().unwrap().len(), 64);

        let net_ptr = unsafe { xopc_link_client_network_changed(handle) };
        let net_str = unsafe { CStr::from_ptr(net_ptr).to_str().unwrap().to_string() };
        unsafe { xopc_link_string_free(net_ptr) };
        assert_eq!(net_str, r#"{"ok":true}"#);

        unsafe { xopc_link_client_close(handle) };
    }
}
