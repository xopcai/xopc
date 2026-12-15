# Device capability federation implementation record

Updated 2026-11-05. This record distinguishes implemented behavior from remaining release gates. The complete P0–P7 plan is **not yet finished**.

## P0 — Contracts and baseline

Implemented: distinct Device principal, Provider local ID, connection epoch, catalog revision, exact contract digest, task execution reference and invocation identity. Raw MCP names remain reversible in Provider namespaces. Descriptions are untrusted data. Baseline protocol/client and deferred discovery suites passed before changes.

Review: an online device is neither an admitted Provider nor a ready resource. Source-device reads and selected execution targets have separate semantics. An absent actor never becomes an owner. Reconnect cannot silently change an execution target.

## P1 — Protocol, catalog and SDK

Implemented: Endpoint v3 only; `endpoint.tools.v3` is required by both peers before a device registers. Dynamic catalog replacement and readiness state with monotonic revision/sequence and TTL. The outer Realtime version remains v2. Atomic validation precedes store publication; exact digest admission precedes executable registration. Simultaneous connections cannot publish the same stable Provider. Offline claims persist in existing namespaced SQLite storage; online state does not persist. SDK supports Provider registration, withdrawal, catalog byte/tool limits and state updates.

Review corrections: lowered catalog budget to 128 KiB to fit the outer 256 KiB transport envelope; bounded schema depth/nodes and disallowed external references/regex; isolated schema compiler namespaces; retained native contracts while deleting the old parser/facade paths. Fresh databases use v270. Complete installed upgrade chain remains supported, with a regression covering principal and FK-dependent settings preservation.

Verified: protocol/client/realtime packages (64 tests before the final added cases; endpoint subset now 31); schema upgrade suite 80 tests, including every supported v202–v269 start and consolidated v217 baselines. Real HTTP + WS publication, approval, execution and withdrawal passed.

Review of catalog synchronization: the Gateway acknowledges the exact revision or returns a bounded rejection code. The SDK gates readiness and invocation on the current acknowledged revision and resends a complete snapshot on reconnect. Stale acknowledgements cannot activate a newer revision. The Bridge logs rejections without logging manifest contents. Remaining: production rollout matrix with older installed application binaries. Older Endpoint versions deliberately fail rather than downgrade.

## P2 — Actors, admission and grants

Implemented: accepted HTTP/command input identity is associated with the actual queued input/run, not the latest message. Current device scope/session revocation is rechecked. Provider admission API is owner/admin only and pins the complete digest. Existing single-call location consent was generalized to admitted Provider tools, with exact argument digest, connection and tool revision, expiry and one-use reservation. Device credentials cannot enumerate other Provider catalogs. Target selection itself never grants cross-device access.

Review corrections: removed selected-target-as-permission behavior; unrecorded channel/automation inputs fail closed for cross-device use. Existing native Desktop authority and per-call local confirmation remain enforced. Provider mutations require local confirmation.

Verified: actor queue isolation, unknown-run denial, precise grants/revoke/expiry/reconnect, Provider admission/revision rejection, and owner-selected execution through authenticated HTTP/WS.

Implemented and verified: owner-only Bridge enrollment issues scoped credentials. Signed HTTP/WS, access refresh, denied management access and owner-token-free reconnect pass on the real listener. Owner-only delegation endpoints persist an exact channel account, chat, sender and optional thread, or an exact automation definition, with a Provider digest, argument digest, expiry and explicit target. Run authority pins the connection and rechecks the grant at discovery and dispatch. Real HTTP/WS tests cover unauthorized device credentials, ordinary bus messages without verified ingress, wrong arguments, revocation during a run, old queued automation runs and changed automation actions. Delegation management is exposed through authenticated APIs.

## P3 — Discovery and task targets

Implemented: deferred `device_use` discover/select/release; bounded accessible candidates and fresh opaque references; existing `tool_search` dynamically registers admitted tools and hides withdrawn declarations within a turn. Selected targets pin principal, connection epoch, actor and transcript. Active Browser resources prevent target replacement/release until confirmed stop.

Removed: binding-service, binding repository runtime/export, old binding API and consumers. Historical SQL assets/data remain for supported upgrades and are never read for execution.

Review corrections: owner generic-tool resolution now also respects a selected target; offline/expired selections remain unavailable instead of falling back. API targets require an existing UUID conversation and have independent lazy-bundle routing. Reads about the message source remain source-bound.

Verified: two real MCP child processes connected as Alpha/Beta via WS; authenticated owner approval, generic discovery, Alpha selection and execution; resource-busy switch denial; Alpha disconnect with Beta still online yields no tool fallback. Same-turn dynamic discovery/revocation and existing Browser unit suites pass.

The chat header displays and can explicitly change the execution target. Browser extension input no longer automatically overwrites it. The persisted target becomes unavailable after Gateway restart or device reconnect until explicitly reselected; active GUI calls recheck actor and connection before each action. Remaining: richer step/resource handles for simultaneous device contexts.

## P4 — Hosts and clients

Implemented: shared TypeScript Provider SDK; dedicated Bridge kind; hardware sensors use Provider admission rather than hardcoded desktop tools; Node device host lifecycle and CLI `device-host --host-config`; local confirmation callback and invocation-scoped uploads. Android/iOS/Harmony native Endpoint envelopes use v3; native built-in capability schemas remain protected.

Review corrections: removed hardcoded desktop sensor descriptor/policy/projection path. Device identity file is private and stable. Gateway MCP config/credentials are not loaded into the device adapter. Basic SDK quarantines unsettled work across reconnect and does not immediately acknowledge cancellation before its execution promise settles.

Verified: Android `:app:compileDebugKotlin` through the gradle-run wrapper passed. Question: “Does Android :app:compileDebugKotlin pass after the Endpoint protocol version update?” Answer: yes (one SDK XML tooling warning). After handshake enforcement, question: “Does Android :app:compileDebugKotlin pass with Endpoint v3 handshake enforcement?” Answer: yes. Both wrapper finishes removed only their owned logs. iOS Simulator build succeeded using isolated derived data. Harmony realtime protocol tests: 7 passed. Electron host tests: 16 passed. Root/Electron and Web typechecks passed at the recorded checkpoints.

Android, iOS and Harmony now publish a generated native app-readiness Provider. Each publishes state only after the catalog acknowledgement, reports foreground readiness and verifies foreground again on dispatch. Existing source-bound personal tools retain their explicit contracts. The generated catalog check passed. Harmony realtime lifecycle tests include unacknowledged, foreground and background invocations. Harmony's full host-only suite passed with 844 mobile tests, 46 Gateway tests and root typechecking. The Harmony debug HAP and iOS Simulator build succeeded. Android managed Gradle question “Does :app:compileDebugKotlin pass with mobile Provider catalog and readiness?” passed without warnings. Managed Gradle also passed “Does :app:compileDebugKotlin pass with per-message Endpoint v3 validation?” without warnings. Both wrapper finishes removed only their owned logs. Physical-device permission, lock-screen and lifecycle matrix remains open.

## P5 — Device-local MCP

Implemented: installed MCP SDK client with stdio/Streamable HTTP, paginated discovery, notification refresh, instructions, explicit policy allowlist, optional structured output, text/images/embedded resources/resource links, scoped read helper, progress/cancellation and invocation-attributed local form elicitation callback. HTTPS/loopback transport rules, bounded pagination and resource URI path boundaries are enforced. Gateway pi-owned MCP lifecycle remains unchanged.

Review corrections: no annotation-driven authorization, batch-read eligibility or automatic retries. Unsupported content/protocol features fail explicitly. CLI advertises no elicitation callback it cannot service. Writes are locally confirmed. Schema/name budgets are shared with the Gateway contract.

Verified: real Streamable HTTP SDK server and stdio MCP subprocess both passed discovery, approval, execution and result delivery through the authenticated Gateway and signed device WebSocket. The stdio adapter also refreshes descriptions, denies uninstalled tools, enforces resource URI boundaries and withdraws on close. The separate 181-test regression covered direct Gateway MCP, OAuth configuration, existing connectors, queued input, Browser, and Electron connection paths. CLI help loads successfully.

Gateway-routed MCP form input is an opt-in Provider feature. An authenticated chat answer returns to the original invocation and request ID. Scope and schema checks reject wrong users, invalid answers and duplicate submissions. A real stdio MCP fixture passed acceptance, decline and timeout. The timeout case also caught a late reply that incorrectly withdrew a healthy catalog. Transport errors and catalog refresh failures withdraw a Provider, while late RPC replies stay isolated to the invocation. Gateway restart can recover a form while the same device process still holds its original invocation. A disconnected device process or a lost terminal result can leave mutations with uncertain effects in the operation ledger. OAuth orchestration, sampling, roots, MCP Tasks, URL forms and interoperability beyond the installed SDK are outside the supported surface.

## P6 — Reliability and artifacts

Implemented: device writes reuse existing durable external-operation ledger with manual recovery and exact request/contract identity. Uncertain mutation dispatches, disconnects, timeouts, cancellation without durable stop evidence and invalid post-dispatch results report OUTCOME_UNKNOWN. They are not replayed automatically. Shared host retains unsettled local execution admission across reconnect. Invocation-scoped file upload validates grant path, expiry, byte budget and origin; audit UI labels unknown outcomes. Existing Desktop reliable operation receipts remain dedicated and protected.

Review: basic MCP cancellation acknowledges local promise settlement only; it cannot prove rollback or external hardware stop. The Bridge advertises durable operation receipts on its MCP providers and records the operation identity before invoking a mutation. It fsyncs a result digest before reporting success and does not store the result payload. An owner can query evidence from the same provider after reconnect. Evidence does not rewrite the Gateway's operation status or replay the call. A pending native resource cannot be freed by merely changing the selected device.


Additional fault E2E: a real MCP process committed one counted write, then disconnected before its response. The Gateway reported OUTCOME_UNKNOWN, preserved the device target, and rejected a replay of the same operation after a signed reconnect and explicit reselection. The write count stayed at one. An MCP image also traversed the authenticated, invocation-scoped HTTP upload and model projection.

Additional receipt E2E: a normal journaled write completed through the Gateway. In a separate call the Gateway dropped the receipt-bearing response after the host had persisted it, leaving the Gateway status unknown. After reconnect with the same identity, the authenticated status route returned the device's succeeded receipt with its result digest. The external write count did not increase during reconciliation.

Cross-device artifact grants now bind a completed file in the current transcript to the selected receiving connection, Provider digest and tool. A one-use signed download verifies length and checksum on the receiver. The chat header exposes owner authorization and a request to copy into the chat. Real HTTP/WS E2E with two MCP devices verifies source checksum at the recipient, direct file access denial, replay denial and explicit revocation. The original phone-to-Mac hardware pairing scenario remains open.

Pre-dispatch device readiness waits use the existing clarification and session-input queues. E2E closes the listener and database and restarts both. An open wait survives, and an already queued answer reopens when its old connection is unavailable. After the owner selects the same device again, the persisted objective resumes through one authenticated dispatch. A waiting MCP form can reattach after Gateway restart using the exact invocation ID, request ID, device principal, Provider digest, transcript and owner run. The original MCP process and deadline must still be live. Recovery is scoped to owner invocations without transient file grants and requires a durable Provider receipt for writes. The Gateway persists the form checkpoint without persisting its answer and does not restart the original model turn. The chat displays the recovered result after terminal validation. A journal receipt does not provide exactly-once execution for physical hardware.

Provider tools can declare a common resource ID. The Gateway and host deny concurrent access to that resource even through different tool names. The host releases the lock only after the local operation settles. Independent resources can continue. Physical resource fencing after a host process crash remains adapter-specific.

## P7 — Hardening and release

Implemented: catalog/schema/name/description/tool/page/media budgets; TTL and stale-connection rejection; generic hardware and arbitrary-named MCP samples; lazy route positive/negative tests and authenticated network coverage; client/compiler/type validation; source and admission isolation checks.

Measured local scale on Apple M5 Pro / Node 26.12.1: 30 devices, 1,500 tools, 80 synthetic queries (40 English, 40 Chinese). Search p50 48.6 ms, p95 51.4 ms; per-catalog update p95 8.6 ms. Exact device/tool Recall@8 was 40/40 in each language on this fixture. Initial prompt had zero device tools; searches loaded at most eight. Retained heap delta after forced GC was 8.3 MB (sampled peak delta 168.7 MB). This is an in-process benchmark, not a remote network latency or general-language accuracy claim. Reproduce with `XOPC_LOG_LEVEL=fatal node --expose-gc --import tsx scripts/benchmark-device-federation.mts`.

Earlier focused regression: 300 core tests, 249 package/client tests, 159 route/security/storage tests, plus the real HTTP/WS/MCP and GUI E2E. After receipt and catalog acknowledgement changes, 226 endpoint/protocol/routing tests and 148 additional discovery/GUI/upgrade tests passed. Root/Electron and Web typechecks, Web lint and `git diff --check` passed. Fresh v270 schema no longer creates the retired binding table; v269 upgrade preserves installed binding rows and dependent identities.

Verified packaging: Node build and Electron Gateway bundle succeeded; v270 SQL assets are copied into both runtime layouts. Packaged Node Gateway smoke passed real REST/WS, native deferred discovery/call, Codemode reads, audit and reconnect/removed-source behavior with a deterministic model fixture.

Provider traffic now has a per-connection message budget. `gateway.deviceProvidersEnabled` withdraws dynamic tools and invalidates pending contracts while retaining identities and admissions. The real HTTP/WS fixture verifies disable and re-enable. Latest 30 × 50 benchmark on Apple M5 Pro and Node 26.12.1 observed search p50 48.7 ms and p95 53.2 ms, catalog update p95 14.3 ms and event-loop delay p95 54.7 ms. Synthetic Recall@8 and first-hit accuracy were 100% in both languages after preserving exact identifiers within the search shortlist. The initial prompt contained zero device tools and the search loaded at most eight.

The preceding targeted regression passed 384 tests, and the packaged Gateway smoke passed 19 assertions over 20 fixture model requests. The restart and fault regression passed 152 tests, with an additional case verifying cancellation of the original form when the target is revoked before reconnect. A local packaged Gateway rehearsal disabled dynamic Providers, cold-started while disabled and re-enabled the flag. The signed device identity and exact admission survived on the same isolated database. Reproduce it with `pnpm run build:node` and `pnpm exec tsx scripts/verify-device-provider-rollback.mts`.

Fault tests cover rejection before dispatch, disconnect after receipt, loss after the device effect and failure of the Gateway SQLite commit. The reattached write fixture recorded one action before the form and one after the answer, including result-loss and commit-failure cases. The endpoint audit retained one invocation ID. Local inventories for Android, HarmonyOS and iOS returned no connected phone, so phone-to-Mac transfer, lock-screen and native permission revocation remain open. Broader overload testing, deployment-environment rollout and a representative bilingual retrieval corpus also remain open.

Android API 35 emulator E2E passed on the local Mac. An isolated, read-only AVD paired with an isolated Gateway through a temporary TLS loopback proxy. The native Android file picker uploaded a 31-byte fixture through the signed endpoint upload route. The owner issued a transfer grant, and the Mac device host called its local MCP checksum tool. The source, Gateway upload and Mac result matched SHA-256 `017386dbdea6b40c979a5072b309b3bbd0a3d974c3c273cbd248da3711c7dcd1`. The separate Gateway E2E also passed its unauthorized-read, revoke and replay checks.

With Android reporting secure keyguard, the app rejected the foreground tool immediately. After state refresh, Gateway reported background and refused dispatch. Dismissing keyguard and returning to the app restored the same readiness call. After Android camera permission changed from granted to revoked, a fresh camera invocation prompted for OS permission. Denying it returned `PERMISSION_DENIED` through Gateway. Three additional native instrumentation tests passed. Managed Gradle question “Do Android foreground recovery and Gateway security tests pass on the API 35 emulator?” passed with one SDK XML version warning. Wrapper finish removed its owned logs. This evidence covers the Android emulator and local Mac receiver. The physical-device matrix remains open.
