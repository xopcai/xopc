#!/usr/bin/env bash
# Cross-compilation build helper for xopc-link mobile native libraries:
#   - iOS:           XopcLinkFFI.xcframework (aarch64-apple-ios + aarch64-apple-ios-sim)
#   - Android:       libxopc_link_mobile_ffi.so (arm64-v8a + armeabi-v7a)
#   - HarmonyOS NEXT: libxopc_link_mobile_ffi.so (aarch64-unknown-linux-ohos)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HEADER="$ROOT_DIR/crates/xopc-link-mobile-ffi/include/xopc_link_ffi.h"
OUT_DIR="${OUT_DIR:-$ROOT_DIR/dist-mobile}"
TARGET_PLATFORM="${1:-all}"

mkdir -p "$OUT_DIR"

build_ios() {
  echo "==> Building iOS XCFramework (aarch64-apple-ios + aarch64-apple-ios-sim)..."
  rustup target add aarch64-apple-ios aarch64-apple-ios-sim >/dev/null
  cargo build --manifest-path "$ROOT_DIR/Cargo.toml" --release -p xopc-link-mobile-ffi --target aarch64-apple-ios
  cargo build --manifest-path "$ROOT_DIR/Cargo.toml" --release -p xopc-link-mobile-ffi --target aarch64-apple-ios-sim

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

  xcodebuild -create-xcframework \
    -library "$ROOT_DIR/target/aarch64-apple-ios/release/libxopc_link_mobile_ffi.a" -headers "$headers_dir" \
    -library "$ROOT_DIR/target/aarch64-apple-ios-sim/release/libxopc_link_mobile_ffi.a" -headers "$headers_dir" \
    -output "$OUT_DIR/XopcLinkFFI.xcframework"
  echo "OK: $OUT_DIR/XopcLinkFFI.xcframework"
}

build_android() {
  echo "==> Building Android JNI libraries (arm64-v8a + armeabi-v7a)..."
  command -v cargo-ndk >/dev/null || { echo "Install cargo-ndk: cargo install cargo-ndk" >&2; exit 1; }
  rustup target add aarch64-linux-android armv7-linux-androideabi >/dev/null
  cargo ndk -t arm64-v8a -t armeabi-v7a \
    -o "$OUT_DIR/android-jniLibs" \
    build --manifest-path "$ROOT_DIR/Cargo.toml" --release -p xopc-link-mobile-ffi
  echo "OK: $OUT_DIR/android-jniLibs"
}

build_ohos() {
  echo "==> Building HarmonyOS NEXT library (aarch64-unknown-linux-ohos)..."
  : "${OHOS_NDK_HOME:?Set OHOS_NDK_HOME to DevEco Studio HarmonyOS native NDK path}"
  rustup target add aarch64-unknown-linux-ohos >/dev/null
  local cc_bin="$OHOS_NDK_HOME/llvm/bin/aarch64-unknown-linux-ohos-clang"
  CC_aarch64_unknown_linux_ohos="$cc_bin" \
  CARGO_TARGET_AARCH64_UNKNOWN_LINUX_OHOS_LINKER="$cc_bin" \
    cargo build --manifest-path "$ROOT_DIR/Cargo.toml" --release -p xopc-link-mobile-ffi --target aarch64-unknown-linux-ohos
  mkdir -p "$OUT_DIR/ohos/arm64-v8a"
  cp "$ROOT_DIR/target/aarch64-unknown-linux-ohos/release/libxopc_link_mobile_ffi.so" "$OUT_DIR/ohos/arm64-v8a/"
  cp "$HEADER" "$OUT_DIR/ohos/xopc_link_ffi.h"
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
  *)
    echo "Usage: $0 [ios|android|ohos|all]" >&2
    exit 1
    ;;
esac
