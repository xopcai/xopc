# xopc release batch

The five release lanes use one reviewed source commit. npm and Electron share a version, Android and iOS share their marketing version, and HarmonyOS has its own version and build number.

## 25-minute dispatch target

Measure from the first release workflow trigger to public npm verification, publication of the GHCR manifest and GitHub downloads, and accepted submissions to TestFlight and Huawei AppTest. Prepare and verify a release candidate before the release window. Track Apple processing, Huawei review, and tester installation separately.

The [December 27 batch](https://github.com/xopcai/xopc/actions/runs/52128283462) completed dispatch in 12 minutes 56 seconds. Its [iOS preparation](https://github.com/xopcai/xopc/actions/runs/52120726126) occupied the macOS build runner for 49.2 minutes, including 16.6 minutes of simulator testing and 19.7 minutes of signed archive and export. The [npm workflow](https://github.com/xopcai/xopc/actions/runs/52128694087) waited 11.2 minutes for public registry and tarball verification. A cold release from an arbitrary commit has no 25-minute guarantee.

The December 31 `0.0.614` batch spent 14 minutes 33 seconds between the first candidate dispatch and the corrected dispatch. HarmonyOS compilation and two skill-install tests failed in the first candidate. The corrected cloud candidate finished in 16 minutes 37 seconds, while local Apple preparation took about 36 minutes from that dispatch. Local Electron waited for each application's notarization in sequence before submitting the two DMGs. [First candidate](https://github.com/xopcai/xopc/actions/runs/52926623133) · [Corrected candidate](https://github.com/xopcai/xopc/actions/runs/52928491254)

After tagging, Android published in about one minute, the local TestFlight upload took under two minutes, and npm and GHCR finished in 13 minutes. npm took about 11 minutes 30 seconds to make the verified package public after acknowledging the write. Huawei registered the signed package in under 10 seconds. Its parser was still processing after two 10-minute polling windows. [npm and GHCR](https://github.com/xopcai/xopc/actions/runs/52933586025) · [HarmonyOS submission](https://github.com/xopcai/xopc/actions/runs/52933587073) · [HarmonyOS resume](https://github.com/xopcai/xopc/actions/runs/52935264275)

## Prepare and verify

Commit the planned versions on `main`. Use `node scripts/bump-patch-version.mjs`, `pnpm run sync:browser-ext-version`, `node scripts/apps/mobile-native/bump-patch-version.mjs` and `pnpm run mobile:ios:generate` as applicable. Update HarmonyOS `versionName` and `versionCode` in `apps/mobile-harmony/AppScope/app.json5`. Commit the generated iOS project.

Run **xopc Release Candidate** on `main` with the default `lane=all`. It runs the common checks alongside the native builds. Lint, architecture rules, React Doctor, and streaming contract checks must pass before the candidate can be published. It tests the npm tarball and prepares the Electron installers, signed Android packages, iOS IPA, and HarmonyOS APP. Electron builds the shared Gateway and web assets once on Linux. Electron installers still build and verify on their target runners. The iOS job reuses successful simulator tests from main-branch iOS CI when the checked commit is an ancestor and the build inputs match. It runs the tests itself when evidence is unavailable or inputs change. The IPA and HarmonyOS APP are stored encrypted and bound to the source and version.

To allow independent retries before the other platforms finish, dispatch the platform lanes separately on the same `main` commit. The available lanes are `npm`, `electron`, `android`, `ios`, and `harmony`.

```sh
gh workflow run release-candidate.yml --ref main -f lane=ios
gh workflow run release-candidate.yml --ref main -f lane=harmony
gh workflow run release-candidate.yml --ref main -f lane=electron
```

When the source commit has been selected locally, pass `-f expected_sha="$(git rev-parse HEAD)"` on each dispatch to catch a moving `main` before builds start.

Once those lanes pass, assemble the full candidate using their run IDs. The full candidate runs the common checks and builds any platforms omitted from `imports`. It rejects a lane run from another SHA, branch, workflow or platform. Use only the full candidate's run ID with the batch command.

```sh
gh workflow run release-candidate.yml --ref main \
  -f 'imports={"ios":"12345","harmony":"12346","electron":"12347"}'
```

Wait for the successful candidate run. From a clean checkout at the candidate SHA, inspect the plan:

```sh
node scripts/release-batch.mjs --candidate RUN_ID
```

With a run ID, the dry run checks the candidate and release tags against GitHub, and verifies artifact availability before starting a new batch. Without a run ID, it prints a local plan.

## Start the batch

Run from a clean checkout with GitHub access to push release tags and dispatch workflows.

```sh
node scripts/release-batch.mjs --candidate RUN_ID --execute
```

The command verifies the candidate run and required artifacts, then pushes three immutable tags in one atomic push to start npm/GHCR, Electron, Android and iOS. It immediately dispatches HarmonyOS internal testing on its protected environment at the same SHA.

If `main` advances during preparation, confirm the desired release still consists of the original candidate. Use the flag below from that candidate checkout. The original commit must still be an ancestor of the current remote `main`. Changes to release manifests or the HarmonyOS submission workflow and scripts require a new candidate.

```sh
node scripts/release-batch.mjs --candidate RUN_ID --allow-main-advanced
node scripts/release-batch.mjs --candidate RUN_ID --allow-main-advanced --execute
```

The npm workflow downloads the tested tarball from the candidate run, checks its SHA-256 and publishes it with GitHub OIDC Trusted Publishing. It checks the public version, distribution tag, and tarball bytes after publication. Both GHCR architectures build and smoke-test in parallel and receive their official tags only after npm verification. Electron and Android publish the verified candidate assets. iOS and HarmonyOS validate the candidate artifacts and submit them to the stores. TestFlight publication uses the App Store Connect Build Uploads API from Linux.

## Read results and resume

```sh
node scripts/release-batch.mjs --candidate RUN_ID --status
node scripts/release-batch.mjs --candidate RUN_ID --status --json
node scripts/release-batch.mjs --candidate RUN_ID --status --store-status
```

The report reads candidate and release runs, queues, execution times, npm and GHCR results, and mobile receipts and IDs. The dispatch target shows elapsed time during an active batch and records whether the target was met once all five lanes succeed. Store processing may continue after an upload receipt. The optional read-only store checks use local `APP_STORE_CONNECT_API_KEY`, `APP_STORE_CONNECT_API_ISSUER`, and `APP_STORE_CONNECT_PRIVATE_KEY_BASE64` for Apple and `HUAWEI_AGC_SERVICE_ACCOUNT_JSON` or `HUAWEI_AGC_ACCESS_TOKEN` for Huawei. Without credentials the report shows the latest recorded receipt and leaves live availability unverified.

- A failed candidate can be repaired on `main` with the same planned versions before a release tag is pushed. Versions already staged under the old workflow still require a maintainer to approve them via npm 2FA.
- For a partially completed npm release, rerun the failed jobs on the same tag and candidate. The publisher rechecks whether the version is already public before uploading. The verification job still checks the public version, tag, and candidate tarball checksum. Existing Git tags stay bound to their candidate.
- Use **Re-run failed jobs** on the affected workflow. Electron skips matching remote asset digests. TestFlight reuses the same IPA and build number, and an Apple build already processing or valid is recognized. The upload job also looks up the existing Apple upload reservation for that version and build number before transferring the IPA. For an ambiguous response, wait for visibility in App Store Connect before retrying. A source fix uses the same marketing version with a higher build number where Apple requires one, via the standalone iOS workflow's `build_number` input.
- To apply an iOS upload workflow fix to an already tagged candidate, dispatch `mobile-ios-testflight.yml` on `main` with `recovery_tag=mobile-ios-v<VERSION>` and `upload=true`. The workflow resolves the candidate and source commit from the tag, then reuses the signed IPA and its build number.
- If HarmonyOS dispatch was interrupted, run the same batch command. If Huawei reports a resumable failure, add `--resume-package-id ID` and/or `--resume-version-id ID`. Keep the platform-specific workflows for version-preserving fixes that require a new source commit.

## Configuration

Configure `xopcai/xopc` and `npm-publish.yml` as an npm Trusted Publisher with direct publishing enabled. The candidate workflow only stores the test-verified tarball in GitHub Actions.

Set the repository secret `IOS_RELEASE_ARTIFACT_KEY` and the `harmony-testing` environment secret `HARMONY_RELEASE_ARTIFACT_KEY` to distinct randomly generated 32-byte values, each encoded as 64 hexadecimal characters. Keep both keys stable while a candidate using them is in flight.

For the optional Huawei tools cache, set a separate `HARMONY_TOOLS_CACHE_KEY` secret in the `harmony-testing` environment, also 32 random bytes encoded as hex. Cache restores still check the pinned Huawei SHA-256. The existing official download is the fallback for a missing key, cold cache or damaged cache.

## When macOS capacity is constrained

1. Retry a run cancelled before a runner acquired it. Use its existing candidate lane and SHA so successful artifacts remain reusable.
2. If the organization has [larger runner capacity](https://docs.github.com/en/actions/reference/runners/larger-runners), set `IOS_RELEASE_MACOS_RUNNER` to `xcode-27-xlarge` for iOS or `ELECTRON_RELEASE_MACOS_RUNNER` to `macos-26-xlarge` for Electron. Verify a single candidate lane before using it for a batch. Clear the variable to return to the standard runner.
3. Both iOS workflows use the [Xcode 27 image](https://github.com/actions/runner-images/blob/main/images/macos/xcode-27-arm64-Readme.md). The default runner is `xcode-27`. Check the pinned Xcode and simulator versions against the image before changing runners.
4. For HarmonyOS, verify the official Linux SDK and signing flow before moving candidate jobs to Ubuntu. [HarmonyOS CI setup](https://github.com/xopcai/xopc/blob/main/apps/mobile-harmony/docs/ci.md)

Use a local Apple Silicon Mac for independent builds and diagnostics. A local Mac with 15 logical cores and Xcode 26.4.1 completed an unsigned Release archive in 3 minutes 57 seconds using prebuilt native dependencies and fresh Xcode DerivedData. The GitHub build uses Xcode 27.2, and its signed archive and export include work beyond this local measurement.

In an isolated checkout with dependencies installed, `XOPC_IOS_XCFRAMEWORK=device pnpm run mobile:ios:generate` prepares device-only dependencies for an unsigned Release archive. The default local generation still supports Intel and Apple Silicon simulators. A local unsigned archive is a build check and does not qualify as a signed release candidate.

Keep the daily-use Mac off the public repository's self-hosted runner pool. Instead, use the direct local Apple build & publish mode (`--local-apple`) so no self-hosted runner is ever attached to the public repository, while cloud Actions continue building npm/GHCR, Electron Windows/Linux, Android, and HarmonyOS in ~10 minutes. [GitHub runner security](https://docs.github.com/en/actions/reference/security/secure-use) · [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)

### Hybrid local Apple release (`--local-apple`)

Run macOS Electron (x64 + arm64) and iOS TestFlight directly on a local Apple Silicon Mac while keeping all other lanes on GitHub-hosted Linux/Windows runners (zero macOS runner queue, zero public self-hosted runner exposure):

1. Verify local certificates, provisioning profiles, and `.env.local` credentials:

   ```sh
   pnpm run release:local-apple -- --check
   ```

2. Dispatch the cloud candidate without macOS/iOS **and** build/verify macOS + iOS locally in parallel from the same release commit:

   ```sh
   gh workflow run release-candidate.yml --ref main -f lane=all -f skip_apple=true -f expected_sha="$(git rev-parse HEAD)"
   pnpm run release:local-apple -- --prepare
   ```

3. Once both finish, publish the cloud lanes and directly upload the verified local macOS + iOS artifacts:

   ```sh
   node scripts/release-batch.mjs --candidate RUN_ID --local-apple --execute
   pnpm run release:local-apple -- --publish
   node scripts/release-batch.mjs --candidate RUN_ID --status
   ```

For version preparation on Apple Silicon, use `XOPC_IOS_XCFRAMEWORK=arm64 pnpm run mobile:ios:generate` to build the device and Apple Silicon simulator slices used by the local release.

`release:local-apple` prepares macOS and iOS concurrently when Electron can sign with an installed keychain identity. After the shared Electron build, each architecture packages and notarizes independently, then submits its DMG as soon as it is ready. The final updater manifest and checksums use the stapled DMGs. If Electron Builder needs to import a P12, the signing steps that share the keychain search list run serially, while DMG notarization can overlap the next package build. Local macOS and TestFlight uploads run concurrently and record their outcomes in `local-apple-receipt.json`.

Local preparation caches are under `~/.cache/xopc-release-local/`. The script strips shell HTTP proxy environment variables by default. Use `--keep-proxy` to pass them through.

### Local pre-release preflight

Before pushing a release commit or dispatching `xopc Release Candidate`, run the parallel local preflight on your Apple Silicon Mac to catch lint, architecture, type, streaming-contract, Swift style, and version-manifest issues in seconds instead of consuming GitHub macOS runner capacity:

```sh
pnpm run release:preflight
```

Use `pnpm run release:preflight -- --quick` to skip full TypeScript typechecking when iterating rapidly.

Preflight also compiles the unsigned HarmonyOS debug HAP when `hvigorw` and the app's `oh_modules` are available. Use `--harmony-native` to require that check, or `--no-harmony-native` to omit it. Set `HARMONY_TOOLS_DIR` when the command-line tools are outside `PATH`. The cloud candidate still builds, signs, and verifies the release APP.

### Watch and recover candidate runs

`Recover Release Candidate` (`.github/workflows/release-candidate-recover.yml`) runs automatically on GitHub Actions whenever `xopc Release Candidate` completes on `main` with `failure` or `cancelled`. It uses `scripts/recover-release-candidate.mjs` to issue up to two `--failed` retries when every unsuccessful job was an unassigned macOS job with zero executed steps, a GitHub runner-acquisition failure annotation, and no human cancellation annotation. Set repository variable `RELEASE_AUTO_RETRY_PAUSED=true` to pause cloud auto-recovery at any time.

For live local terminal monitoring (or manual recovery when cloud auto-retry is paused), pass the candidate run IDs from the same batch to the watcher:

```sh
node scripts/watch-release-candidate.mjs --retry IOS_RUN ELECTRON_RUN HARMONY_RUN
```

The watcher retries failed jobs on their original run, so it can keep the same candidate SHA and reuse completed work. Run one watcher per batch. Stop it with Ctrl-C when pausing recovery. Any submitted retry continues on GitHub. For an ambiguous retry response, check the run and attempt on GitHub before issuing another request.

The npm candidate can use all six test shards from a push or manual main CI run at the exact same SHA as soon as the `Test` job and all six test shards succeed (without waiting for unrelated CI jobs). If those test jobs are still running, the candidate waits up to ten minutes while npm packaging proceeds, and falls back immediately if any test shard fails or evidence is unavailable. npm public verification keeps retrying temporary registry errors and stops immediately on a package identity or checksum mismatch. The clean-package installation and startup checks always run when building a fresh npm candidate.

Electron and Android candidates use the source SHA as their concurrency key. A corrected candidate can start while the previous SHA's builds finish.

The Huawei batch waits up to 25 minutes for the registered package to parse and logs its status about once a minute. Once the package is ready, the workflow verifies its identity, binds the internal group, and submits it. If parsing times out, reuse the package ID from the receipt. The polling window avoids redispatching just to check a package that already exists. Huawei controls parsing and review times.

### Migrating HarmonyOS native builds to Linux

`mobile-harmony-ci.yml` already supports `ubuntu-latest` via repository variables `HARMONY_LINUX_TOOLS_SHA256` and `HARMONY_NATIVE_RUNNER`. To verify and switch off macOS:

1. Set repository variable `HARMONY_LINUX_TOOLS_SHA256` to the official Huawei Linux x64 CLI tools archive SHA-256.
2. Run a verification dispatch on `main`: `gh workflow run mobile-harmony-ci.yml --ref main -f release_channel=verify -f native_runner=linux -f expected_version=<AppScope versionName>`.
3. Once the Linux signed APP verification passes, set repository variable `HARMONY_NATIVE_RUNNER=linux` to move all HarmonyOS candidate and CI builds off macOS runners.
