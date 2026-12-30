#ifndef XOPC_LINK_FFI_H
#define XOPC_LINK_FFI_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct XopcLinkHandle XopcLinkHandle;
typedef struct XopcNetHandle XopcNetHandle;
typedef struct XopcVoiceHandle XopcVoiceHandle;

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
 * Frees any string returned by `xopc_link_*` or `xopc_voice_*` functions.
 */
void xopc_link_string_free(char *ptr);

/* ── Voice Protocol v4 QUIC-Opus Media FFI ───────────────────────────────── */

/**
 * Opens a Voice Protocol v4 QUIC-Opus media session on an existing `XopcLinkHandle`.
 * `config_json`:
 *   {
 *     "peerEndpointId": "<64-hex>",
 *     "relayUrl": "https://relay.xopc.ai/",
 *     "directAddrs": ["192.168.1.46:50411"],
 *     "sessionId": "v4_...",
 *     "mediaToken": "...",
 *     "connectionEpoch": 1,
 *     "sampleRateIn": 16000,
 *     "sampleRateOut": 24000,
 *     "codec": "opus"
 *   }
 * Writes JSON result to `*out_result_json` (free via `xopc_link_string_free`).
 */
XopcVoiceHandle *xopc_voice_open(
    XopcLinkHandle *link_handle,
    const char *config_json,
    char **out_result_json
);

/**
 * Encodes one 20ms PCM16 capture frame (FIR resample + Opus DTX/FEC) and sends over QUIC.
 * Returns: 0 = sent, 1 = DTX suppressed, <0 = error.
 */
int32_t xopc_voice_push_capture_pcm(
    XopcVoiceHandle *voice_handle,
    uint32_t stream_id,
    const int16_t *pcm_samples,
    size_t sample_count,
    uint8_t flags,
    uint32_t timestamp_ms
);

/**
 * Drains incoming QUIC downlink frames into the adaptive jitter buffer and outputs one 20ms PCM16 frame.
 * `out_state`: 0 = silence, 1 = audio, 2 = plc_concealed, 3 = fading_out.
 * Returns samples written (>= 0) or <0 on error.
 */
int32_t xopc_voice_poll_playback_pcm(
    XopcVoiceHandle *voice_handle,
    int16_t *out_pcm_buffer,
    size_t expected_samples,
    uint32_t *out_stream_id,
    uint32_t *out_played_ms,
    uint8_t *out_state
);

/**
 * Immediately triggers a pop-free cosine fade-out (e.g., 15ms) on local barge-in.
 * Returns played duration in milliseconds for `barge_in.local` truncation.
 */
uint32_t xopc_voice_barge_in_fade(
    XopcVoiceHandle *voice_handle,
    uint32_t stream_id,
    uint16_t fade_ms
);

/**
 * Advances the active media epoch on `session.resume` without tearing down the audio pipeline.
 * Returns 0 on success, <0 on error.
 */
int32_t xopc_voice_update_epoch(
    XopcVoiceHandle *voice_handle,
    uint16_t new_connection_epoch
);

/**
 * Returns newly allocated JSON string with live voice media stats (free via `xopc_link_string_free`).
 */
char *xopc_voice_get_stats_json(XopcVoiceHandle *voice_handle);

/**
 * Closes and frees a `XopcVoiceHandle`. Double-close is a safe no-op.
 */
void xopc_voice_close(XopcVoiceHandle *voice_handle);

/* ── Unified Mobile Network Core (`xopc-net-core`) FFI ──────────────────── */

/**
 * Creates a shared mobile network core runtime (`RouteDirector` + `QoS` + `Supervisor` + `Scheduler`).
 */
XopcNetHandle *xopc_net_runtime_create(void);

/**
 * Executes a JSON `NetCommand` against `handle` and returns a JSON response string
 * (free via `xopc_link_string_free`).
 */
char *xopc_net_runtime_command(XopcNetHandle *handle, const char *command_json);

/**
 * Destroys and frees a `XopcNetHandle`. Double-destroy is a safe no-op.
 */
void xopc_net_runtime_destroy(XopcNetHandle *handle);

#ifdef __cplusplus
}
#endif

#endif /* XOPC_LINK_FFI_H */
