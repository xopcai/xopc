# Product and engineering design documents

This directory contains internal product decisions, engineering designs, playbooks, and release runbooks. It is kept in the repository for contributors and is excluded from the public VitePress user site.

User documentation belongs at the top level of `docs/` or in a user-facing topic directory such as `docs/channels/`, `docs/how-to/`, or `docs/reference/`.

Before adding a document, use this rule:

- If it helps a user install, configure, use, or troubleshoot xopc, write a user guide.
- If it explains how xopc is built, records a proposed implementation, or coordinates development work, put it in `docs/design/`.
- If it records a durable architecture decision, put it in `docs/adr/`.

See [Documentation information architecture](./documentation-information-architecture.md) for the full writing and placement rules.

## Active designs & playbooks

- **交互式体验指南（Playbooks）：**
  - [浏览器体验指南](./browser-use-react-playbook.html)（23 个场景，源码 [playbooks/browser-use/](./playbooks/browser-use/)）· [场景与实测记录](./browser-use-interaction-playbook.html) · [移动端 WebRTC 接管基线](./mobile-browser-sota-webrtc-takeover.md)
  - [对话与交付卡体验指南](./chat-cards-playbook.html)（12 个场景，源码 [playbooks/chat-cards/](./playbooks/chat-cards/)）
  - [动态界面与微应用体验指南](./rich-ui-playbook.html)（10 个场景，源码 [playbooks/rich-ui/](./playbooks/rich-ui/)）· [技术与产品设计](./rich-ui-a2ui-mcp-apps.md)
  - [过夜委托与主动提醒体验指南](./delegation-proactive-playbook.html)（9 个场景，源码 [playbooks/delegation-proactive/](./playbooks/delegation-proactive/)）
  - [连接与能力体验指南](./connect-capabilities-playbook.html)（9 个场景，源码 [playbooks/connect-capabilities/](./playbooks/connect-capabilities/)）
  - [语音与会议体验指南](./voice-meeting-playbook.html)（9 个场景，源码 [playbooks/voice-meeting/](./playbooks/voice-meeting/)）
  - [应用与空间体验指南](./apps-spaces-playbook.html)（9 个场景，源码 [playbooks/apps-spaces/](./playbooks/apps-spaces/)）
  - [TUI 终端交互 Playbook](./tui-interaction-playbook.md)（10 个场景，保留 `TuiMainScreen` 架构与 SOTA 演进路线）
- [事件中心与会话主动订阅技术方案](./technical/event-conversation-pipeline.md) · [已连接账号订阅方案](./technical/event-conversation-connectors.md) · [在会话里订阅和管理事件](./event-triggered-conversations.md) · [交互推演](./event-triggered-conversations.html)
- [过夜委托与晨间交付：内部狗粮闭环技术方案](./overnight-delegation-dogfood-design-2026-12-15.md) · [演进路线图](./delegation-overnight-delivery-roadmap-2026-12-15.md)
- [Spaces（自定义空间）：移动端与 WebUI 产品与技术设计方案](./spaces-customizable-mobile-and-web-design.md) · [Living Spaces 扩展平台](./living-spaces-extension-platform-design.md) · [应用商店与官方目录](./apps-store-and-official-catalog.md) · [移动端丝滑应用创作 PRD](./mobile-app-creation-ux-prd.md)
- [事件驱动主动感知与能力沉淀优先（RSI）建设方案](./proactive-event-driven-rsi-plan.md)
- [Benchmark 驱动 Harness 持续自我迭代](./benchmark-driven-harness-evolution-plan.md)
- [Realtime voice PRD](./realtime-voice-prd.md) · [Technical design](./realtime-voice-technical-design.md) · [WebSocket protocol](./realtime-voice-websocket-protocol.md) · [Voice opening greeting](./personal-ai-voice-opening-greeting.md)
- [Rich UI / A2UI / MCP Apps](./rich-ui-a2ui-mcp-apps.md) · [Next-turn suggestions](./next-turn-suggestions-2026-12-17.md)

## Maintained reference areas

- **Design systems & language:** [UI design system](./ui-design-system.md), [Mobile design system](./mobile-design-system.md), [交互与表达规范](./interaction-language.md).
- **Architecture & contracts:** [Technical architecture](./technical/architecture.md), [Storage architecture](./storage-architecture.md), [Agent native capabilities](./agent-native-capability-architecture.md), [Database domain model](./technical/database-domain-model.md), [Memory architecture](./technical/memory-architecture.md), [Device capability federation](./technical/device-capability-federation.md), [xopc Link P2P transport](./technical/xopc-link-p2p-transport-2026-12-07.md).
- **Platform & services:** [Public cloud model services](./xopc-cloud-public-model-services.md), [Plugin ecosystem](./plugin-ecosystem-compatibility-and-setup.md), [Personal AI follow-ups](./personal-agent-proactivity-technical.md).
- **Subdirectories:** `playbooks/`, `prd/`, `release/`, and `technical/`.

## Retention review — 2026-12-19 & 2026-12-24

- **2026-12-24:** Removed 13 remaining obsolete, superseded, or one-off files across `docs/` (`docs/reports/code-cleanup-report-2026-12-21.html`, `docs/ui-patterns.md`, `personal-performance-live-2026-10-15.json`, dated point-in-time investigation/deployment/delivery logs, retired cross-platform mobile client designs, superseded `chat-echarts-design.md`, and standalone `after-work-motion` prototype).
- **2026-12-19:** Removed 232 obsolete, superseded, or one-off development files (~20.5 MB freed), including the 17.8 MB `chatgpt-app-core-pages-2026-12-05.html` scrape, 10 dated one-off browser benchmark HTML dumps (`browser-*-2026-12-15.html` and `browser-use-architecture-and-benchmarks-2026-12-07.html`), and historical point-in-time acceptance/audit/investigation/stage-log reports under `docs/design/` and `docs/design/technical/`. All removed files remain recoverable from Git history. Routine one-off benchmark or acceptance outputs should stay under `/tmp` or ignored `.xopc-evals/` instead of `docs/design/`.
