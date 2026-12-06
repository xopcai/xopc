# xopc release batch

The five release lanes use one reviewed source commit. npm and Electron share a version, Android and iOS share their marketing version, and HarmonyOS has its own version and build number.

## Prepare and verify

Commit the planned versions on `main`. Use `node scripts/bump-patch-version.mjs`, `pnpm run sync:browser-ext-version`, `node scripts/apps/mobile-native/bump-patch-version.mjs` and `pnpm run mobile:ios:generate` as applicable. Update HarmonyOS `versionName` and `versionCode` in `apps/mobile-harmony/AppScope/app.json5`. Commit the generated iOS project.

Run **xopc Release Candidate** on `main`. This runs the full checks, builds the Electron installers, archives and verifies the signed IPA, and builds and verifies the signed HarmonyOS APP. The mobile candidates are stored encrypted and are bound to their source and version. The verified npm tarball is staged through Trusted Publishing while the other candidate jobs are still running. The run publishes a stage ID and does not approve npm, create GitHub Releases, or upload to TestFlight or AppTest.

Wait for the successful candidate run and for npm to finish scanning its staged package. From a clean checkout at the candidate SHA, inspect the plan:

```sh
node scripts/release-batch.mjs --candidate RUN_ID
```

The default command reads local metadata. It does not create refs, dispatch workflows, or approve an npm stage.

## Approve and start the batch

Run from an interactive terminal with a GitHub session and an npm maintainer login using npm CLI 11.15 or later.

```sh
node scripts/release-batch.mjs --candidate RUN_ID --execute
```

The command verifies the candidate, its artifacts, and the stage metadata and tarball bytes. It then prompts for npm's one 2FA approval. After approval it pushes three immutable tags in one atomic push, starting npm/GHCR, Electron, Android and iOS. It immediately dispatches HarmonyOS internal testing on its protected environment at the same SHA.

npm verifies the approved tarball and distribution tag against the candidate bytes. Both GHCR architectures build and smoke-test in parallel and receive their official tags only after npm verification. Electron publishes the candidate installers. Android builds and verifies its signed APK and AAB. iOS and HarmonyOS validate the candidate artifacts and submit them to the stores.

## Read results and resume

```sh
node scripts/release-batch.mjs --candidate RUN_ID --status
node scripts/release-batch.mjs --candidate RUN_ID --status --json
node scripts/release-batch.mjs --candidate RUN_ID --status --store-status
```

The report reads candidate and release runs, queues, execution times, npm and GHCR results, and mobile receipts and IDs. Its batch duration starts with the first release workflow trigger and ends when all five Actions lanes have succeeded. Store processing may continue after an upload receipt. The optional read-only store checks use local `APP_STORE_CONNECT_API_KEY`, `APP_STORE_CONNECT_API_ISSUER`, and `APP_STORE_CONNECT_PRIVATE_KEY_BASE64` for Apple and `HUAWEI_AGC_SERVICE_ACCOUNT_JSON` or `HUAWEI_AGC_ACCESS_TOKEN` for Huawei. Without credentials the report shows the latest recorded receipt and leaves live availability unverified.

- A failed candidate can be repaired on `main` with the same planned versions before any approval. If npm already staged different bytes for that version, inspect and reject the old stage as an npm maintainer first. If staging succeeded before its receipt was recorded, supply the existing ID as `resume_npm_stage_id` on the candidate workflow. The release command still verifies the stage metadata and bytes before approval.
- If a batch stops after npm approval, rerun the same command after the exact tarball becomes publicly verifiable. The existing approved package is recognized without a second approval. Existing tags are checked against the candidate and never moved.
- Use **Re-run failed jobs** on the affected workflow. Electron skips matching remote asset digests. TestFlight reuses the same IPA and build number, and an Apple build already processing or valid is recognized. For an ambiguous response, wait for visibility in App Store Connect before retrying. A source fix uses the same marketing version with a higher build number where Apple requires one, via the standalone iOS workflow's `build_number` input.
- If HarmonyOS dispatch was interrupted, run the same batch command. If Huawei reports a resumable failure, add `--resume-package-id ID` and/or `--resume-version-id ID`. Keep the platform-specific workflows for version-preserving fixes that require a new source commit.

## Configuration

Register `release-candidate.yml` as an npm Trusted Publisher for staging. Keep a separate configuration for any legacy direct-publish workflow still in use.

Set the repository secret `IOS_RELEASE_ARTIFACT_KEY` and the `harmony-testing` environment secret `HARMONY_RELEASE_ARTIFACT_KEY` to distinct randomly generated 32-byte values, each encoded as 64 hexadecimal characters. Keep both keys stable while a candidate using them is in flight.

For the optional Huawei tools cache, set a separate `HARMONY_TOOLS_CACHE_KEY` secret in the `harmony-testing` environment, also 32 random bytes encoded as hex. Cache restores still check the pinned Huawei SHA-256. The existing official download is the fallback for a missing key, cold cache or damaged cache.
