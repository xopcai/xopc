# Cloud Cell State Persistence & Cold-Volume Recovery Contract

> **Scope**: `xopc` (`Dockerfile.cloud-cell`, `src/gateway/cloud-cell/cloud-cell-state-sync.ts`, `src/gateway/cloud-cell/cloud-cell-control.ts`) ↔ `xopc-cloud` Control Plane (Fly.io + Tigris/S3)

## Overview

In Fly.io Cloud Cell deployments, local NVMe Volumes are host-bound and billed continuously by provisioned capacity even while a Machine is hibernated. To prevent single-host data loss and unlock cold-volume reclamation without changing Local-First single-machine behavior:

- **SQLite (`xopc.db`)** is replicated continuously to Tigris/S3 by **Litestream** (`cells/<tenantId>/xopc.db`).
- **All other durable state files** (`xopc.json`, `skills/`, `skills.json`, `skills-lock.json`, `plugins/`, `plugin-*`, `extensions/` excluding `node_modules`, `local-apps/`, `credentials/`, `pi/`, `agents/`, `memory/`, `workspace/`) are snapshotted to Tigris/S3 by **Restic** (`cells-state/<tenantId>/`) with per-tenant AES-256 encryption, zstd compression, and content-defined chunking.
- **Local mode** (`XOPC_CLOUD_CELL !== 'true'`) is completely unaffected and keeps zero external dependencies.

## Environment Variable Contract (`xopc-cloud` → Cloud Cell)

| Variable | Required | Default / Fallback | Notes |
| --- | --- | --- | --- |
| `XOPC_STATE_SYNC_PASSWORD` | Yes (to enable) | — | **Unique per-tenant ≥32-byte random secret** generated and stored by `xopc-cloud` (KMS/encrypted DB). Never reuse across tenants. |
| `XOPC_STATE_SYNC_ENABLED` | No | `true` when password + bucket exist | Set `false` as an emergency kill switch. |
| `XOPC_STATE_SYNC_S3_BUCKET` | No | `LITESTREAM_S3_BUCKET` | Shares the Tigris backup bucket by default. |
| `XOPC_STATE_SYNC_S3_ENDPOINT` | No | `LITESTREAM_S3_ENDPOINT` | Automatically allowed in L4 `nftables` egress lock if distinct from `LITESTREAM_S3_ENDPOINT`. |
| `XOPC_STATE_SYNC_S3_REGION` | No | `LITESTREAM_S3_REGION` or `auto` | S3 region. |
| `XOPC_STATE_SYNC_S3_PREFIX` | No | `cells-state` | Repo URI: `s3:<endpoint>/<bucket>/<prefix>/<tenantId>`. |
| `XOPC_STATE_SYNC_ACCESS_KEY_ID` / `SECRET_ACCESS_KEY` | No | `LITESTREAM_*` / `AWS_*` | Prefer tenant-prefix-scoped Tigris credentials. |
| `XOPC_STATE_SYNC_DEBOUNCE_MS` | No | `15000` | Debounce window after skill/plugin/extension/config mutations. |
| `XOPC_STATE_SYNC_INTERVAL_MS` | No | `600000` | Periodic safety-net sync interval (10 min). |
| `XOPC_STATE_SYNC_RETENTION_LAST` / `DAILY` | No | `10` / `7` | Retention policy for automatic 24h `restic forget --prune`. |
| `XOPC_CLOUD_FRESH_TENANT` | No | `false` | Set `true` **only** when the control plane guarantees a brand-new tenant with zero prior snapshots. Skips synchronous entrypoint Restic/Litestream restore and lets `CloudStateSyncService` initialize the Restic repository asynchronously after Gateway readiness. |

All `RESTIC_*` and `XOPC_STATE_SYNC_*` variables are stripped from Agent tool subprocess environments in `src/agent/sandbox/sanitize-env-vars.ts`.

## Internal Control Plane Endpoints (`:18799`)

### `POST /internal/quiesce`
Executes in strict order:
1. Reject new traffic and drain in-flight HTTP requests.
2. Close managed browser sessions (`onBeforeQuiesce`).
3. Flush SQLite WAL (`PRAGMA wal_checkpoint(TRUNCATE)`).
4. Force a final `restic backup` (`reason:quiesce`) if state sync is enabled.

Response payload additions:
```json
{
  "ok": true,
  "quiesced": true,
  "drained": true,
  "walCheckpointed": true,
  "stateSyncEnabled": true,
  "filesSynced": true,
  "lastSnapshotId": "a1b2c3d4",
  "nextWakeAtMs": null
}
```

### `POST /internal/sync`
- `{ "action": "backup", "reason": "operator", "timeoutMs": 60000 }` — triggers an immediate forced `restic backup`.
- `{ "action": "prune", "timeoutMs": 120000 }` — triggers `restic forget --prune` on demand.

### `GET /internal/diagnostics`
Exposes `stateSync` (`enabled`, `inProgress`, `dirty`, `lastAttemptAtMs`, `lastSuccessAtMs`, `lastDurationMs`, `lastSnapshotId`, `lastPruneAtMs`, `consecutiveFailures`, `lastError`).

## Control Plane (`xopc-cloud`) Lifecycle Playbook

1. **Tenant provisioning**: Generate a per-tenant `XOPC_STATE_SYNC_PASSWORD` and inject it alongside `LITESTREAM_*` when creating the Fly Machine.
2. **Hibernation gating**: Only mark `last_full_backup_at` after `/internal/quiesce` returns `quiesced === true && walCheckpointed === true && (filesSynced === true || !stateSyncEnabled)`.
3. **Cold-volume reclamation (cost optimization)**: For tenants continuously hibernated beyond the inactivity window (e.g., 7–14 days) with `last_full_backup_at >= last_activity_at`, destroy both the Fly Machine and Fly Volume and mark the tenant `archived_cold`.
4. **Cold wake & host failover**: Provision a fresh Machine + empty Volume in any healthy region/host with the same `LITESTREAM_*` and `XOPC_STATE_SYNC_*` secrets. `cloud-cell-entrypoint.sh` restores `xopc.db` via Litestream and state files via single-pass Restic **in parallel** (failing closed on network/auth errors to prevent empty-volume clobber), then `ExtensionLoader` defers non-bundled extension `node_modules` self-healing past `/internal/readiness` so startup stays fast.

## Local Smoke Verification

```bash
docker build -f Dockerfile.cloud-cell -t xopc-cloud-cell:local .
XOPC_CLOUD_CELL_IMAGE=xopc-cloud-cell:local ./scripts/cloud-cell-persistence-smoke.sh
```
