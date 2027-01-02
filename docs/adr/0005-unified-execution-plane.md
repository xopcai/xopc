# ADR 0005: Unified Distributed Execution Plane (Hybrid Companion v2)

Status: Accepted
Date: 2027-01-02
Owners: Agent, Endpoint Tools, Gateway, Desktop, Web, and Mobile maintainers

## Context

[ADR 0004](./0004-cloud-brain-multi-endpoint.md) unified Cloud Sandboxes and personal devices under `@xopcai/endpoint-tools-protocol`. In practice, early Hybrid Companion integrations accumulated several structural weaknesses:

1. **Non-deterministic device routing**: `companion_project_*` and `companion_coding_*` tools resolved devices via fuzzy display-name substring matching and silently fell back to `desktops[0]`, risking silent misrouting across multiple computers.
2. **Long-running execution coupled to chat turns**: Coding jobs relied on in-tool polling loops inside `AgentTool.execute` while Desktop stored active job state only in memory (`Map`), breaking recovery across disconnects, mobile backgrounding, and desktop restarts.
3. **Split device state**: Cloud Cell stitched live `EndpointRegistry` entries with short-TTL Edge hint headers without a single unified domain view.
4. **Enforceable safety gaps**: Worktree isolation could silently fall back to mutating the primary checkout if `git worktree add` failed, and cancelling a job reported `cancelled` immediately before confirming process termination.

## Decision

Evolve `@xopcai/endpoint-tools-protocol` and `src/endpoint-tools/` directly (rather than building a parallel `companion` subsystem) into XOPC's **Unified Distributed Execution Plane** shared across Cloud Sandbox, Desktop Companion, Browser Companion, Mobile, and Standalone local mode.

### 1. Five Unified Core Domain Objects

Defined once in `@xopcai/endpoint-tools-protocol` (`execution-plane.ts`):

| Object | Responsibility |
|---|---|
| `ExecutionDevice` | Which device/endpoint (`sandbox`, `desktop`, `mobile`, `browser`, `bridge`, `web`), its live lifecycle (`online`, `standby`, `waking`, `paused`, `screen_locked`, `offline`), unattended policy, coding agents, browser relay status, and authorized workspaces |
| `ExecutionWorkspace` | Authorized workspace/project root on a device (`workspaceId`, `label`, `tier`, `allowCodingAgent`, `isolateWorktree`, `gitBranch`) |
| `ExecutionCapability` | Typed capability scope (`read`, `edit`, `exec`, `coding_agent`, `browser`, `worktree_delivery`) |
| `ExecutionJob` | Persistent, turn-independent execution unit with one shared job ID, event cursors, cancel receipt, and optional coding `delivery` sub-state |
| `ExecutionApproval` | Scoped, expiring, cryptographically verifiable approval grant bound to `(deviceId, workspaceId, actionKind, argsHash)` |

### 2. Five-Tier Deterministic Execution Router

`ExecutionRouter` (`src/endpoint-tools/execution-router.ts`) resolves every execution target deterministically; LLMs describe task intent and never guess devices:

1. **Explicit request target** (`deviceId` / `endpointId` and/or `workspaceId`).
2. **Session-bound execution target** (`EndpointTaskTargetService` storing both `endpointId` and optional `workspaceId`/`workspaceLabel`).
3. **Unique workspace match** across available devices when a specific workspace/project is named without ambiguity.
4. **Sole eligible execution environment** when exactly one online/standby device satisfies the required capability.
5. **Cloud Sandbox default** — strictly for `portable: true` tasks, never for local-repo tasks.

Ambiguous matches fail with `AMBIGUOUS_TARGET` plus candidate metadata for explicit user selection. `standby` devices return a wakeable outcome (`DEVICE_STANDBY`), whereas `offline`, `paused`, and `screen_locked` (`locked_block`) devices fail closed immediately.

### 3. Persistent Job Lifecycle & Separate Delivery Sub-State

Generic `ExecutionJob` state machine:

```text
created
  -> awaiting_approval <-> running
  -> cancelling
  -> succeeded | failed | cancelled | unknown
```

- **Source of truth**: Desktop persists job state (`<jobId>.state.json` + `<jobId>.jsonl`) locally as the process fact source; Gateway/Cell persists `ExecutionJob` in `DurableState` (`execution.jobs`) as the control-plane aggregate view and publishes a content-free invalidation. Clients fetch job data through authenticated REST. Global topics never carry job details.
- **Reconciliation**: Reconnecting endpoints reconcile active jobs by monotonic `remoteNextSeq` so missed events are replayed idempotently.
- **Delivery sub-state**: Worktree diff/merge/keep/discard lives on `job.delivery` (`none | ready_for_review | merged | branch_kept | discarded`) rather than polluting non-coding jobs.

### 4. Dual-Enforcement Security & Four Hard Invariants

1. **No silent misrouting**: Explicit or pinned devices that are offline, paused, or screen-locked NEVER fall back to another local device.
2. **No silent isolation failure**: When worktree isolation is required (`isolateWorktree !== false`), `git worktree add` failure aborts immediately with `WORKTREE_ISOLATION_FAILED` instead of falling back to the primary working tree.
3. **No forged approvals**: Execution requires a verifiable user approval record bound to the exact arguments hash and endpoint secret; desktop enforces directory tiers and approval signatures locally at the edge.
4. **Confirmed stop receipts**: Stopping a job enters `cancelling` until the desktop runner confirms process termination (`cancelReceipt.confirmed === true`); if the device disconnects while cancelling, the job transitions to `unknown` (`cancelPending: true`) until reconciled.

### Implementation boundaries

- The prompt and the router share one device snapshot. The live mount list determines project access. A job stays bound to the desktop principal across endpoint rotations.
- The job list omits event history. Details return events once in `job.events`. The optional `afterSeq` cursor is inclusive. Only a successful job may be merged. Failed or cancelled worktrees may be kept or explicitly discarded.

- Gateway creates a coding job before dispatch. A background monitor reconciles by device principal and event cursor. The monitor never restarts a process. A desktop restart without exit evidence leaves the job unknown.
- Model tools may start, inspect and request cancellation. Coding approvals and worktree delivery require an explicit authenticated user action and a short-lived, per-connection signature verified by the desktop. Project command approvals use the existing conversation clarification card.
- Commands remain synchronous with job tracking. Browser requests use deterministic endpoint selection. Web refreshes on invalidation, while native clients poll active jobs. Control requires owner, trusted proxy or Gateway administrator access.

### 5. Protocol Version Gate

`/api/endpoint-tools/compatibility` publishes `executionPlane: { version, minVersion, capabilities, control }` so Web, Desktop, and Mobile clients (which ship asynchronously across app stores) can enforce an explicit upgrade gate without maintaining dual legacy protocol branches.
