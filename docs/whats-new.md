# What's new in xopc

Updated December 11, 2026. This milestone summary highlights major user-facing updates since November 21, through the [core v0.0.561 release](https://github.com/xopcai/xopc/releases/tag/v0.0.561) and [Android / iOS v0.0.197 mobile tags](https://github.com/xopcai/xopc/releases/tag/mobile-android-v0.0.197). HarmonyOS remains in internal testing. Check your installed build and release notes for platform availability. [Mobile downloads](./mobile-app.md) · [Update xopc](./update.md) · [Compare v0.0.487…v0.0.561](https://github.com/xopcai/xopc/compare/v0.0.487...v0.0.561)

## Live browser, Computer Use, and human takeover (late Nov – Dec 2026)

- **Native built-in browser and unified live takeover.** Desktop now defaults to an Electron native built-in browser (`WebContentsView`) alongside Chrome extension previews. Watch browser work live in chat, review sensitive input prompts, and hand control back and forth between yourself and the Agent with clear takeover cues across desktop, web, iOS, Android, and HarmonyOS (over H.264 WebRTC). [Browser extension](./browser-extension.md)
- **Next-generation browser engine.** Added delta page observation, visual grounding (`visual_read` / zoom), drag-and-drop and download tracking, Site Playbooks, named browser profiles, stateful sandboxed `run_script` / `query_dom`, and MCP exposure of `browser_use` for external agents.
- **Self-owned Computer Use runtime (`xopc-HCU`).** Replaced the legacy Cua stack with xopc's self-owned Rust desktop driver and `xopc-HCU` runtime, configurable visual grounding models, safer macOS emergency stop shortcuts, and remote Computer Use live view and takeover from mobile apps. Desktop also adds a cross-platform WeChat-style screenshot capture suite. [Computer Use](./computer-use.md)

## Embedded P2P connectivity (`xopc Link`) and mobile experience

- **Built-in Iroh P2P transport (`xopc Link`).** Gateway, desktop, web, iOS, Android, and HarmonyOS now support embedded peer-to-peer connectivity with Happy Eyeballs route racing, automatic recovery watchdogs, and seamless switching alongside Tailscale and direct LAN routes. [Remote access](./remote-access.md)
- **Richer mobile clients.** Added unified push notifications for iOS and Android, HTTP Range & `xopc Link` media streaming in chat, bottom-tab and redesigned sidebar session hierarchy, global Notes with draft recovery, conversation pinning, swipe navigation, OAuth callback relay, and a Composer Palette. [Mobile app](./mobile-app.md)

## Rich UI (A2UI v1.0), MCP Apps, and approvals

- **Interactive A2UI v1.0 cards.** Agents can emit and update structured interactive cards (`XopcChart`, forms, and action cards) with idempotent action receipts and realtime sync across connected clients.
- **Sandboxed MCP Apps & Gateway MCP upgrades.** Added SEP-1865 `SandboxedFrameHost` / `AppBridge` support for `_meta.ui` MCP Apps, improved large-scale MCP tool discovery, flexible MCP auth headers, OAuth 2.1, and a dedicated MCP Server settings page. [MCP setup and Gateway access](./mcp.md)
- **Cross-platform action approvals.** High-impact tool actions can prompt for structured approval across desktop, web, and mobile clients, with automation safety modes mapped directly to session interaction policies.

## Agents, runtimes, workspaces, and channels

- **External agent runtimes.** Run external coding/agent runtimes—including **Codex**, **Claude Code**, and **Antigravity**—through an extensible runtime adapter with onboarding, configuration, and MCP bridge support. [Agents](./routing-system.md)
- **Side Chat, async subagents & faster cancellation.** Open a parallel Side Chat without interrupting the main thread, run background/parallel subagents via the async handle registry (`wait_async`), and cancel active runs much faster across native and external agents. [Chat and sessions](./session.md)
- **Calendar, Agent Store, Local Apps & WeCom.** Added a unified Calendar workspace with recurrence and agent CRUD, Agent Store browsing, Local Apps catalog and records store, discussion audio recording/voice notes, Google AI Ultra OAuth (`pi` 1.9.0), and **WeCom** channel support alongside upgraded Slack, Telegram, and Weixin integrations. [Channels](./channels/index.md) · [WeCom](./channels/wecom.md)

## Removals and upgrade notes

- **Phone Use removed.** The experimental Phone Use feature was removed across runtime, Gateway, web, mobile, and documentation.
- **Legacy Cua driver replaced.** Desktop Computer Use now runs on the bundled Rust `xopc-HCU` runtime; no external Cua driver setup is needed.
- **Upgrading from November (`v0.0.487` or earlier).** Update both the Gateway/desktop app and any paired mobile clients so `xopc Link`, A2UI cards, and takeover protocols stay aligned. Verify your model call and channel connections after upgrading. [GitHub Releases](https://github.com/xopcai/xopc/releases) · [Upgrade and recovery](./update.md)

---

## Earlier milestone: October – November 20, 2026 (`v0.0.419` – `v0.0.487`)

- **Ada and task delivery.** Proactive Task drafts from repeated requests, unified Task cards with automatic or manual acceptance checks, mid-run steering, and next-message reply suggestions. [Delegate to Ada](./task-delegation.md) · [Review a Task](./task-review.md)
- **Projects, Library, and workbooks.** Project previews and scoped automations, Library file versioning, editable workbooks with cell-range discussion and Excel export, and web note outlines with conflict recovery. [Work with files and projects](./workspace-guide.md)
- **Generated media and channels.** In-chat music and video draft generation with persistent web playback, Slack and Discord channel bots, and Device connections visibility. [Images and generated media](./image-multimodal.md) · [Slack](./channels/slack.md) · [Discord](./channels/discord.md)
