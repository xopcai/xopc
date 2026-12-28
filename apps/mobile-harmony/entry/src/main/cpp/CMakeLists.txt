cmake_minimum_required(VERSION 3.16)
project(xopc_link_napi)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(XOPC_LINK_FFI_INCLUDE "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native/xopc-link/crates/xopc-link-mobile-ffi/include")
set(XOPC_LINK_FFI_SO "${CMAKE_CURRENT_SOURCE_DIR}/../../../libs/${OHOS_ARCH}/libxopc_link_mobile_ffi.so")

add_library(xopc_link_napi SHARED xopc_link_napi.cpp oh_voice_audio.cpp oh_aac_recorder.cpp)
target_include_directories(xopc_link_napi PRIVATE "${XOPC_LINK_FFI_INCLUDE}")
target_link_libraries(xopc_link_napi PUBLIC
  libace_napi.z.so
  libhilog_ndk.z.so
  libohaudio.so
  libnative_media_acodec.so
  libnative_media_avmuxer.so
  libnative_media_codecbase.so
  libnative_media_core.so
)

option(XOPC_LINK_ALLOW_STUB "Allow building stub N-API module when libxopc_link_mobile_ffi.so is absent" OFF)

if(EXISTS "${XOPC_LINK_FFI_SO}")
  message(STATUS "Linking xopc-link native Rust FFI: ${XOPC_LINK_FFI_SO}")
  add_library(xopc_link_mobile_ffi SHARED IMPORTED)
  # The prebuilt Rust library has no SONAME. Resolve it by filename on the device.
  set_target_properties(xopc_link_mobile_ffi PROPERTIES
    IMPORTED_LOCATION "${XOPC_LINK_FFI_SO}"
    IMPORTED_NO_SONAME TRUE
  )
  set_target_properties(xopc_link_napi PROPERTIES SKIP_BUILD_RPATH TRUE)
  target_compile_definitions(xopc_link_napi PRIVATE XOPC_LINK_FFI_LINKED=1)
  target_link_libraries(xopc_link_napi PRIVATE xopc_link_mobile_ffi)
else()
  string(TOLOWER "${CMAKE_BUILD_TYPE}" XOPC_BUILD_TYPE_LOWER)
  if((XOPC_BUILD_TYPE_LOWER STREQUAL "release" OR XOPC_BUILD_TYPE_LOWER STREQUAL "relwithdebinfo" OR XOPC_BUILD_TYPE_LOWER STREQUAL "minsizerel")
     AND NOT XOPC_LINK_ALLOW_STUB
     AND NOT "$ENV{XOPC_LINK_ALLOW_STUB}" STREQUAL "1")
    message(FATAL_ERROR
      "libxopc_link_mobile_ffi.so is missing for ${OHOS_ARCH} at ${XOPC_LINK_FFI_SO}. "
      "Run native/xopc-link/scripts/build-mobile.sh ohos first or pass -DXOPC_LINK_ALLOW_STUB=ON explicitly.")
  endif()
  message(WARNING "libxopc_link_mobile_ffi.so not found for ${OHOS_ARCH}; building stub N-API module")
endif()
