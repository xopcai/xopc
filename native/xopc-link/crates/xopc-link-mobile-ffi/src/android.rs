use std::{
    ffi::{CStr, CString},
    os::raw::c_char,
    panic::{AssertUnwindSafe, catch_unwind},
    ptr,
};

use jni::{
    Env, EnvUnowned, Outcome,
    objects::{JObject, JObjectArray, JString},
    sys::{jlong, jstring},
};

use super::{
    XopcLinkHandle, json_err_string, xopc_link_client_close, xopc_link_client_ensure_peer_proxy,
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
