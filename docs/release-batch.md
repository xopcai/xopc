# xopc release batch

The five release lanes use one reviewed source commit. npm and Electron share a version, Android and iOS share their marketing version, and HarmonyOS has its own version and build number.

## Prepare and verify

Commit the planned versions on `main`. Use `node scripts/bump-patch-version.mjs`, `pnpm run sync:browser-ext-version`, `node scripts/apps/mobile-native/bump-patch-version.mjs` and `pnpm run mobile:ios:generate` as applicable. Update HarmonyOS `versionName` and `versionCode` in `apps/mobile-harmony/AppScope/app.json5`. Commit the generated iOS project.

Run **xopc Release Candidate** on `main` with the default `lane=all`. It runs the common checks before starting native Apple and Huawei builds. It tests the npm tarball and prepares the Electron installers, signed Android packages, iOS IPA, and HarmonyOS APP. Electron builds the shared Gateway and web assets once on Linux. Electron installers still build and verify on their target runners. The iOS job reuses successful simulator tests from main-branch iOS CI when the checked commit is an ancestor and the build inputs match. It runs the tests itself when evidence is unavailable or inputs change. The IPA and HarmonyOS APP are stored encrypted and bound to the source and version.

To allow independent retries before the other platforms finish, dispatch the platform lanes separately on the same `main` commit. The available lanes are `npm`, `electron`, `android`, `ios`, and `harmony`.

```sh
gh workflow run release-candidate.yml --ref main -f lane=ios
gh workflow run release-candidate.yml --ref main -f lane=harmony
gh workflow run release-candidate.yml --ref main -f lane=electron
```

Once those lanes pass, assemble the full candidate using their run IDs. The full candidate runs the common checks and builds any platforms omitted from `imports`. It rejects a lane run from another SHA, branch, workflow or platform. Use only the full candidate's run ID with the batch command.

```sh
gh workflow run release-candidate.yml --ref main \
  -f 'imports={"ios":"12345","harmony":"12346","electron":"12347"}'
```

Wait for the successful candidate run. From a clean checkout at the candidate SHA, inspect the plan:

```sh
node scripts/release-batch.mjs --candidate RUN_ID
```

The default command reads local metadata and prints the plan.

## Start the batch

Run from a clean checkout with GitHub access to push release tags and dispatch workflows.

```sh
node scripts/release-batch.mjs --candidate RUN_ID --execute
```

The command verifies the candidate run and required artifacts, then pushes three immutable tags in one atomic push to start npm/GHCR, Electron, Android and iOS. It immediately dispatches HarmonyOS internal testing on its protected environment at the same SHA.

The npm workflow downloads the tested tarball from the candidate run, checks its SHA-256 and publishes it with GitHub OIDC Trusted Publishing. It checks the public version, distribution tag, and tarball bytes after publication. Both GHCR architectures build and smoke-test in parallel and receive their official tags only after npm verification. Electron and Android publish the verified candidate assets. iOS and HarmonyOS validate the candidate artifacts and submit them to the stores. TestFlight publication uses the App Store Connect Build Uploads API from Linux.

## Read results and resume

```sh
node scripts/release-batch.mjs --candidate RUN_ID --status
node scripts/release-batch.mjs --candidate RUN_ID --status --json
node scripts/release-batch.mjs --candidate RUN_ID --status --store-status
```

The report reads candidate and release runs, queues, execution times, npm and GHCR results, and mobile receipts and IDs. Its batch duration starts with the first release workflow trigger and ends when all five Actions lanes have succeeded. Store processing may continue after an upload receipt. The optional read-only store checks use local `APP_STORE_CONNECT_API_KEY`, `APP_STORE_CONNECT_API_ISSUER`, and `APP_STORE_CONNECT_PRIVATE_KEY_BASE64` for Apple and `HUAWEI_AGC_SERVICE_ACCOUNT_JSON` or `HUAWEI_AGC_ACCESS_TOKEN` for Huawei. Without credentials the report shows the latest recorded receipt and leaves live availability unverified.

- A failed candidate can be repaired on `main` with the same planned versions before a release tag is pushed. Versions already staged under the old workflow still require a maintainer to approve them via npm 2FA.
- For a partially completed npm release, rerun the failed jobs on the same tag and candidate. The publisher rechecks whether the version is already public before uploading. The verification job still checks the public version, tag, and candidate tarball checksum. Existing Git tags stay bound to their candidate.
- Use **Re-run failed jobs** on the affected workflow. Electron skips matching remote asset digests. TestFlight reuses the same IPA and build number, and an Apple build already processing or valid is recognized. The upload job also looks up the existing Apple upload reservation for that version and build number before transferring the IPA. For an ambiguous response, wait for visibility in App Store Connect before retrying. A source fix uses the same marketing version with a higher build number where Apple requires one, via the standalone iOS workflow's `build_number` input.
- To apply an iOS upload workflow fix to an already tagged candidate, dispatch `mobile-ios-testflight.yml` on `main` with `recovery_tag=mobile-ios-v<VERSION>` and `upload=true`. The workflow resolves the candidate and source commit from the tag, then reuses the signed IPA and its build number.
- If HarmonyOS dispatch was interrupted, run the same batch command. If Huawei reports a resumable failure, add `--resume-package-id ID` and/or `--resume-version-id ID`. Keep the platform-specific workflows for version-preserving fixes that require a new source commit.

## Configuration

Configure `xopcai/xopc` and `npm-publish.yml` as an npm Trusted Publisher with direct publishing enabled. The candidate workflow only stores the test-verified tarball in GitHub Actions.

Set the repository secret `IOS_RELEASE_ARTIFACT_KEY` and the `harmony-testing` environment secret `HARMONY_RELEASE_ARTIFACT_KEY` to distinct randomly generated 32-byte values, each encoded as 64 hexadecimal characters. Keep both keys stable while a candidate using them is in flight.

For the optional Huawei tools cache, set a separate `HARMONY_TOOLS_CACHE_KEY` secret in the `harmony-testing` environment, also 32 random bytes encoded as hex. Cache restores still check the pinned Huawei SHA-256. The existing official download is the fallback for a missing key, cold cache or damaged cache.
