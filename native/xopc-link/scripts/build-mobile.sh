#!/usr/bin/env bash
# Cross-compilation build helper for xopc-link mobile native libraries:
#   - iOS:           XopcLinkFFI.xcframework (arm64 device + arm64/x86_64 simulator)
#   - Android:       libxopc_link_mobile_ffi.so (arm64-v8a + armeabi-v7a + x86_64)
#   - HarmonyOS NEXT: libxopc_link_mobile_ffi.so (aarch64-unknown-linux-ohos)
set -euo pipefail
shopt -s nullglob

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export CMAKE_POLICY_VERSION_MINIMUM="${CMAKE_POLICY_VERSION_MINIMUM:-3.5}"
HEADER="$ROOT_DIR/crates/xopc-link-mobile-ffi/include/xopc_link_ffi.h"
DEFAULT_OUT_DIR="$ROOT_DIR/dist-mobile"
OUT_DIR="${OUT_DIR:-$DEFAULT_OUT_DIR}"
ANDROID_API_LEVEL="${ANDROID_API_LEVEL:-26}"
TARGET_PLATFORM="all"
SYNC_HARMONY=0

for arg in "$@"; do
  case "$arg" in
    --sync-harmony)
      SYNC_HARMONY=1
      ;;
    ios|android|ohos|all)
      TARGET_PLATFORM="$arg"
      ;;
    *)
      echo "Usage: $0 [ios|android|ohos|all] [--sync-harmony]" >&2
      exit 1
      ;;
  esac
done

require_executable() {
  local bin="$1"
  if [[ ! -x "$bin" ]]; then
    echo "ERROR: required toolchain binary not found or not executable: $bin" >&2
    exit 1
  fi
}

mkdir -p "$OUT_DIR"

build_ios() {
  export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-17.0}"
  local mode="${XOPC_IOS_XCFRAMEWORK:-universal}"
  if [[ "${XOPC_IOS_SIMULATOR_ONLY:-0}" == 1 ]]; then mode=simulator; fi
  local targets
  case "$mode" in
    universal) targets=(aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios) ;;
    arm64) targets=(aarch64-apple-ios aarch64-apple-ios-sim) ;;
    device) targets=(aarch64-apple-ios) ;;
    simulator) targets=(aarch64-apple-ios-sim) ;;
    *) echo "Invalid XOPC_IOS_XCFRAMEWORK: $mode" >&2; return 1 ;;
  esac
  echo "==> Building iOS XCFramework (${targets[*]})..."
  local target
  rustup target add "${targets[@]}" >/dev/null
  for target in "${targets[@]}"; do
    cargo build --locked --manifest-path "$ROOT_DIR/Cargo.toml" --release -p xopc-link-mobile-ffi --target "$target"
  done

  local headers_dir="$OUT_DIR/ios-headers"
  rm -rf "$headers_dir" "$OUT_DIR/XopcLinkFFI.xcframework"
  mkdir -p "$headers_dir"
  cp "$HEADER" "$headers_dir/xopc_link_ffi.h"
  cat > "$headers_dir/module.modulemap" <<'MODULEMAP'
module XopcLinkFFI {
    header "xopc_link_ffi.h"
    export *
}
MODULEMAP

  local simulator_lib="$ROOT_DIR/target/aarch64-apple-ios-sim/release/libxopc_link_mobile_ffi.a"
  local libraries=()
  if [[ "$mode" == universal ]]; then
    # XCFrameworks require one library per platform variant.
    mkdir -p "$OUT_DIR/ios-simulator"
    xcrun lipo -create "$simulator_lib" \
      "$ROOT_DIR/target/x86_64-apple-ios/release/libxopc_link_mobile_ffi.a" \
      -output "$OUT_DIR/ios-simulator/libxopc_link_mobile_ffi.a"
    simulator_lib="$OUT_DIR/ios-simulator/libxopc_link_mobile_ffi.a"
    xcrun lipo "$simulator_lib" -verify_arch arm64
    xcrun lipo "$simulator_lib" -verify_arch x86_64
  fi
  if [[ "$mode" != device ]]; then
    libraries+=(-library "$simulator_lib" -headers "$headers_dir")
  fi
  if [[ "$mode" != simulator ]]; then
    libraries+=(-library "$ROOT_DIR/target/aarch64-apple-ios/release/libxopc_link_mobile_ffi.a" -headers "$headers_dir")
  fi
  xcodebuild -create-xcframework \
    "${libraries[@]}" \
    -output "$OUT_DIR/XopcLinkFFI.xcframework"
  echo "OK: $OUT_DIR/XopcLinkFFI.xcframework"
}

build_android() {
  echo "==> Building Android JNI libraries (API level ${ANDROID_API_LEVEL})..."
  : "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to the Android NDK directory}"
  local toolchains=("$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin)
  if [[ ${#toolchains[@]} -eq 0 || ! -d "${toolchains[0]}" ]]; then
    echo "ERROR: Android NDK LLVM toolchain bin directory not found under $ANDROID_NDK_HOME" >&2
    exit 1
  fi
  local toolchain="${toolchains[0]}"
  local ar_bin="$toolchain/llvm-ar"
  local ranlib_bin="$toolchain/llvm-ranlib"
  local strip_bin="$toolchain/llvm-strip"
  require_executable "$ar_bin"
  require_executable "$ranlib_bin"
  require_executable "$strip_bin"

  local cmake_toolchain
  mkdir -p "$OUT_DIR"
  cmake_toolchain="$(cd "$OUT_DIR" && pwd)/android-cmake-toolchain.cmake"
  cat > "$cmake_toolchain" <<'CMAKE'
set(ANDROID_ABI "$ENV{XOPC_ANDROID_ABI}")
set(ANDROID_PLATFORM "android-$ENV{XOPC_ANDROID_API_LEVEL}")
include("$ENV{ANDROID_NDK_HOME}/build/cmake/android.toolchain.cmake")
CMAKE

  local target abi cc rust_env cc_bin cxx_bin
  rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android >/dev/null
  while read -r target abi cc; do
    cc_bin="$toolchain/${cc}${ANDROID_API_LEVEL}-clang"
    cxx_bin="$toolchain/${cc}${ANDROID_API_LEVEL}-clang++"
    require_executable "$cc_bin"
    require_executable "$cxx_bin"
    rust_env="$(printf '%s' "$target" | tr '[:lower:]-' '[:upper:]_')"

    local -a env_args=(
      "CC_${target//-/_}=$cc_bin"
      "CXX_${target//-/_}=$cxx_bin"
      "AR_${target//-/_}=$ar_bin"
      "RANLIB_${target//-/_}=$ranlib_bin"
      "CMAKE_TOOLCHAIN_FILE_${target//-/_}=$cmake_toolchain"
      "XOPC_ANDROID_ABI=$abi"
      "XOPC_ANDROID_API_LEVEL=$ANDROID_API_LEVEL"
      "CARGO_TARGET_${rust_env}_LINKER=$cc_bin"
    )
    # 16 KiB ELF page alignment applies to 64-bit Android ABIs (arm64-v8a, x86_64).
    if [[ "$target" == aarch64-* || "$target" == x86_64-* ]]; then
      env_args+=("CARGO_TARGET_${rust_env}_RUSTFLAGS=-C link-arg=-Wl,-z,max-page-size=16384")
    fi

    env "${env_args[@]}" \
      cargo build --locked --manifest-path "$ROOT_DIR/Cargo.toml" --release -p xopc-link-mobile-ffi --target "$target"
    mkdir -p "$OUT_DIR/android-jniLibs/$abi"
    "$strip_bin" --strip-unneeded -o "$OUT_DIR/android-jniLibs/$abi/libxopc_link_mobile_ffi.so" \
      "$ROOT_DIR/target/$target/release/libxopc_link_mobile_ffi.so"
  done <<'ANDROID_TARGETS'
aarch64-linux-android arm64-v8a aarch64-linux-android
armv7-linux-androideabi armeabi-v7a armv7a-linux-androideabi
x86_64-linux-android x86_64 x86_64-linux-android
ANDROID_TARGETS
  echo "OK: $OUT_DIR/android-jniLibs"
}

build_ohos() {
  echo "==> Building HarmonyOS NEXT library (aarch64-unknown-linux-ohos)..."
  : "${OHOS_NDK_HOME:?Set OHOS_NDK_HOME to DevEco Studio HarmonyOS native NDK path}"
  local toolchain_dir="$OHOS_NDK_HOME/llvm/bin"
  if [[ ! -d "$toolchain_dir" ]]; then
    echo "ERROR: HarmonyOS NDK LLVM toolchain bin directory not found: $toolchain_dir" >&2
    exit 1
  fi
  local cc_bin="$toolchain_dir/aarch64-unknown-linux-ohos-clang"
  local cxx_bin="$toolchain_dir/aarch64-unknown-linux-ohos-clang++"
  local ar_bin="$toolchain_dir/llvm-ar"
  local ranlib_bin="$toolchain_dir/llvm-ranlib"
  local strip_bin="$toolchain_dir/llvm-strip"
  require_executable "$cc_bin"
  require_executable "$cxx_bin"
  require_executable "$ar_bin"
  require_executable "$ranlib_bin"
  require_executable "$strip_bin"

  rustup target add aarch64-unknown-linux-ohos >/dev/null
  CC_aarch64_unknown_linux_ohos="$cc_bin" \
  CXX_aarch64_unknown_linux_ohos="$cxx_bin" \
  AR_aarch64_unknown_linux_ohos="$ar_bin" \
  RANLIB_aarch64_unknown_linux_ohos="$ranlib_bin" \
  CARGO_TARGET_AARCH64_UNKNOWN_LINUX_OHOS_LINKER="$cc_bin" \
    cargo build --locked --manifest-path "$ROOT_DIR/Cargo.toml" --release -p xopc-link-mobile-ffi --target aarch64-unknown-linux-ohos
  mkdir -p "$OUT_DIR/ohos/arm64-v8a"
  local built_so="$ROOT_DIR/target/aarch64-unknown-linux-ohos/release/libxopc_link_mobile_ffi.so"
  "$strip_bin" --strip-unneeded -o "$OUT_DIR/ohos/arm64-v8a/libxopc_link_mobile_ffi.so" "$built_so"
  cp "$HEADER" "$OUT_DIR/ohos/xopc_link_ffi.h"

  if [[ "$SYNC_HARMONY" -eq 1 || "$OUT_DIR" == "$DEFAULT_OUT_DIR" ]]; then
    local harmony_libs="$ROOT_DIR/../../apps/mobile-harmony/entry/libs/arm64-v8a"
    if [[ -d "$ROOT_DIR/../../apps/mobile-harmony/entry" ]]; then
      mkdir -p "$harmony_libs"
      cp "$OUT_DIR/ohos/arm64-v8a/libxopc_link_mobile_ffi.so" "$harmony_libs/"
    fi
  fi
  echo "OK: $OUT_DIR/ohos/arm64-v8a/libxopc_link_mobile_ffi.so"
}

case "$TARGET_PLATFORM" in
  ios) build_ios ;;
  android) build_android ;;
  ohos) build_ohos ;;
  all)
    build_ios
    build_android
    build_ohos
    ;;
esac
