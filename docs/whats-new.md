# What's new in xopc

Updated December 31, 2026. This milestone summary highlights major user-facing updates since November 21, through the [core v0.0.617 release](https://github.com/xopcai/xopc/releases/tag/v0.0.617) and [Android / iOS v0.0.252 mobile tags](https://github.com/xopcai/xopc/releases/tag/mobile-android-v0.0.252). HarmonyOS remains in beta / internal testing. Check your installed build and release notes for platform availability. [Mobile downloads](./mobile-app.md) · [Update xopc](./update.md) · [Compare v0.0.590…v0.0.617](https://github.com/xopcai/xopc/compare/v0.0.590...v0.0.617)

## Rust P2P-first networking, Voice SOTA v4, browser Vault protocol, and managed worktrees (late Dec 2026, `v0.0.591` – `v0.0.617`)

- **P2P-first `xopc Link` and Rust `xopc-net-core`.** Upgraded mobile networking with Rust `xopc-net-core` (weak-network QoS and low-RTT realtime protocol) and P2P-first routing with silent bootstrap and LAN direct discovery across Rust, Gateway, iOS, Android, and HarmonyOS (beta). [Mobile app](./mobile-app.md) · [Remote access](./remote-access.md)
- **Voice SOTA v4 and 4-hour streaming note recordings.** Rolled out Voice SOTA v4 across the native Rust media engine (`xopc-voice-media`), Gateway, Web, and mobile clients—adding fast-path lookup/capture tools, dual-channel spoken + card output, redesigned mobile voice call UI, and up to 4-hour streaming AAC note recordings. [Voice](./voice.md)
- **Two-tool browser safety protocol (`browser_request_input` & `browser_takeover`) + Vault.** Replaced legacy browser assistance cards across Web, Electron, iOS, Android, and HarmonyOS (beta) with structured Vault-backed credential input (`browser_request_input`) and human takeover (`browser_takeover`), alongside managed real Chrome runtime, Site Playbooks, circuit breakers, guarded screenshots, and redesigned browser settings. [Browser extension](./browser-extension.md)
- **Managed Git worktrees, Signal Feeds, and external agent parity.** Added zero-copy worktree hydration, conservative GC, and delivery UI for isolated coding runs; progressive MCP capability disclosure (`xopc_discover` / `xopc_call`) and full media/deliverable parity for external coding agents; handoff back to Ada with full summary and changed files; and push/pull **Signal Feeds** (`SignalFold` coalescing + read-only `FactScout`) alongside unified Ada worker orchestration. [External agents](./external-agents.md) · [MCP](./mcp.md)
- **Living Spaces `*.xopc.space` sharing & Remix *(preview)*, unified xopc Store, and A2UI by default.** Added hosted `*.xopc.space` sharing, collaborative sync, and 1-click Remix *(preview)* across Web and mobile; unified Skills and Connectors discovery on **xopc Store** (with BYOK/custom fallback) across desktop, web, and mobile; enabled A2UI tools by default; and redesigned settings and mobile bottom search/create docks and Automations tab. [Skills](./skills.md) · [Connectors](./connectors/index.md)
- **Hybrid Cloud + Local Companion *(preview)*, memory guardrails, and Homebrew cask.** Completed the end-to-end Hybrid Cloud + Local Companion bridge *(preview)*, 1-click Cloud auto-wake webhooks for Telegram, Slack, Feishu, and DingTalk, opt-in Compliance Profiles (off by default locally), hardened memory extraction provenance and weekly reorg, plus automated Homebrew tap cask (`brew install --cask xopcai/tap/xopc`) and CLI Node version guards. [XOPC Platform](./platform.md) · [Desktop app](./desktop-app.md)

---

## Earlier milestone: mid-Dec 2026 (`v0.0.562` – `v0.0.590`)

- **Living Spaces & Assistant Overview.** Introduced the Living Spaces platform across Gateway, Extension UI SDK, Web console, Chrome extension, Electron, and iOS, alongside an Assistant Overview for tracking active work and deliveries across desktop and mobile. [Personal AI](./personal-ai.md) · [Delegate to Ada](./task-delegation.md)
- **Overnight delegation, Work hub, and Event Center.** Added overnight delegation budgets, task outbox approvals, Home overnight briefings and delivery packs, cross-platform lid-closed keep-awake and power awareness on desktop, a unified Work hub restoring the Projects module and task external actions, and Event Center connected reviews with conversation subscriptions. [Projects, Tasks & Notes](./projects-tasks-notes.md) · [Review a Task](./task-review.md)
- **Encrypted browser vault and unified live preview.** Improved browser live preview visibility and takeover UX across surfaces, added active takeover keep-alive and an encrypted credential vault for browser logins, and unified the in-page browser overlay with shared CDP engine parity. [Browser extension](./browser-extension.md)
- **Richer chat, notes, and media.** Added follow-up steer/queue and double-`Esc` abort, message editing, sticky markdown table columns with a preview dialog, interrupted-session recovery banners with durable restart sentinels, chat schedule busy policies, context-aware `Cmd+W` desktop shortcuts, a redesigned Notes workbench with live voice note recording and transcription, and requested duration support for music generation. [Chat and sessions](./session.md) · [Images and generated media](./image-multimodal.md)
- **Broader MCP exposure and mobile resilience.** Expanded xopc MCP tools for external agents with calendar tools, knowledge write tools, and A2UI / chat preview / MCP Apps capabilities. Mobile clients gained QR code pairing from local images, Storage Settings and cache management, network handoff recovery with offline chat queueing and resumable file uploads, bottom-tab swipe-up unread clearing, and Android in-app update reminders. [MCP setup and Gateway access](./mcp.md) · [Mobile app](./mobile-app.md)
- **Removal: Computer Use.** The experimental Computer Use feature was removed across runtime, desktop, web, and mobile (`v0.0.580`).

---

## Earlier milestone: late Nov – Dec 11, 2026 (`v0.0.487` – `v0.0.561`)

### Live browser and human takeover

- **Native built-in browser and unified live takeover.** Desktop now defaults to an Electron native built-in browser (`WebContentsView`) alongside Chrome extension previews. Watch browser work live in chat, review sensitive input prompts, and hand control back and forth between yourself and the Agent with clear takeover cues across desktop, web, iOS, Android, and HarmonyOS (over H.264 WebRTC). [Browser extension](./browser-extension.md)
- **Next-generation browser engine.** Added delta page observation, visual grounding (`visual_read` / zoom), drag-and-drop and download tracking, Site Playbooks, named browser profiles, stateful sandboxed `run_script` / `query_dom`, and MCP exposure of `browser_use` for external agents.
- **Cross-platform screenshot capture suite.** Desktop adds a cross-platform screenshot capture tool for quick visual Q&A.

### Embedded P2P connectivity (`xopc Link`) and mobile experience

- **Built-in Iroh P2P transport (`xopc Link`).** Gateway, desktop, web, iOS, Android, and HarmonyOS now support embedded peer-to-peer connectivity with Happy Eyeballs route racing, automatic recovery watchdogs, and seamless switching alongside Tailscale and direct LAN routes. [Remote access](./remote-access.md)
- **Richer mobile clients.** Added unified push notifications for iOS and Android, HTTP Range & `xopc Link` media streaming in chat, bottom-tab and redesigned sidebar session hierarchy, global Notes with draft recovery, conversation pinning, swipe navigation, OAuth callback relay, and a Composer Palette. [Mobile app](./mobile-app.md)

### Rich UI (A2UI v1.0), MCP Apps, and approvals

- **Interactive A2UI v1.0 cards.** Agents can emit and update structured interactive cards (`XopcChart`, forms, and action cards) with idempotent action receipts and realtime sync across connected clients.
- **Sandboxed MCP Apps & Gateway MCP upgrades.** Added SEP-1865 `SandboxedFrameHost` / `AppBridge` support for `_meta.ui` MCP Apps, improved large-scale MCP tool discovery, flexible MCP auth headers, OAuth 2.1, and a dedicated MCP Server settings page. [MCP setup and Gateway access](./mcp.md)
- **Cross-platform action approvals.** High-impact tool actions can prompt for structured approval across desktop, web, and mobile clients, with automation safety modes mapped directly to session interaction policies.

### Agents, runtimes, workspaces, and channels

- **External agent runtimes.** Run external coding/agent runtimes—including **Codex**, **Claude Code**, and **Antigravity**—through an extensible runtime adapter with onboarding, configuration, and MCP bridge support. [Agents](./routing-system.md)
- **Side Chat, async subagents & faster cancellation.** Open a parallel Side Chat without interrupting the main thread, run background/parallel subagents via the async handle registry (`wait_async`), and cancel active runs much faster across native and external agents. [Chat and sessions](./session.md)
- **Calendar, Agent Store, Local Apps & WeCom.** Added a unified Calendar workspace with recurrence and agent CRUD, Agent Store browsing, Local Apps catalog and records store, discussion audio recording/voice notes, Google AI Ultra OAuth (`pi` 1.9.0), and **WeCom** channel support alongside upgraded Slack, Telegram, and Weixin integrations. [Channels](./channels/index.md) · [WeCom](./channels/wecom.md)

### Removals and upgrade notes

- **Phone Use removed.** The experimental Phone Use feature was removed across runtime, Gateway, desktop, web, mobile, and documentation.
- **Upgrading from November (`v0.0.487` or earlier).** Update both the Gateway/desktop app and any paired mobile clients so `xopc Link`, A2UI cards, and takeover protocols stay aligned. Verify your model call and channel connections after upgrading. [GitHub Releases](https://github.com/xopcai/xopc/releases) · [Upgrade and recovery](./update.md)

---

## Earlier milestone: October – November 20, 2026 (`v0.0.419` – `v0.0.487`)

- **Ada and task delivery.** Proactive Task drafts from repeated requests, unified Task cards with automatic or manual acceptance checks, mid-run steering, and next-message reply suggestions. [Delegate to Ada](./task-delegation.md) · [Review a Task](./task-review.md)
- **Projects, Library, and workbooks.** Project previews and scoped automations, Library file versioning, editable workbooks with cell-range discussion and Excel export, and web note outlines with conflict recovery. [Work with files and projects](./workspace-guide.md)
- **Generated media and channels.** In-chat music and video draft generation with persistent web playback, Slack and Discord channel bots, and Device connections visibility. [Images and generated media](./image-multimodal.md) · [Slack](./channels/slack.md) · [Discord](./channels/discord.md)
