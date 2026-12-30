use std::{
    ffi::{CStr, CString},
    os::raw::c_char,
    panic::{AssertUnwindSafe, catch_unwind},
    ptr,
};

use jni::{
    Env, EnvUnowned, Outcome,
    objects::{JObject, JObjectArray, JShortArray, JString},
    sys::{jint, jlong, jstring},
};

use super::{
    XopcLinkHandle, json_err_string,
    net::{XopcNetHandle, xopc_net_runtime_command, xopc_net_runtime_create, xopc_net_runtime_destroy},
    voice::{
        XopcVoiceHandle, xopc_voice_barge_in_fade, xopc_voice_close, xopc_voice_get_stats_json,
        xopc_voice_open, xopc_voice_poll_playback_pcm, xopc_voice_push_capture_pcm,
        xopc_voice_update_epoch,
    },
    xopc_link_client_close, xopc_link_client_ensure_peer_proxy,
    xopc_link_client_network_changed, xopc_link_client_peer_path, xopc_link_client_start,
    xopc_link_generate_secret_key_hex, xopc_link_string_free,
};

fn jstring_to_c_string(env: &Env<'_>, value: &JString<'_>) -> Option<CString> {
    if value.is_null() {
        return None;
    }
    let chars = value.mutf8_chars(env).ok()?;
    CString::new(chars.to_str().as_ref()).ok()
}

fn c_string_to_jstring<'local>(
    env: &mut Env<'local>,
    result: *mut c_char,
) -> Option<JString<'local>> {
    if result.is_null() {
        return None;
    }
    let text = unsafe { CStr::from_ptr(result) }.to_string_lossy();
    let value = JString::from_str(env, text.as_ref()).ok();
    unsafe { xopc_link_string_free(result) };
    value
}

fn write_output_error(env: &mut Env<'_>, output: &JObjectArray<'_, JString<'_>>, message: &str) {
    if output.is_null() {
        return;
    }
    let err_json = json_err_string(message);
    if let Ok(value) = JString::from_str(env, &err_json) {
        let _ = output.set_element(env, 0, value);
    }
}

fn jlong_to_handle(handle: jlong) -> *mut XopcLinkHandle {
    if handle <= 0 {
        return ptr::null_mut();
    }
    ptr::without_provenance_mut(handle as usize)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeStart<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _: JObject<'local>,
    context: JObject<'local>,
    config: JString<'local>,
    output: JObjectArray<'local, JString<'local>>,
) -> jlong {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let env_outcome = unowned_env
            .with_env(|env| -> jni::errors::Result<jlong> {
                let Some(config_cstr) = jstring_to_c_string(env, &config) else {
                    write_output_error(env, &output, "invalid or null config JSON string");
                    return Ok(0);
                };

                if let Err(err) = rustls_platform_verifier::android::init_with_env(env, context) {
                    write_output_error(
                        env,
                        &output,
                        &format!("failed to initialize Android TLS platform verifier: {err}"),
                    );
                    return Ok(0);
                }

                let mut response = ptr::null_mut();
                let handle =
                    unsafe { xopc_link_client_start(config_cstr.as_ptr(), &mut response) };

                if let Some(value) = c_string_to_jstring(env, response)
                    && output.set_element(env, 0, value).is_ok()
                {
                    return Ok(handle.addr() as jlong);
                }

                write_output_error(env, &output, "failed to write nativeStart response to output[0]");
                unsafe { xopc_link_client_close(handle) };
                Ok(0)
            })
            .into_outcome();

        match env_outcome {
            Outcome::Ok(handle_id) => handle_id,
            Outcome::Err(_) | Outcome::Panic(_) => {
                // Best-effort attempt to write an error JSON into output[0] if JVM env is usable.
                let _ = unowned_env.with_env(|env| -> jni::errors::Result<()> {
                    write_output_error(env, &output, "nativeStart failed inside JNI boundary");
                    Ok(())
                });
                0
            }
        }
    }));

    outcome.unwrap_or(0)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeEnsurePeerProxy<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _: JObject<'local>,
    handle: jlong,
    request: JString<'local>,
) -> jstring {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let env_outcome = unowned_env
            .with_env(|env| -> jni::errors::Result<jstring> {
                let Some(request_cstr) = jstring_to_c_string(env, &request) else {
                    return Ok(JString::from_str(env, json_err_string("invalid peer request string"))
                        .map_or(ptr::null_mut(), JString::into_raw));
                };
                let result = unsafe {
                    xopc_link_client_ensure_peer_proxy(
                        jlong_to_handle(handle),
                        request_cstr.as_ptr(),
                    )
                };
                Ok(c_string_to_jstring(env, result).map_or(ptr::null_mut(), JString::into_raw))
            })
            .into_outcome();
        match env_outcome {
            Outcome::Ok(raw) => raw,
            Outcome::Err(_) | Outcome::Panic(_) => ptr::null_mut(),
        }
    }));

    outcome.unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativePeerPath<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _: JObject<'local>,
    handle: jlong,
    peer: JString<'local>,
) -> jstring {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let env_outcome = unowned_env
            .with_env(|env| -> jni::errors::Result<jstring> {
                let Some(peer_cstr) = jstring_to_c_string(env, &peer) else {
                    return Ok(JString::from_str(env, json_err_string("invalid peer endpointId string"))
                        .map_or(ptr::null_mut(), JString::into_raw));
                };
                let result = unsafe {
                    xopc_link_client_peer_path(jlong_to_handle(handle), peer_cstr.as_ptr())
                };
                Ok(c_string_to_jstring(env, result).map_or(ptr::null_mut(), JString::into_raw))
            })
            .into_outcome();
        match env_outcome {
            Outcome::Ok(raw) => raw,
            Outcome::Err(_) | Outcome::Panic(_) => ptr::null_mut(),
        }
    }));

    outcome.unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeNetworkChanged<'local>(
    _: EnvUnowned<'local>,
    _: JObject<'local>,
    handle: jlong,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let result = unsafe { xopc_link_client_network_changed(jlong_to_handle(handle)) };
        unsafe { xopc_link_string_free(result) };
    }));
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeGenerateSecret<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _: JObject<'local>,
) -> jstring {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let env_outcome = unowned_env
            .with_env(|env| -> jni::errors::Result<jstring> {
                Ok(
                    c_string_to_jstring(env, xopc_link_generate_secret_key_hex())
                        .map_or(ptr::null_mut(), JString::into_raw),
                )
            })
            .into_outcome();
        match env_outcome {
            Outcome::Ok(raw) => raw,
            Outcome::Err(_) | Outcome::Panic(_) => ptr::null_mut(),
        }
    }));

    outcome.unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeClose<'local>(
    _: EnvUnowned<'local>,
    _: JObject<'local>,
    handle: jlong,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        unsafe { xopc_link_client_close(jlong_to_handle(handle)) };
    }));
}

fn jlong_to_voice_handle(handle: jlong) -> *mut XopcVoiceHandle {
    if handle <= 0 {
        return ptr::null_mut();
    }
    ptr::without_provenance_mut(handle as usize)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeVoiceOpen<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _: JObject<'local>,
    link_handle: jlong,
    config: JString<'local>,
    output: JObjectArray<'local, JString<'local>>,
) -> jlong {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let env_outcome = unowned_env
            .with_env(|env| -> jni::errors::Result<jlong> {
                let Some(cfg_cstr) = jstring_to_c_string(env, &config) else {
                    write_output_error(env, &output, "invalid or null voice config JSON");
                    return Ok(0);
                };
                let mut result = ptr::null_mut();
                let handle = unsafe {
                    xopc_voice_open(jlong_to_handle(link_handle), cfg_cstr.as_ptr(), &mut result)
                };
                if let Some(val) = c_string_to_jstring(env, result) {
                    let _ = output.set_element(env, 0, val);
                }
                Ok(handle.addr() as jlong)
            })
            .into_outcome();
        match env_outcome {
            Outcome::Ok(id) => id,
            Outcome::Err(_) | Outcome::Panic(_) => 0,
        }
    }));
    outcome.unwrap_or(0)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeVoicePushCapture<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _: JObject<'local>,
    voice_handle: jlong,
    stream_id: jint,
    pcm: JShortArray<'local>,
    flags: jint,
    timestamp_ms: jint,
) -> jint {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let env_outcome = unowned_env
            .with_env(|env| -> jni::errors::Result<jint> {
                let len = pcm.len(env)?;
                let mut buf = vec![0i16; len];
                pcm.get_region(env, 0, &mut buf)?;
                Ok(unsafe {
                    xopc_voice_push_capture_pcm(
                        jlong_to_voice_handle(voice_handle),
                        stream_id.max(1) as u32,
                        buf.as_ptr(),
                        buf.len(),
                        flags as u8,
                        timestamp_ms as u32,
                    )
                })
            })
            .into_outcome();
        match env_outcome {
            Outcome::Ok(rc) => rc,
            Outcome::Err(_) | Outcome::Panic(_) => -1,
        }
    }));
    outcome.unwrap_or(-1)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeVoicePollPlayback<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _: JObject<'local>,
    voice_handle: jlong,
    out_pcm: JShortArray<'local>,
    out_meta: JObjectArray<'local, JString<'local>>,
) -> jint {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let env_outcome = unowned_env
            .with_env(|env| -> jni::errors::Result<jint> {
                let len = out_pcm.len(env)?;
                let mut buf = vec![0i16; len];
                let mut stream_id = 0u32;
                let mut played_ms = 0u32;
                let mut state = 0u8;
                let written = unsafe {
                    xopc_voice_poll_playback_pcm(
                        jlong_to_voice_handle(voice_handle),
                        buf.as_mut_ptr(),
                        buf.len(),
                        &mut stream_id,
                        &mut played_ms,
                        &mut state,
                    )
                };
                if written > 0 {
                    out_pcm.set_region(env, 0, &buf[..written as usize])?;
                }
                if !out_meta.is_null() {
                    let meta = serde_json::json!({
                        "streamId": stream_id,
                        "playedMs": played_ms,
                        "state": state,
                    })
                    .to_string();
                    if let Ok(jmeta) = JString::from_str(env, &meta) {
                        let _ = out_meta.set_element(env, 0, jmeta);
                    }
                }
                Ok(written)
            })
            .into_outcome();
        match env_outcome {
            Outcome::Ok(rc) => rc,
            Outcome::Err(_) | Outcome::Panic(_) => -1,
        }
    }));
    outcome.unwrap_or(-1)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeVoiceBargeInFade<'local>(
    _: EnvUnowned<'local>,
    _: JObject<'local>,
    voice_handle: jlong,
    stream_id: jint,
    fade_ms: jint,
) -> jint {
    let outcome = catch_unwind(AssertUnwindSafe(|| unsafe {
        xopc_voice_barge_in_fade(
            jlong_to_voice_handle(voice_handle),
            stream_id.max(0) as u32,
            fade_ms.clamp(0, 100) as u16,
        ) as jint
    }));
    outcome.unwrap_or(0)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeVoiceUpdateEpoch<'local>(
    _: EnvUnowned<'local>,
    _: JObject<'local>,
    voice_handle: jlong,
    epoch: jint,
) -> jint {
    let outcome = catch_unwind(AssertUnwindSafe(|| unsafe {
        xopc_voice_update_epoch(jlong_to_voice_handle(voice_handle), epoch.clamp(1, 0xffff) as u16)
    }));
    outcome.unwrap_or(-1)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeVoiceGetStats<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _: JObject<'local>,
    voice_handle: jlong,
) -> jstring {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let env_outcome = unowned_env
            .with_env(|env| -> jni::errors::Result<jstring> {
                let raw = unsafe { xopc_voice_get_stats_json(jlong_to_voice_handle(voice_handle)) };
                Ok(c_string_to_jstring(env, raw).map_or(ptr::null_mut(), JString::into_raw))
            })
            .into_outcome();
        match env_outcome {
            Outcome::Ok(ptr) => ptr,
            Outcome::Err(_) | Outcome::Panic(_) => ptr::null_mut(),
        }
    }));
    outcome.unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeVoiceClose<'local>(
    _: EnvUnowned<'local>,
    _: JObject<'local>,
    voice_handle: jlong,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        unsafe { xopc_voice_close(jlong_to_voice_handle(voice_handle)) };
    }));
}

fn jlong_to_net_handle(handle: jlong) -> *mut XopcNetHandle {
    if handle <= 0 {
        return ptr::null_mut();
    }
    ptr::without_provenance_mut(handle as usize)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeNetCreate<'local>(
    _: EnvUnowned<'local>,
    _: JObject<'local>,
) -> jlong {
    let outcome = catch_unwind(AssertUnwindSafe(|| xopc_net_runtime_create().addr() as jlong));
    outcome.unwrap_or(0)
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeNetCommand<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _: JObject<'local>,
    net_handle: jlong,
    command_json: JString<'local>,
) -> jstring {
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let env_outcome = unowned_env
            .with_env(|env| -> jni::errors::Result<jstring> {
                let Some(cmd_cstr) = jstring_to_c_string(env, &command_json) else {
                    let err = json_err_string("invalid or null command JSON string");
                    return Ok(JString::from_str(env, &err).map_or(ptr::null_mut(), JString::into_raw));
                };
                let raw = unsafe {
                    xopc_net_runtime_command(jlong_to_net_handle(net_handle), cmd_cstr.as_ptr())
                };
                Ok(c_string_to_jstring(env, raw).map_or(ptr::null_mut(), JString::into_raw))
            })
            .into_outcome();
        match env_outcome {
            Outcome::Ok(ptr) => ptr,
            Outcome::Err(_) | Outcome::Panic(_) => ptr::null_mut(),
        }
    }));
    outcome.unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
extern "system" fn Java_ai_xopc_mobile_gateway_AndroidXopcLinkNative_nativeNetDestroy<'local>(
    _: EnvUnowned<'local>,
    _: JObject<'local>,
    net_handle: jlong,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        xopc_net_runtime_destroy(jlong_to_net_handle(net_handle));
    }));
}
