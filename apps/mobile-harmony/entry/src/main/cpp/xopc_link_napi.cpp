#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "napi/native_api.h"

#ifdef XOPC_LINK_FFI_LINKED
#include "xopc_link_ffi.h"
#endif

namespace {

constexpr const char* kDefaultRuntimeKey = "default";

std::mutex g_mutex;

#ifdef XOPC_LINK_FFI_LINKED
std::unordered_map<std::string, std::shared_ptr<XopcLinkHandle>> g_handles;
uint64_t g_close_generation = 0;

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
  std::vector<std::shared_ptr<XopcLinkHandle>> handles;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};
#endif

std::string NormalizeRuntimeKey(const std::string& key) {
  return key.empty() ? std::string(kDefaultRuntimeKey) : key;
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

napi_value NapiIsAvailable(napi_env env, napi_callback_info /*info*/) {
  napi_value result = nullptr;
#ifdef XOPC_LINK_FFI_LINKED
  napi_get_boolean(env, true, &result);
#else
  napi_get_boolean(env, false, &result);
#endif
  return result;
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
      job->handles.reserve(g_handles.size());
      for (auto& entry : g_handles) {
        if (entry.second != nullptr) {
          job->handles.push_back(std::move(entry.second));
        }
      }
      g_handles.clear();
    } else {
      auto it = g_handles.find(rawKey);
      if (it != g_handles.end()) {
        if (it->second != nullptr) {
          job->handles.push_back(std::move(it->second));
        }
        g_handles.erase(it);
      }
    }
  }
  if (job->handles.empty()) {
    napi_resolve_deferred(env, deferred, MakeUndefined(env));
    return promise;
  }
  job->deferred = deferred;
  const auto execute = [](napi_env, void* data) {
    auto* work = static_cast<CloseWork*>(data);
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

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
      {"isAvailable", nullptr, NapiIsAvailable, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"start", nullptr, NapiStart, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"ensurePeerProxy", nullptr, NapiEnsurePeerProxy, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"notifyNetworkChanged", nullptr, NapiNotifyNetworkChanged, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"peerPath", nullptr, NapiPeerPath, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"generateSecretKeyHex", nullptr, NapiGenerateSecretKeyHex, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"close", nullptr, NapiClose, nullptr, nullptr, nullptr, napi_default, nullptr},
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
