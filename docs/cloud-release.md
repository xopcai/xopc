# Cloud Web and Cell releases

The [Cloud Web and Cell Release workflow](../.github/workflows/cloud-cell-image.yml) builds the Cloud Edge Web bundle and the Cloud Cell image from the same `main` commit. It runs automatically for Gateway, Web, shared package, and build input changes when production deployment is enabled. A manual run with `deploy` cleared builds and tests the candidate pair.

Relevant pull requests into `main` run the Cell persistence and disaster-recovery test in CI. To run that test by itself, run `gh workflow run ci.yml --ref main -f cloud_smoke_only=true`.

The workflow runs the existing Cell persistence smoke test and sends a message to Ada through Chromium using the candidate Web and Cell. Before promoting the candidate, it repeats the browser smoke with the current Web and candidate Cell, then the candidate Web and current Cell. Each smoke requires a successful realtime ticket, a message accepted with an endpoint claim, and a completed Ada reply. The preflight uses isolated data and controlled model responses.

Cloud Edge discovers the promoted `latest` digest and rolls out Cells through its existing policy. The workflow switches Cloud Edge's Web directory and checks the public HTML and entry script against the same Web artifact on both the first browser load and refresh. With a dedicated Ada canary configured, it also upgrades that Cell, checks its reported build commit, and runs the browser smoke against its real model. Existing browser tabs and active Cells can remain on earlier builds during the rollout. Use additive protocol changes with a transition period. Remove old behavior in a later release once it is out of use.

Production promotions are serialized. A candidate must still belong to `main` and descend from the recorded deployed Cell revision when one is available. A newer commit can enter the queue while a verified candidate finishes deploying.

## Enable production releases

Configure the `cloud-production` GitHub Actions environment with deployment restricted to `main`. Set the repository variable `XOPC_CLOUD_RELEASE_ENABLED` to `true` once the entries below are ready and any runs of the previous image-only workflow have finished.

| Name | Type | Purpose |
| --- | --- | --- |
| `XOPC_CLOUD_WEB_SSH_TARGET` | Environment variable | Deploy identity in `user@hostname` form |
| `XOPC_CLOUD_WEB_SSH_KEY` | Environment secret | Dedicated SSH identity restricted to the production release commands |
| `XOPC_CLOUD_WEB_KNOWN_HOSTS` | Environment secret | Verified host key for the SSH deployment target |
| `XOPC_ADA_SMOKE_WORKSPACE_ID` | Optional environment variable | Workspace ID of a dedicated Cloud test account |
| `XOPC_ADA_SMOKE_STORAGE_STATE` | Optional environment secret | Playwright storage state JSON containing only the dedicated account's `app.xopc.ai` authentication state |

For authenticated production Ada E2E, configure both Ada settings. The test account needs Cloud access, a provisioned Cell with a volume, a configured Ada, and enough credits to send a short message. Keep its workspace free of user data and rotate the browser authentication state before it expires. Use an environment secret for storage state and omit browser recordings and state files from workflow artifacts.

Cloud Edge must use `/var/www/xopc-cloud-web` as its Web directory and track `ghcr.io/xopcai/xopc-cloud-cell:latest`. On the Linux Web host, install `scripts/cloud-release-web.py` as `/usr/local/libexec/xopc-cloud-release.py` with root ownership. Create `/var/www/.xopc-cloud-web-releases` with mode `0700` on the same filesystem as the Web root. Set `/etc/xopc/cloud-release-canary-workspace` to the dedicated workspace ID with mode `0600`. Authorize the dedicated public key with the options `restrict,command="/usr/bin/python3 -I /usr/local/libexec/xopc-cloud-release.py ssh"`. The host reads its existing Cloud Edge control token locally and restricts Cell mutations to that workspace. The Web stage retains existing assets for older open pages and keeps rollback directories outside the public Web root.

## Recover a failed rollout

A mixed-version smoke failure stops the release before `latest` changes. Fix the protocol to support both combinations and rerun from `main`. If the production smoke fails after the Web switch, the workflow restores the previous Web directory, which already passed against the candidate Cell. The image remains promoted because a Cell can migrate stored data on startup. Inspect the failed job and the canary before an image rollback or subsequent release.
