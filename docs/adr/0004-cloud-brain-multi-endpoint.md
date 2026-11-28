# ADR 0004: Cloud Brain and Multi-Endpoint Execution Architecture

Status: Accepted  
Date: 2026-11-28  
Owners: Agent, Endpoint Tools, Gateway, Desktop, Mobile, and Cloud maintainers

## Decision

xopc separates the **Agent Brain (Control Plane)** from **Execution Endpoints (Execution Plane)** across both cloud-hosted and self-hosted deployments:

1. **Unified Endpoint Abstraction**: All environments that touch filesystems, shells, browsers, GUIs, or device hardware are modeled as typed Endpoints speaking `@xopcai/endpoint-tools-protocol` (`sandbox`, `desktop`, `mobile`, `browser`, `web`, and `bridge`). There is no privileged implicit host filesystem inside the Brain runtime.
2. **Cloud Workspace Default (`kind: 'sandbox'`)**: In cloud deployments, every user receives a managed, hardware-isolated Cloud Sandbox Endpoint (`sandbox:default`) with an active/hibernated lifecycle (`wakeable`). It remains invisible to non-technical users by default and wakes on demand.
3. **Multi-Endpoint Session Orchestration**: A single conversation may orchestrate multiple Endpoints in one pipeline using a session `defaultEndpointId`, optional per-tool `endpointId` overrides, `(conversationId, endpointId)` resource leases, and explicit content-addressed `artifact://` handles backed by presigned object storage. Implicit bidirectional folder sync across Endpoints is prohibited.
4. **Cognitive vs. Execution Asset Split**: Cognitive assets needed for prompt construction (`SOUL.md`, `AGENTS.md`, `TOOLS.md`, `SKILL.md` metadata, memory, notes, tasks, and cached endpoint directory summaries) reside in the Brain's storage layer so prompt assembly never blocks on waking or reaching an Endpoint.
5. **Open-Core Repository & Dual-Mode Client Boundary**:
   - The `xopc` repository remains complete and MIT-licensed, owning the Brain core, protocol contracts, single-user SQLite/in-process local adapters (`localTransport: true`), and auditable client/companion runtimes.
   - Multi-tenant IAM, billing, distributed endpoint routing, and MicroVM sandbox pool orchestration live in a separate proprietary `xopc-cloud` repository with a strict one-way dependency on `@xopcai/*` packages.
   - A single Electron desktop distribution supports both **Cloud Companion Mode** (lightweight endpoint bridge without spawning a local Gateway subprocess) and **Standalone Local Mode**.

This ADR extends [ADR 0003](./0003-execution-environments.md): ADR 0003 continues to govern local checkouts and managed Git worktrees *within* a `desktop` or local self-hosted Endpoint, while superseding ADR 0003's earlier exclusion of remote execution.

## Context

xopc began as a local-first single-machine assistant where `GatewayService`, `AgentService`, SQLite (`src/storage/sqlite/`), and host OS tools (`node:fs`, `spawnProcess`, `node-pty`) shared one Node.js process and one local `~/.xopc` directory.

Over time, xopc introduced `@xopcai/endpoint-tools-protocol`, `EndpointToolRuntime`, `RemoteDeviceBrowserDriver`, mobile apps, a browser extension, proactive automations, and SaaS connectors. However, two structural tensions emerged when scaling toward mainstream users:

- **Pure local execution breaks continuity and 24x7 proactivity**: Closing a laptop suspends channels, scheduled automations, and mobile access, while forcing non-technical users through heavy setup.
- **Pure cloud sandbox agents are trapped in datacenter silos**: Cloud-only VMs cannot access authorized local folders, native desktop apps, corporate intranets, or logged-in personal browser sessions.

Unifying Cloud Sandboxes and personal/enterprise devices as peer Endpoints under one Brain resolves both limitations without forking the codebase between cloud and local editions.

## Architecture

```mermaid
flowchart TB
  Clients["Web / Mobile / Desktop UI / IM Channels"] --> Brain["Agent Brain (Control Plane)<br/>AgentService + Memory + Tasks + Connectors"]
  Brain --> CognitiveStore[("Cognitive & Session Store<br/>Profile / Skills / Memory / Ledger")]
  Brain --> Router["Deterministic Endpoint Router"]
  Router -->|"Zero-Endpoint Fast Path"| NativeTools["Control-Plane Native Tools<br/>Search / Connectors / Media Gen"]
  Router -->|"VPC Fast / Local In-Process"| Sandbox["Sandbox Endpoint (kind: sandbox)<br/>Wake-on-demand MicroVM"]
  Router -->|"Signed WSS + Local Enforcement"| Devices["Device & Bridge Endpoints<br/>desktop / mobile / browser / bridge"]
  Sandbox <-->|"Presigned Transfer"| Artifacts[("Artifact Store (artifact://)")]
  Devices <-->|"Presigned Transfer"| Artifacts
```

### Four-tier deterministic routing waterfall

To avoid tool-schema explosion and nondeterministic target guessing, tool routing follows four ordered tiers:

1. **P0 — Control-Plane Fast Path**: Memory, knowledge, tasks, notes, schedules, web search, SaaS connectors, and multimodal generation execute directly in the Brain without waking or contacting any Endpoint.
2. **P1 — Explicit Affinity (Fail-Closed)**: User `@device/folder` mentions, Project-bound desktop roots, active `browser_tab_binding` targets, or explicit tool `endpointId` arguments pin execution to that Endpoint. If the target is `offline`, execution fails closed into a user decision card (`wait_for_online`, `switch_to_cloud_sandbox`, or `notify_user`) and **never** silently substitutes another Endpoint.
3. **P2 — Exclusive Capability Match**: Hardware- or session-bound capabilities (`desktop.computer.control`, `mobile.location`, logged-in `browser.control`) route to the matching online Endpoint or request disambiguation via `clarify` when multiple candidates exist.
4. **P3 — Default Compute Sink**: General file processing, code execution, data analysis, Git operations, and unauthenticated headless browsing route to `sandbox:default` in cloud mode (or the in-process local Endpoint in standalone mode).

### Endpoint lifecycle and trust asymmetry

Endpoints share one protocol schema (`@xopcai/endpoint-tools-protocol` v4) but enforce distinct lifecycle and trust policies by `EndpointKind`:

| Property | `sandbox` (Cloud Managed) | `desktop` / `mobile` / `browser` / `bridge` |
|---|---|---|
| Lifecycle states | `online`, `wakeable`, `waking`, `hibernating` | `online` (`foreground` / `background`), `offline` |
| Wake authority | Actively provisioned/resumed by Sandbox Orchestrator | Passively connected by user device or customer host |
| Default confirmation | Auto-approved inside isolated MicroVM | Enforced locally via directory allowlists & user confirmation |
| Secret exposure | **Zero-Secret** (short-lived proxy token only; credentials injected at Brain egress proxy) | Local OS keychain / explicit user-scoped grants |
| Transport binding | VPC internal fast transport (or `LocalInProcessTransport`) | Public HTTPS/WSS with ECDSA P-256 request signing |

## Invariants

1. **Prompt assembly never touches Endpoints**: Bootstrapping `SOUL.md`, `AGENTS.md`, `TOOLS.md`, and `SKILL.md` reads exclusively from Brain-managed storage/cache. Endpoints push bounded workspace metadata summaries (`<= 16 KiB`) upon connection or directory change.
2. **Never silently retarget**: Disconnection or offline status of a pinned Endpoint must never cause a write, shell command, or GUI action to run on a fallback Endpoint without explicit user confirmation.
3. **Device sovereignty is enforced at the edge**: Even if instructed by an authenticated Cloud Brain, a `desktop` or `mobile` Endpoint must independently enforce its local folder allowlist, execution authority expiration, and interactive approval prompts.
4. **Zero raw secrets in cloud sandboxes**: Provider API keys and user OAuth tokens must never be written into `sandbox` environment variables or disks.
5. **Artifacts, not disk sync**: Cross-endpoint file handoff uses immutable, SHA-256-verified `artifact://` URIs via presigned object storage transfers rather than background two-way directory synchronization.
6. **Single-direction repository dependency**: `xopc-cloud` may depend on `@xopcai/*` packages from `xopc`, never the reverse. Architectural lint (`dependency-cruiser`) forbids direct `node:fs` or `node:child_process` imports inside Brain orchestration modules once migrated.

## Consequences

### Positive

- Mainstream users get zero-install onboarding, 24x7 proactive automations, and cross-device memory continuity, while retaining optional native access to their personal computers and browsers.
- Standalone self-hosted xopc executes the exact same Brain and tool contracts over `LocalInProcessTransport` with zero network overhead and no codebase fork.
- Idle cloud compute cost scales toward zero because 60%+ of conversational/connector turns stay in the Brain and idle `sandbox` MicroVMs hibernate to object storage.
- Enterprise deployments can attach private intranet `bridge` or VPC `sandbox` Endpoints without exposing internal networks to public ingress.

### Negative / Trade-offs

- Existing host-coupled tools (`read`, `grep`, `apply_patch`, `exec_command`) and bootstrap/skill loaders must be refactored behind Brain storage and Endpoint invocation interfaces.
- Multi-endpoint pipelines introduce explicit `artifact.export` / `artifact.import` steps when moving files between a user's device and a cloud sandbox.
- Operating `wakeable` MicroVM pools with sub-second snapshot resume requires dedicated orchestration infrastructure in `xopc-cloud`.
