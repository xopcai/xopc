#include <cstdint>
#include <cstdlib>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "napi/native_api.h"
#include "oh_aac_recorder.h"
#include "oh_voice_audio.h"

#ifdef XOPC_LINK_FFI_LINKED
#include "xopc_link_ffi.h"
#endif

namespace {

std::mutex g_mutex;
std::mutex g_aac_mutex;
std::unordered_map<int32_t, std::shared_ptr<xopc::OhAacM4aRecorder>> g_aac_recorders;
int32_t g_next_aac_handle = 1;

#ifdef XOPC_LINK_FFI_LINKED
constexpr const char* kDefaultRuntimeKey = "default";
std::unordered_map<std::string, std::shared_ptr<XopcLinkHandle>> g_handles;
std::string g_last_runtime_key;
uint64_t g_close_generation = 0;

std::shared_ptr<xopc::OhVoiceAudioEngine> g_voice_engine;
std::string g_voice_runtime_key;
uint64_t g_voice_generation = 0;

struct StartWork {
  std::string configJson;
  std::string runtimeKey;
  std::string response;
  uint64_t generation = 0;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

struct PeerProxyWork {
  std::shared_ptr<XopcLinkHandle> handle;
  std::string request;
  std::string response;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

struct NetworkChangedWork {
  std::vector<std::shared_ptr<XopcLinkHandle>> handles;
  std::string response;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

struct PeerPathWork {
  std::shared_ptr<XopcLinkHandle> handle;
  std::string endpointId;
  std::string response;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

struct CloseWork {
  std::shared_ptr<xopc::OhVoiceAudioEngine> voiceEngine;
  std::vector<std::shared_ptr<XopcLinkHandle>> handles;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

struct VoiceOpenWork {
  std::shared_ptr<XopcLinkHandle> linkHandle;
  std::string configJson;
  std::string runtimeKey;
  std::string response;
  uint64_t linkGeneration = 0;
  uint64_t voiceGeneration = 0;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

struct VoiceStartAudioWork {
  std::shared_ptr<xopc::OhVoiceAudioEngine> engine;
  int32_t sampleRateIn = 0;
  int32_t sampleRateOut = 0;
  std::string response;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

struct VoiceStopAudioWork {
  std::shared_ptr<xopc::OhVoiceAudioEngine> engine;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

struct VoiceCloseWork {
  std::shared_ptr<xopc::OhVoiceAudioEngine> engine;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

int32_t ExtractJsonIntField(const std::string& json, const char* key, int32_t fallback) {
  const std::string needle = std::string("\"") + key + "\"";
  const size_t pos = json.find(needle);
  if (pos == std::string::npos) return fallback;
  const size_t colon = json.find(':', pos + needle.size());
  if (colon == std::string::npos) return fallback;
  size_t idx = colon + 1;
  while (idx < json.size() && (json[idx] == ' ' || json[idx] == '\t' || json[idx] == '\n' || json[idx] == '\r')) {
    ++idx;
  }
  if (idx >= json.size()) return fallback;
  char* endPtr = nullptr;
  const long parsed = std::strtol(json.c_str() + idx, &endPtr, 10);
  if (endPtr == json.c_str() + idx || parsed <= 0 || parsed > 192000) return fallback;
  return static_cast<int32_t>(parsed);
}

std::string NormalizeRuntimeKey(const std::string& key) {
  return key.empty() ? std::string(kDefaultRuntimeKey) : key;
}

std::pair<std::shared_ptr<XopcLinkHandle>, std::string> LookupLinkHandleLocked(const std::string& rawKey) {
  if (!rawKey.empty()) {
    auto it = g_handles.find(rawKey);
    if (it != g_handles.end()) {
      return {it->second, rawKey};
    }
    return {nullptr, rawKey};
  }
  if (!g_last_runtime_key.empty()) {
    auto it = g_handles.find(g_last_runtime_key);
    if (it != g_handles.end()) {
      return {it->second, g_last_runtime_key};
    }
  }
  auto def = g_handles.find(kDefaultRuntimeKey);
  if (def != g_handles.end()) {
    return {def->second, kDefaultRuntimeKey};
  }
  if (!g_handles.empty()) {
    auto first = g_handles.begin();
    return {first->second, first->first};
  }
  return {nullptr, kDefaultRuntimeKey};
}

std::string ReadStringArg(napi_env env, napi_callback_info info, size_t index) {
  if (index >= 4) {
    return "";
  }
  size_t argc = index + 1;
  napi_value args[4] = {nullptr};
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc <= index) {
    return "";
  }
  napi_valuetype valueType = napi_undefined;
  if (napi_typeof(env, args[index], &valueType) != napi_ok || valueType != napi_string) {
    return "";
  }
  size_t length = 0;
  if (napi_get_value_string_utf8(env, args[index], nullptr, 0, &length) != napi_ok) {
    return "";
  }
  std::string out(length, '\0');
  if (length > 0) {
    napi_get_value_string_utf8(env, args[index], out.data(), length + 1, &length);
  }
  return out;
}

int32_t ReadInt32Arg(napi_env env, napi_callback_info info, size_t index, int32_t fallback) {
  if (index >= 4) {
    return fallback;
  }
  size_t argc = index + 1;
  napi_value args[4] = {nullptr};
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc <= index) {
    return fallback;
  }
  napi_valuetype valueType = napi_undefined;
  if (napi_typeof(env, args[index], &valueType) != napi_ok || valueType != napi_number) {
    return fallback;
  }
  int32_t value = fallback;
  if (napi_get_value_int32(env, args[index], &value) != napi_ok) {
    return fallback;
  }
  return value;
}

uint32_t ReadUint32Arg(napi_env env, napi_callback_info info, size_t index, uint32_t fallback) {
  if (index >= 4) {
    return fallback;
  }
  size_t argc = index + 1;
  napi_value args[4] = {nullptr};
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc <= index) {
    return fallback;
  }
  napi_valuetype valueType = napi_undefined;
  if (napi_typeof(env, args[index], &valueType) != napi_ok || valueType != napi_number) {
    return fallback;
  }
  uint32_t value = fallback;
  if (napi_get_value_uint32(env, args[index], &value) != napi_ok) {
    return fallback;
  }
  return value;
}

bool ReadBoolArg(napi_env env, napi_callback_info info, size_t index, bool fallback) {
  if (index >= 4) {
    return fallback;
  }
  size_t argc = index + 1;
  napi_value args[4] = {nullptr};
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc <= index) {
    return fallback;
  }
  napi_valuetype valueType = napi_undefined;
  if (napi_typeof(env, args[index], &valueType) != napi_ok || valueType != napi_boolean) {
    return fallback;
  }
  bool value = fallback;
  if (napi_get_value_bool(env, args[index], &value) != napi_ok) {
    return fallback;
  }
  return value;
}
#endif

napi_value MakeString(napi_env env, const std::string& value) {
  napi_value result = nullptr;
  napi_create_string_utf8(env, value.c_str(), value.size(), &result);
  return result;
}

napi_value MakeUndefined(napi_env env) {
  napi_value undef = nullptr;
  napi_get_undefined(env, &undef);
  return undef;
}

napi_value MakeBool(napi_env env, bool value) {
  napi_value result = nullptr;
  napi_get_boolean(env, value, &result);
  return result;
}

napi_value MakeInt32(napi_env env, int32_t value) {
  napi_value result = nullptr;
  napi_create_int32(env, value, &result);
  return result;
}

napi_value MakeUint32(napi_env env, uint32_t value) {
  napi_value result = nullptr;
  napi_create_uint32(env, value, &result);
  return result;
}

napi_value NapiIsAvailable(napi_env env, napi_callback_info /*info*/) {
#ifdef XOPC_LINK_FFI_LINKED
  return MakeBool(env, true);
#else
  return MakeBool(env, false);
#endif
}

napi_value NapiStart(napi_env env, napi_callback_info info) {
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, nullptr, "XOPC_LINK_START_FAILED");
    return nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  auto job = std::make_unique<StartWork>();
  job->configJson = ReadStringArg(env, info, 0);
  job->runtimeKey = NormalizeRuntimeKey(ReadStringArg(env, info, 1));
  job->deferred = deferred;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    job->generation = g_close_generation;
  }
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<StartWork*>(data);
    char* outJson = nullptr;
    XopcLinkHandle* raw = xopc_link_client_start(work->configJson.c_str(), &outJson);
    std::string response = outJson != nullptr ? std::string(outJson) : R"({"ok":false,"error":"empty_ffi_response"})";
    if (outJson != nullptr) {
      xopc_link_string_free(outJson);
    }
    std::shared_ptr<XopcLinkHandle> next;
    if (raw != nullptr) {
      next = std::shared_ptr<XopcLinkHandle>(raw, xopc_link_client_close);
    }
    std::shared_ptr<XopcLinkHandle> replaced;
    if (next != nullptr) {
      std::lock_guard<std::mutex> lock(g_mutex);
      if (g_close_generation != work->generation) {
        work->response = R"({"ok":false,"error":"OPERATION_CANCELLED"})";
      } else {
        auto it = g_handles.find(work->runtimeKey);
        if (it != g_handles.end()) {
          replaced = std::move(it->second);
          it->second = std::move(next);
        } else {
          g_handles.emplace(work->runtimeKey, std::move(next));
        }
        g_last_runtime_key = work->runtimeKey;
        work->response = std::move(response);
      }
    } else {
      work->response = std::move(response);
    }
    // Release any replaced or cancelled handle on the worker thread without holding g_mutex.
    next.reset();
    replaced.reset();
  };
  const auto complete = [](napi_env env, napi_status status, void* data) {
    std::unique_ptr<StartWork> work(static_cast<StartWork*>(data));
    const auto response = status == napi_ok ? work->response : R"({"ok":false,"error":"XOPC_LINK_START_FAILED"})";
    napi_resolve_deferred(env, work->deferred, MakeString(env, response));
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcLinkStart"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_START_FAILED"})"));
  }
#else
  (void)info;
  napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"})"));
#endif
  return promise;
}

napi_value NapiEnsurePeerProxy(napi_env env, napi_callback_info info) {
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, nullptr, "XOPC_LINK_PROXY_FAILED");
    return nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  const std::string request = ReadStringArg(env, info, 0);
  const std::string runtimeKey = NormalizeRuntimeKey(ReadStringArg(env, info, 1));
  auto job = std::make_unique<PeerProxyWork>();
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    auto it = g_handles.find(runtimeKey);
    if (it != g_handles.end()) {
      job->handle = it->second;
    }
  }
  if (job->handle == nullptr) {
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NOT_STARTED"})"));
    return promise;
  }
  job->request = request;
  job->deferred = deferred;
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<PeerProxyWork*>(data);
    char* json = xopc_link_client_ensure_peer_proxy(work->handle.get(), work->request.c_str());
    work->response = json != nullptr ? json : R"({"ok":false,"error":"empty_ffi_response"})";
    if (json != nullptr) xopc_link_string_free(json);
    work->handle.reset();
  };
  const auto complete = [](napi_env env, napi_status status, void* data) {
    std::unique_ptr<PeerProxyWork> work(static_cast<PeerProxyWork*>(data));
    const auto response = status == napi_ok ? work->response : R"({"ok":false,"error":"XOPC_LINK_PROXY_FAILED"})";
    napi_resolve_deferred(env, work->deferred, MakeString(env, response));
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcLinkPeerProxy"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_PROXY_FAILED"})"));
  }
#else
  (void)info;
  napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"})"));
#endif
  return promise;
}

napi_value NapiNotifyNetworkChanged(napi_env env, napi_callback_info info) {
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, nullptr, "XOPC_LINK_NETWORK_CHANGED_FAILED");
    return nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  const std::string rawKey = ReadStringArg(env, info, 0);
  auto job = std::make_unique<NetworkChangedWork>();
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    if (rawKey.empty()) {
      job->handles.reserve(g_handles.size());
      for (const auto& entry : g_handles) {
        if (entry.second != nullptr) {
          job->handles.push_back(entry.second);
        }
      }
    } else {
      auto it = g_handles.find(rawKey);
      if (it != g_handles.end() && it->second != nullptr) {
        job->handles.push_back(it->second);
      }
    }
  }
  if (job->handles.empty()) {
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NOT_STARTED"})"));
    return promise;
  }
  job->deferred = deferred;
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<NetworkChangedWork*>(data);
    std::string lastResponse = R"({"ok":true})";
    for (const auto& handle : work->handles) {
      char* outJson = xopc_link_client_network_changed(handle.get());
      if (outJson != nullptr) {
        lastResponse = std::string(outJson);
        xopc_link_string_free(outJson);
      } else {
        lastResponse = R"({"ok":false,"error":"empty_ffi_response"})";
      }
    }
    work->response = std::move(lastResponse);
    work->handles.clear();
  };
  const auto complete = [](napi_env env, napi_status status, void* data) {
    std::unique_ptr<NetworkChangedWork> work(static_cast<NetworkChangedWork*>(data));
    const auto response = status == napi_ok ? work->response : R"({"ok":false,"error":"XOPC_LINK_NETWORK_CHANGED_FAILED"})";
    napi_resolve_deferred(env, work->deferred, MakeString(env, response));
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcLinkNetworkChanged"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NETWORK_CHANGED_FAILED"})"));
  }
#else
  (void)info;
  napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"})"));
#endif
  return promise;
}

napi_value NapiPeerPath(napi_env env, napi_callback_info info) {
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, nullptr, "XOPC_LINK_PEER_PATH_FAILED");
    return nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  const std::string endpointId = ReadStringArg(env, info, 0);
  const std::string runtimeKey = NormalizeRuntimeKey(ReadStringArg(env, info, 1));
  auto job = std::make_unique<PeerPathWork>();
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    auto it = g_handles.find(runtimeKey);
    if (it != g_handles.end()) {
      job->handle = it->second;
    }
  }
  if (job->handle == nullptr) {
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NOT_STARTED"})"));
    return promise;
  }
  job->endpointId = endpointId;
  job->deferred = deferred;
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<PeerPathWork*>(data);
    char* outJson = xopc_link_client_peer_path(work->handle.get(), work->endpointId.c_str());
    work->response = outJson != nullptr ? std::string(outJson) : R"({"ok":false,"error":"empty_ffi_response"})";
    if (outJson != nullptr) {
      xopc_link_string_free(outJson);
    }
    work->handle.reset();
  };
  const auto complete = [](napi_env env, napi_status status, void* data) {
    std::unique_ptr<PeerPathWork> work(static_cast<PeerPathWork*>(data));
    const auto response = status == napi_ok ? work->response : R"({"ok":false,"error":"XOPC_LINK_PEER_PATH_FAILED"})";
    napi_resolve_deferred(env, work->deferred, MakeString(env, response));
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcLinkPeerPath"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_PEER_PATH_FAILED"})"));
  }
#else
  (void)info;
  napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"})"));
#endif
  return promise;
}

napi_value NapiGenerateSecretKeyHex(napi_env env, napi_callback_info /*info*/) {
#ifdef XOPC_LINK_FFI_LINKED
  char* key = xopc_link_generate_secret_key_hex();
  std::string result = key != nullptr ? std::string(key) : "";
  if (key != nullptr) {
    xopc_link_string_free(key);
  }
  return MakeString(env, result);
#else
  return MakeString(env, "");
#endif
}

napi_value NapiClose(napi_env env, napi_callback_info info) {
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, nullptr, "XOPC_LINK_CLOSE_FAILED");
    return nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  const std::string rawKey = ReadStringArg(env, info, 0);
  auto job = std::make_unique<CloseWork>();
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    ++g_close_generation;
    if (rawKey.empty()) {
      ++g_voice_generation;
      job->voiceEngine = std::move(g_voice_engine);
      g_voice_runtime_key.clear();
      job->handles.reserve(g_handles.size());
      for (auto& entry : g_handles) {
        if (entry.second != nullptr) {
          job->handles.push_back(std::move(entry.second));
        }
      }
      g_handles.clear();
      g_last_runtime_key.clear();
    } else {
      if (g_voice_runtime_key == rawKey) {
        ++g_voice_generation;
        job->voiceEngine = std::move(g_voice_engine);
        g_voice_runtime_key.clear();
      }
      auto it = g_handles.find(rawKey);
      if (it != g_handles.end()) {
        if (it->second != nullptr) {
          job->handles.push_back(std::move(it->second));
        }
        g_handles.erase(it);
      }
      if (g_last_runtime_key == rawKey) {
        g_last_runtime_key = g_handles.empty() ? "" : g_handles.begin()->first;
      }
    }
  }
  if (job->handles.empty() && job->voiceEngine == nullptr) {
    napi_resolve_deferred(env, deferred, MakeUndefined(env));
    return promise;
  }
  job->deferred = deferred;
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<CloseWork*>(data);
    if (work->voiceEngine != nullptr) {
      work->voiceEngine->Close();
      work->voiceEngine.reset();
    }
    work->handles.clear();
  };
  const auto complete = [](napi_env env, napi_status /*status*/, void* data) {
    std::unique_ptr<CloseWork> work(static_cast<CloseWork*>(data));
    napi_resolve_deferred(env, work->deferred, MakeUndefined(env));
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcLinkClose"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    napi_resolve_deferred(env, deferred, MakeUndefined(env));
  }
#else
  (void)info;
  napi_resolve_deferred(env, deferred, MakeUndefined(env));
#endif
  return promise;
}

napi_value NapiVoiceOpen(napi_env env, napi_callback_info info) {
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, nullptr, "XOPC_VOICE_OPEN_FAILED");
    return nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  const std::string configJson = ReadStringArg(env, info, 0);
  const std::string rawKey = ReadStringArg(env, info, 1);
  auto job = std::make_unique<VoiceOpenWork>();
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    auto found = LookupLinkHandleLocked(rawKey);
    job->linkHandle = std::move(found.first);
    job->runtimeKey = std::move(found.second);
    job->linkGeneration = g_close_generation;
    job->voiceGeneration = ++g_voice_generation;
  }
  if (job->linkHandle == nullptr) {
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NOT_STARTED"})"));
    return promise;
  }
  job->configJson = configJson;
  job->deferred = deferred;

  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<VoiceOpenWork*>(data);
    char* outJson = nullptr;
    XopcVoiceHandle* raw = xopc_voice_open(work->linkHandle.get(), work->configJson.c_str(), &outJson);
    std::string response = outJson != nullptr ? std::string(outJson) : R"({"ok":false,"error":"empty_ffi_response"})";
    if (outJson != nullptr) {
      xopc_link_string_free(outJson);
    }

    std::shared_ptr<xopc::OhVoiceAudioEngine> nextEngine;
    if (raw != nullptr) {
      auto voiceHandle = std::shared_ptr<XopcVoiceHandle>(raw, xopc_voice_close);
      const int32_t sampleRateIn = ExtractJsonIntField(
          work->configJson, "sampleRateIn", xopc::OhVoiceAudioEngine::kDefaultCaptureSampleRate);
      const int32_t sampleRateOut = ExtractJsonIntField(
          work->configJson, "sampleRateOut", xopc::OhVoiceAudioEngine::kDefaultPlaybackSampleRate);
      nextEngine = std::make_shared<xopc::OhVoiceAudioEngine>(
          std::move(voiceHandle), sampleRateIn, sampleRateOut);
    }

    std::shared_ptr<xopc::OhVoiceAudioEngine> replacedEngine;
    if (nextEngine != nullptr) {
      std::lock_guard<std::mutex> lock(g_mutex);
      if (g_close_generation != work->linkGeneration || g_voice_generation != work->voiceGeneration) {
        work->response = R"({"ok":false,"error":"OPERATION_CANCELLED"})";
      } else {
        replacedEngine = std::move(g_voice_engine);
        g_voice_engine = std::move(nextEngine);
        g_voice_runtime_key = work->runtimeKey;
        work->response = std::move(response);
      }
    } else {
      work->response = std::move(response);
    }

    if (nextEngine != nullptr) {
      nextEngine->Close();
      nextEngine.reset();
    }
    if (replacedEngine != nullptr) {
      replacedEngine->Close();
      replacedEngine.reset();
    }
    work->linkHandle.reset();
  };
  const auto complete = [](napi_env env, napi_status status, void* data) {
    std::unique_ptr<VoiceOpenWork> work(static_cast<VoiceOpenWork*>(data));
    const auto response = status == napi_ok ? work->response : R"({"ok":false,"error":"XOPC_VOICE_OPEN_FAILED"})";
    napi_resolve_deferred(env, work->deferred, MakeString(env, response));
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcVoiceOpen"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_VOICE_OPEN_FAILED"})"));
  }
#else
  (void)info;
  napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"})"));
#endif
  return promise;
}

napi_value NapiVoiceStartAudio(napi_env env, napi_callback_info info) {
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, nullptr, "XOPC_VOICE_START_AUDIO_FAILED");
    return nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  auto job = std::make_unique<VoiceStartAudioWork>();
  job->sampleRateIn = ReadInt32Arg(env, info, 0, 0);
  job->sampleRateOut = ReadInt32Arg(env, info, 1, 0);
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    job->engine = g_voice_engine;
  }
  if (job->engine == nullptr) {
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_VOICE_NOT_OPEN"})"));
    return promise;
  }
  job->deferred = deferred;
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<VoiceStartAudioWork*>(data);
    const xopc::OhVoiceAudioStartResult started = work->engine->StartAudio(work->sampleRateIn, work->sampleRateOut);
    std::ostringstream oss;
    if (started.ok) {
      oss << R"({"ok":true,"captureFast":)" << (started.captureFast ? "true" : "false")
          << R"(,"playbackFast":)" << (started.playbackFast ? "true" : "false")
          << R"(,"sampleRateIn":)" << started.sampleRateIn
          << R"(,"sampleRateOut":)" << started.sampleRateOut
          << "}";
    } else {
      oss << R"({"ok":false,"error":")" << started.error << R"("})";
    }
    work->response = oss.str();
    work->engine.reset();
  };
  const auto complete = [](napi_env env, napi_status status, void* data) {
    std::unique_ptr<VoiceStartAudioWork> work(static_cast<VoiceStartAudioWork*>(data));
    const auto response = status == napi_ok ? work->response : R"({"ok":false,"error":"XOPC_VOICE_START_AUDIO_FAILED"})";
    napi_resolve_deferred(env, work->deferred, MakeString(env, response));
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcVoiceStartAudio"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_VOICE_START_AUDIO_FAILED"})"));
  }
#else
  (void)info;
  napi_resolve_deferred(env, deferred, MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"})"));
#endif
  return promise;
}

napi_value NapiVoiceStopAudio(napi_env env, napi_callback_info /*info*/) {
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, nullptr, "XOPC_VOICE_STOP_AUDIO_FAILED");
    return nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  auto job = std::make_unique<VoiceStopAudioWork>();
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    job->engine = g_voice_engine;
  }
  if (job->engine == nullptr) {
    napi_resolve_deferred(env, deferred, MakeUndefined(env));
    return promise;
  }
  job->deferred = deferred;
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<VoiceStopAudioWork*>(data);
    work->engine->StopAudio();
    work->engine.reset();
  };
  const auto complete = [](napi_env env, napi_status /*status*/, void* data) {
    std::unique_ptr<VoiceStopAudioWork> work(static_cast<VoiceStopAudioWork*>(data));
    napi_resolve_deferred(env, work->deferred, MakeUndefined(env));
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcVoiceStopAudio"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    napi_resolve_deferred(env, deferred, MakeUndefined(env));
  }
#else
  napi_resolve_deferred(env, deferred, MakeUndefined(env));
#endif
  return promise;
}

napi_value NapiVoiceSetMuted(napi_env env, napi_callback_info info) {
#ifdef XOPC_LINK_FFI_LINKED
  const bool muted = ReadBoolArg(env, info, 0, false);
  std::shared_ptr<xopc::OhVoiceAudioEngine> engine;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    engine = g_voice_engine;
  }
  if (engine == nullptr) {
    return MakeBool(env, false);
  }
  engine->SetMuted(muted);
  return MakeBool(env, true);
#else
  (void)info;
  return MakeBool(env, false);
#endif
}

napi_value NapiVoiceBargeInFade(napi_env env, napi_callback_info info) {
#ifdef XOPC_LINK_FFI_LINKED
  const uint32_t streamId = ReadUint32Arg(env, info, 0, 0);
  const uint32_t fadeMsRaw = ReadUint32Arg(env, info, 1, 15);
  const uint16_t fadeMs = static_cast<uint16_t>(fadeMsRaw > 100 ? 100 : fadeMsRaw);
  std::shared_ptr<xopc::OhVoiceAudioEngine> engine;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    engine = g_voice_engine;
  }
  if (engine == nullptr) {
    return MakeUint32(env, 0);
  }
  return MakeUint32(env, engine->BargeInFade(streamId, fadeMs));
#else
  (void)info;
  return MakeUint32(env, 0);
#endif
}

napi_value NapiVoiceUpdateEpoch(napi_env env, napi_callback_info info) {
#ifdef XOPC_LINK_FFI_LINKED
  const uint32_t epochRaw = ReadUint32Arg(env, info, 0, 1);
  const uint16_t epoch = static_cast<uint16_t>(epochRaw > 65535 ? 65535 : (epochRaw == 0 ? 1 : epochRaw));
  std::shared_ptr<xopc::OhVoiceAudioEngine> engine;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    engine = g_voice_engine;
  }
  if (engine == nullptr) {
    return MakeInt32(env, -1);
  }
  return MakeInt32(env, engine->UpdateEpoch(epoch));
#else
  (void)info;
  return MakeInt32(env, -1);
#endif
}

napi_value NapiVoiceGetStats(napi_env env, napi_callback_info /*info*/) {
#ifdef XOPC_LINK_FFI_LINKED
  std::shared_ptr<xopc::OhVoiceAudioEngine> engine;
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    engine = g_voice_engine;
  }
  if (engine == nullptr) {
    return MakeString(env, R"({"ok":false,"error":"XOPC_VOICE_NOT_OPEN"})");
  }
  return MakeString(env, engine->GetStatsJson());
#else
  return MakeString(env, R"({"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"})");
#endif
}

napi_value NapiVoiceClose(napi_env env, napi_callback_info /*info*/) {
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, nullptr, "XOPC_VOICE_CLOSE_FAILED");
    return nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  auto job = std::make_unique<VoiceCloseWork>();
  {
    std::lock_guard<std::mutex> lock(g_mutex);
    ++g_voice_generation;
    job->engine = std::move(g_voice_engine);
    g_voice_runtime_key.clear();
  }
  if (job->engine == nullptr) {
    napi_resolve_deferred(env, deferred, MakeUndefined(env));
    return promise;
  }
  job->deferred = deferred;
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<VoiceCloseWork*>(data);
    work->engine->Close();
    work->engine.reset();
  };
  const auto complete = [](napi_env env, napi_status /*status*/, void* data) {
    std::unique_ptr<VoiceCloseWork> work(static_cast<VoiceCloseWork*>(data));
    napi_resolve_deferred(env, work->deferred, MakeUndefined(env));
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcVoiceClose"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    napi_resolve_deferred(env, deferred, MakeUndefined(env));
  }
#else
  napi_resolve_deferred(env, deferred, MakeUndefined(env));
#endif
  return promise;
}

napi_value NapiNoteAacOpen(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3] = {nullptr, nullptr, nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t fd = -1;
  int32_t sampleRate = 16000;
  int32_t bitRate = 32000;
  if (argc >= 1 && argv[0] != nullptr) {
    napi_get_value_int32(env, argv[0], &fd);
  }
  if (argc >= 2 && argv[1] != nullptr) {
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, argv[1], &type) == napi_ok && type == napi_number) {
      napi_get_value_int32(env, argv[1], &sampleRate);
    }
  }
  if (argc >= 3 && argv[2] != nullptr) {
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, argv[2], &type) == napi_ok && type == napi_number) {
      napi_get_value_int32(env, argv[2], &bitRate);
    }
  }
  int32_t handleId = 0;
  if (fd >= 0) {
    auto recorder = std::make_shared<xopc::OhAacM4aRecorder>();
    if (recorder->Open(fd, sampleRate, bitRate)) {
      std::lock_guard<std::mutex> lock(g_aac_mutex);
      handleId = g_next_aac_handle++;
      if (handleId <= 0) {
        g_next_aac_handle = 2;
        handleId = 1;
      }
      g_aac_recorders[handleId] = std::move(recorder);
    }
  }
  napi_value result = nullptr;
  napi_create_int32(env, handleId, &result);
  return result;
}

napi_value NapiNoteAacFeed(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2] = {nullptr, nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t handleId = 0;
  void* data = nullptr;
  size_t byteLength = 0;
  bool ok = false;
  if (argc >= 2 && argv[0] != nullptr && argv[1] != nullptr &&
      napi_get_value_int32(env, argv[0], &handleId) == napi_ok &&
      napi_get_arraybuffer_info(env, argv[1], &data, &byteLength) == napi_ok) {
    std::shared_ptr<xopc::OhAacM4aRecorder> recorder;
    {
      std::lock_guard<std::mutex> lock(g_aac_mutex);
      auto it = g_aac_recorders.find(handleId);
      if (it != g_aac_recorders.end()) recorder = it->second;
    }
    if (recorder) {
      ok = recorder->Feed(static_cast<const uint8_t*>(data), byteLength);
    }
  }
  napi_value result = nullptr;
  napi_get_boolean(env, ok, &result);
  return result;
}

struct AacFinishWork {
  std::shared_ptr<xopc::OhAacM4aRecorder> recorder;
  bool ok = false;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

napi_value NapiNoteAacFinish(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t handleId = 0;
  if (argc >= 1 && argv[0] != nullptr) {
    napi_get_value_int32(env, argv[0], &handleId);
  }
  std::shared_ptr<xopc::OhAacM4aRecorder> recorder;
  {
    std::lock_guard<std::mutex> lock(g_aac_mutex);
    auto it = g_aac_recorders.find(handleId);
    if (it != g_aac_recorders.end()) {
      recorder = std::move(it->second);
      g_aac_recorders.erase(it);
    }
  }
  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  napi_create_promise(env, &deferred, &promise);
  if (!recorder) {
    napi_value res = nullptr;
    napi_get_boolean(env, false, &res);
    napi_resolve_deferred(env, deferred, res);
    return promise;
  }
  auto job = std::make_unique<AacFinishWork>();
  job->recorder = std::move(recorder);
  job->deferred = deferred;
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<AacFinishWork*>(data);
    work->ok = work->recorder->Finish();
    work->recorder.reset();
  };
  const auto complete = [](napi_env env, napi_status /*status*/, void* data) {
    std::unique_ptr<AacFinishWork> work(static_cast<AacFinishWork*>(data));
    napi_value res = nullptr;
    napi_get_boolean(env, work->ok, &res);
    napi_resolve_deferred(env, work->deferred, res);
    napi_delete_async_work(env, work->work);
  };
  if (napi_create_async_work(env, nullptr, MakeString(env, "xopcNoteAacFinish"), execute, complete,
      job.get(), &job->work) == napi_ok && napi_queue_async_work(env, job->work) == napi_ok) {
    job.release();
  } else {
    if (job->work != nullptr) napi_delete_async_work(env, job->work);
    job->recorder->Abort();
    napi_value res = nullptr;
    napi_get_boolean(env, false, &res);
    napi_resolve_deferred(env, deferred, res);
  }
  return promise;
}

napi_value NapiNoteAacAbort(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t handleId = 0;
  if (argc >= 1 && argv[0] != nullptr) {
    napi_get_value_int32(env, argv[0], &handleId);
  }
  std::shared_ptr<xopc::OhAacM4aRecorder> recorder;
  {
    std::lock_guard<std::mutex> lock(g_aac_mutex);
    auto it = g_aac_recorders.find(handleId);
    if (it != g_aac_recorders.end()) {
      recorder = std::move(it->second);
      g_aac_recorders.erase(it);
    }
  }
  if (recorder) {
    recorder->Abort();
  }
  return MakeUndefined(env);
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
      {"isAvailable", nullptr, NapiIsAvailable, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"start", nullptr, NapiStart, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"ensurePeerProxy", nullptr, NapiEnsurePeerProxy, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"notifyNetworkChanged", nullptr, NapiNotifyNetworkChanged, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"peerPath", nullptr, NapiPeerPath, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"generateSecretKeyHex", nullptr, NapiGenerateSecretKeyHex, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"close", nullptr, NapiClose, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"voiceOpen", nullptr, NapiVoiceOpen, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"voiceStartAudio", nullptr, NapiVoiceStartAudio, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"voiceStopAudio", nullptr, NapiVoiceStopAudio, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"voiceSetMuted", nullptr, NapiVoiceSetMuted, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"voiceBargeInFade", nullptr, NapiVoiceBargeInFade, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"voiceUpdateEpoch", nullptr, NapiVoiceUpdateEpoch, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"voiceGetStats", nullptr, NapiVoiceGetStats, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"voiceClose", nullptr, NapiVoiceClose, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"noteAacOpen", nullptr, NapiNoteAacOpen, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"noteAacFeed", nullptr, NapiNoteAacFeed, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"noteAacFinish", nullptr, NapiNoteAacFinish, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"noteAacAbort", nullptr, NapiNoteAacAbort, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
  return exports;
}

napi_module g_module = {
    .nm_version = 1,
    .nm_flags = 0,
    .nm_filename = nullptr,
    .nm_register_func = Init,
    .nm_modname = "xopc_link_napi",
    .nm_priv = nullptr,
    .reserved = {0},
};

}  // namespace

extern "C" __attribute__((constructor)) void RegisterXopcLinkNapiModule(void) {
  napi_module_register(&g_module);
}
