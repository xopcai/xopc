# xopc Android (native)

This is the standalone Kotlin/Jetpack Compose Android client and the only supported Android implementation.

Status: **in progress**. The five top-level destinations, QR-first signed Gateway pairing and Keystore credentials, realtime Assistant/Conversations data path, local-first drafts, streaming run UI, and several Progress journeys are implemented. Progress includes Task and Project basics plus automation list/detail/run, create/edit/delete, run controls and timeline. Notes has an authenticated list/search/filter/paging/detail path, multi-draft encrypted local text capture, existing-note revision/conflict handling, debounced text autosync with in-flight edit reconciliation, a versioned More menu for pin/archive/tags and confirmed deletion, version-history preview with confirmed restoration into an encrypted draft, and 24-hour note-link sharing with reachability, copy and Android Sharesheet. Share preview/management, rich authoring, voice and files remain open. The current implementation and remaining parity gaps are tracked in [the native parity plan](../../docs/design/technical/mobile-android-native-parity.md); a compiled app is not a full HarmonyOS parity claim. Connected Gateway mutation E2E and visual acceptance still remain open.

The primary five-tab dock uses the HarmonyOS compact rounded hierarchy and brand mark, with light/dark resources. Switching tabs retains saveable local UI state. The Assistant Action panel has a reduced-motion-aware enter/exit transition. This is a partial visual alignment, not a connected-state acceptance.

## Build

The Android 26+ adaptive launcher icon uses the same fixed light artwork as the HarmonyOS app icon, generated with `pnpm assets:brand --target=android`, with a monochrome themed-icon layer. Its artwork and background do not change with system dark mode. Android 12+ uses the platform splash screen; Android 8–11 uses a matching window background. Both splash screens select the HarmonyOS light/dark launch mark and surface colors. The older Android Studio starter icon assets remain in the source tree but are not selected on the supported API range.

Open `apps/mobile-android` in Android Studio, or run `./gradlew :app:assembleDebug` in this directory. The application ID is `ai.xopc.xopc`; minimum Android API is 26. No secrets or local SDK path should be committed.

Release APK and AAB builds require the existing Production Android keystore through Gradle properties `XOPC_UPLOAD_STORE_FILE`, `XOPC_UPLOAD_STORE_PASSWORD`, `XOPC_UPLOAD_KEY_ALIAS`, and `XOPC_UPLOAD_KEY_PASSWORD` (or their `ORG_GRADLE_PROJECT_` environment equivalents). Missing signing inputs fail release builds rather than producing an unsigned artifact. Version codes must increase for each subsequent release. Users upgrading from the retired client may need to pair again because no local app-data migration is implemented.

GitHub Actions runs native debug build and unit tests on changes to this app. A `mobile-android-v*` tag builds the Production APK and AAB and the Beta APK using the existing Production signing certificate. After verifying the packages and certificate, the workflow uploads separate Production and Beta Actions artifacts and publishes all three files with a shared `SHA256SUMS` on the tag's GitHub Release. The Beta download is `xopc-android-beta.apk`. Manual workflow runs build artifacts without publishing a release. The workflow reuses the existing `ANDROID_PRODUCTION_*` secrets. It does not upload to Google Play. iOS releases independently through the native SwiftUI TestFlight workflow.

Run `./gradlew :app:testDebugUnitTest :app:connectedDebugAndroidTest` with an Android emulator for protocol, Keystore, Gateway-session and UI tests. The authenticated client requires a Gateway mobile pairing link from a configured HTTPS route; it never connects to plain HTTP.

Use `XOPC_Android_Test_API_35` for instrumented tests and `Pixel_7_API_35` for the live paired-Gateway journey. Both AVDs use the locally installed API 35 image. Although test preferences and Keystore aliases are isolated, the earlier combined instrumentation/reinstall sequence on one AVD returned the app to the unpaired screen. A later APK update on the separate live AVD, without instrumentation, preserved both the Gateway credential and selected conversation. Keep the two AVDs separate for future validation.

## Parity contract

The current HarmonyOS app under `apps/mobile-harmony` is the behavior and information-architecture reference. Gateway APIs are authoritative for data and protocol behavior. See [native parity plan](../../docs/design/technical/mobile-android-native-parity.md) for the complete scope and acceptance gates. A compiled shell is not a parity claim.
