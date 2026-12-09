#ifndef XOPC_LINK_FFI_H
#define XOPC_LINK_FFI_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct XopcLinkHandle XopcLinkHandle;

/**
 * Starts a userspace Iroh QUIC mobile client runtime.
 * `config_json`: JSON object:
 *   {
 *     "secretKeyHex": "<optional 64-hex Ed25519 key; random if omitted>",
 *     "relayUrls": ["https://relay.xopc.ai/"],
 *     "discoveryUrl": "https://discovery.xopc.ai/pkarr",
 *     "disableRelays": false
 *   }
 * On success returns non-null handle and writes JSON result to `*out_json`:
 *   { "ok": true, "clientEndpointId": "...", "localGuardToken": "..." }
 * Caller must free `*out_json` via `xopc_link_string_free`.
 */
XopcLinkHandle *xopc_link_client_start(const char *config_json, char **out_json);

/**
 * Ensures a local loopback proxy (`127.0.0.1:<port>`) for a remote desktop peer.
 * `peer_json`:
 *   {
 *     "endpointId": "<64-hex>",
 *     "relayUrl": "https://relay.xopc.ai/",
 *     "directAddrs": ["192.168.1.46:50411"]
 *   }
 * Returns newly allocated JSON string (free via `xopc_link_string_free`):
 *   { "ok": true, "localBaseUrl": "http://127.0.0.1:<port>", "localWsUrl": "ws://127.0.0.1:<port>" }
 * Success indicates that the proxy is listening. The caller must still verify the remote Gateway.
 */
char *xopc_link_client_ensure_peer_proxy(XopcLinkHandle *handle, const char *peer_json);

/**
 * Notifies Iroh of the OS network change and schedules recovery for existing proxies.
 * Returns newly allocated JSON string (free via `xopc_link_string_free`).
 */
char *xopc_link_client_network_changed(XopcLinkHandle *handle);

/**
 * Returns live path snapshot (`direct_lan` / `direct_ipv6` / `direct_ipv4` / `relay` + RTT)
 * for `peer_endpoint_id_hex`.
 */
char *xopc_link_client_peer_path(XopcLinkHandle *handle, const char *peer_endpoint_id_hex);

/**
 * Generates a fresh 32-byte Ed25519 secret key hex string for secure Keychain/Keystore/HUKS storage.
 */
char *xopc_link_generate_secret_key_hex(void);

/**
 * Shuts down and frees the client handle and its internal Tokio runtime.
 */
void xopc_link_client_close(XopcLinkHandle *handle);

/**
 * Frees any string returned by `xopc_link_*` functions.
 */
void xopc_link_string_free(char *ptr);

#ifdef __cplusplus
}
#endif

#endif /* XOPC_LINK_FFI_H */
