<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center"><a href="https://xopc.ai">xopc</a></h1>

<p align="center">
  <strong>Keep what matters moving.</strong><br />
  Your open-source, local-first personal AI agent for work and everyday life.<br />
  Governed memory, verifiable task delivery, and live browser &amp; Computer Use with one-click takeover.<br />
  Runs on your machine—synced across desktop, mobile, and 7 messaging channels.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@xopcai/xopc"><img src="https://img.shields.io/npm/v/@xopcai/xopc" alt="npm version"></a>
  <img src="https://img.shields.io/badge/license-MIT-yellow" alt="MIT License">
  <a href="https://github.com/xopcai/xopc/stargazers"><img src="https://img.shields.io/github/stars/xopcai/xopc?style=flat-square" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="https://xopc.ai/en#download"><strong>Download the desktop app →</strong></a> ·
  <a href="https://xopcai.github.io/xopc/">Read the docs</a> ·
  <a href="https://xopcai.github.io/xopc/getting-started">Getting started</a>
</p>

<p align="center">
  <a href="https://xopc.ai/en#handoff"><img src="docs/public/xopc-handoff-poster.jpg" width="720" alt="See the same xopc conversation on desktop and mobile"></a>
  <br />
  Start on your computer and pick up the same conversation on your phone.
  <br />
  <a href="https://xopc.ai/en#handoff"><strong>See xopc on desktop and mobile</strong></a> ·
  <a href="https://xopc.ai/media/product/handoff/v1/video.mp4">Open MP4</a>
</p>

https://github.com/user-attachments/assets/b9f96383-dac3-4071-96ce-9696ccb1e559

<p align="center">
  <sub>72-second product preview: delegating a multi-file report to Ada, reviewing workbook edits in Library, and inspecting governed preferences (see also the <a href="https://xopcai.github.io/xopc/workspace-guide">English workspace guide</a>).</sub>
</p>

## Why xopc

- **Governed user memory.** Confirmed facts and unconfirmed inferences stay separate, traceable to evidence, editable, and tombstone-protected so deleted items are not silently re-learned. [User understanding](https://xopcai.github.io/xopc/user-understanding)
- **Delegation with real delivery.** Hand off multi-step work with explicit acceptance criteria, steer running tasks mid-flight, and inspect actual files and checks on the Task card. [Task delegation](https://xopcai.github.io/xopc/task-delegation) · [Task review](https://xopcai.github.io/xopc/task-review)
- **Progressive authority with live takeover.** Watch the Agent work in the built-in browser or desktop Computer Use in real time, approve high-impact actions, and take over or return control in one click—even from mobile. [Computer Use](https://xopcai.github.io/xopc/computer-use)
- **Local-first across every channel.** Core state stays on your machine under `~/.xopc/` with bring-your-own API keys or local models, reachable from desktop, web, terminal, mobile (over embedded P2P `xopc Link`), and WeChat, Feishu/Lark, DingTalk, WeCom, Telegram, Slack, and Discord. [Channels](https://xopcai.github.io/xopc/channels/)

## Our vision

A future where everyone has their own personal AI agent—helping across work and everyday life, with more time and energy for what matters to them.

**AI carries the execution. You keep the direction.** We want AI to take on tedious, repetitive, and verifiable work while goals, judgment, and final decisions stay with you. [Read our philosophy](https://xopcai.github.io/xopc/product).

## Two ways to start in one xopc

**Talk with Ada.** Ada is the personal Agent inside xopc; no separate installation is needed. Share your background, response preferences, and a goal by text or voice. Delegate multi-step work to background specialists while you keep talking, then review verified deliverables. [Meet Ada](https://xopcai.github.io/xopc/personal-ai).

**Open your workspace.** Bring files and a goal to organize material, edit versioned workbooks with AI diff review, change code, or prepare a report. Keep conversations, Library outputs, and project context together so you can pick up right where you left off. [Workspace guide](https://xopcai.github.io/xopc/workspace-guide).

Conversation and the workspace are two ways to begin; both can help with work and everyday life. From organizing work material to planning a weekend outing, start in the same xopc. Available capabilities depend on the connected models, tools, and permissions.

## Recent product updates

- **Live browser & Computer Use takeover.** Native Electron built-in browser (`WebContentsView`), self-owned Rust `xopc-HCU` desktop driver, and real-time H.264 WebRTC live view with one-click human takeover across desktop, web, iOS, Android, and HarmonyOS. [Computer Use](https://xopcai.github.io/xopc/computer-use)
- **Embedded P2P `xopc Link` & Rich UI.** Direct peer-to-peer connectivity between your mobile devices and local Gateway, plus interactive A2UI v1.0 cards, sandboxed MCP Apps, and cross-platform action approvals. [Remote access](https://xopcai.github.io/xopc/remote-access) · [MCP](https://xopcai.github.io/xopc/mcp)
- **External agent runtimes, Side Chat & more.** Run Codex, Claude Code, or Antigravity alongside native agents with shared memory, built-in browser, and mobile/channel approvals; open parallel Side Chats, delegate background async subagents, and connect WeCom, Slack, or Discord. [External agents](https://xopcai.github.io/xopc/external-agents) · [What’s new](https://xopcai.github.io/xopc/whats-new)

## Finish something real

| Your goal | Try this | Check the result |
| --- | --- | --- |
| Plan an easy weekend | “I want to take my camera out this weekend, but only have half an hour. Help me put together a one-page plan.” | Timing, details to verify, and an editable plan |
| Resume a project | “Use this project's notes and tasks to explain what is blocked and suggest the next step.” | Sources, unresolved decisions, and next action |
| Turn material into a report | “Combine these sales files into a summary. Keep sources, calculations, and exceptions.” | Saved file, totals, and exceptions |
| Delegate and keep talking | “Turn this week's plan into a one-page file and tell me when it is ready. Let's keep discussing next week.” | Task card, actual file, and revisions |

File work requires the relevant access, tools, or skills. Voice, image generation, browser access, and external services need their own setup. [Delegate and receive results](https://xopcai.github.io/xopc/task-delegation) · [Workspace walkthroughs](https://xopcai.github.io/xopc/workspace-guide) · [Quick start](https://xopcai.github.io/xopc/getting-started).

## Core capabilities

| Capability | What it helps you do |
| --- | --- |
| **Governed memory** | Keep conversations, project context, and source-backed user understanding you can inspect, correct, or forget |
| **Delegation and delivery** | Hand off multi-step tasks to Ada, background specialists, or external runtimes (Codex, Claude Code, Antigravity), steer mid-run, and check acceptance criteria |
| **Workspace and Library** | Work with authorized files, notes, versioned deliverables, editable workbooks with AI diff review, and run history |
| **Live browser & Computer Use** | Watch browser and desktop actions live in real time, approve high-impact steps, and take over or hand back control in one click |
| **Tools and open ecosystem** | Enable Skills, bidirectional MCP & sandboxed MCP Apps, 50+ Local Apps, Connectors, images, and voice as needed |
| **One local hub, every surface** | Desktop, web, terminal, mobile (over embedded P2P `xopc Link`), and WeChat, Feishu/Lark, DingTalk, WeCom, Telegram, Slack, and Discord |

[Computer Use](https://xopcai.github.io/xopc/computer-use) is currently a macOS and Windows x64 desktop preview requiring local application access and a compatible GUI or visual main model. Mobile capabilities vary by platform and version; the Agent runs on the connected computer.

<a id="desktop-app"></a>
<a id="get-started"></a>
<a id="quick-start"></a>

## Get started

### Desktop app

1. [Download xopc](https://xopc.ai/en#download) for macOS, Windows, or Linux.
2. Connect XOPC Cloud, your own provider API key, or a local model service.
3. Open the personal Agent or Chat. Try a small request, then bring in real material.

[Desktop installation](https://xopcai.github.io/xopc/desktop-app) · [Model setup](https://xopcai.github.io/xopc/how-to/configure-first-model).

### Terminal installation

macOS, Linux, WSL:

```bash
curl -fsSL https://xopc.ai/install.sh | bash
xopc onboard --quick
xopc
```

Windows PowerShell:

```powershell
irm https://xopc.ai/install.ps1 | iex
xopc onboard --quick
xopc
```

With Node.js **26.12.1+** already installed, use `pnpm add -g @xopcai/xopc`. The [terminal quick start](https://xopcai.github.io/xopc/first-5-minutes) includes mirror and troubleshooting guidance.

### Continue on mobile

See [distribution channels and pairing](https://xopcai.github.io/xopc/mobile-app). Scan the code and approve the connection on your computer, then review progress and send instructions. Keep the computer awake and xopc running.

## Data and control

Core state lives under `~/.xopc/` on your machine by default. Use cloud or local models; cloud services process the request context, images, or audio sent to them. Connecting to XOPC Cloud does not automatically upload your entire local database or workspace.

Authorize sources, tools, and channels as needed. Execution confirmation depends on tool policy and the scope you authorize; browser control does not prompt for every click. Define boundaries and ask to review before sending, deleting, purchasing, or changing an account. [Privacy and memory](https://xopcai.github.io/xopc/user-understanding).

## Find your guide

| You want to… | Read |
| --- | --- |
| Set up your personal agent | [Meet Ada](https://xopcai.github.io/xopc/personal-ai) |
| Delegate and refine a result | [Task delivery](https://xopcai.github.io/xopc/task-delegation) |
| Work with files and projects | [Workspace](https://xopcai.github.io/xopc/workspace-guide) |
| Review results and retry | [Task acceptance](https://xopcai.github.io/xopc/task-review) |
| Add services and capabilities | [Models](https://xopcai.github.io/xopc/models) · [Skills](https://xopcai.github.io/xopc/skills) · [MCP](https://xopcai.github.io/xopc/mcp) · [Connectors](https://xopcai.github.io/xopc/connectors/) |
| Configure and extend an instance | [Configuration](https://xopcai.github.io/xopc/configuration) · [Extensions](https://xopcai.github.io/xopc/extensions) · [XOPC Platform](https://xopcai.github.io/xopc/platform) |
| See recent changes | [What's new](https://xopcai.github.io/xopc/whats-new) · [GitHub Releases](https://github.com/xopcai/xopc/releases) |

## Community

Join the xopc community to ask questions, share what you are building, and help shape the project.

| Channel | Best for |
| --- | --- |
| [GitHub Discussions](https://github.com/xopcai/xopc/discussions) | Questions, ideas, and searchable technical discussions |
| [Discord](https://discord.gg/ZmK8FzZHG) | Real-time chat, showcases, and contributor coordination |
| [X (@xopcai)](https://x.com/xopcai) | Official announcements, product news, and release updates |
| [WeChat community](https://xopcai.github.io/xopc/community#wechat) | Chinese-language discussion, onboarding help, and release updates |
| [GitHub Issues](https://github.com/xopcai/xopc/issues) | Confirmed bugs and actionable feature requests |

Read the [community guide](https://xopcai.github.io/xopc/community) and [Code of Conduct](./CODE_OF_CONDUCT.md) before participating. Report security vulnerabilities through [GitHub Security Advisories](https://github.com/xopcai/xopc/security/advisories/new), not in a public community channel.

---

## FAQ

**Is xopc a hosted service?** — The xopc application runs on your machine, with configuration and state stored under **`~/.xopc/`** by default. It can remain standalone or connect explicitly to XOPC Cloud or a private enterprise platform; connecting does not move the local database automatically.

**Does local-first mean data never leaves my computer?** — Not necessarily. If you select a cloud model, conversation content and context relevant to the request are sent to that model provider. Use a local model and review source and tool permissions for work that must remain on-device.

**Does xopc remember everything about me automatically?** — No. User understanding can be reviewed, confirmed, corrected, and deleted, and an unconfirmed inference should not become an authoritative fact. Passwords, keys, and other highly sensitive information do not belong in the memory system.

**Do I need a paid cloud model?** — No. Bring your own keys, or use local models (Ollama, LM Studio, vLLM).

**What is the fastest way to try it?** — [Desktop app](#get-started) for GUI users, or `xopc onboard --quick && xopc` for terminal.

**How is this different from another chat UI?** — Chat is only one surface. xopc preserves understanding, long-term goals, projects, tasks, decisions, and run history so the same agent can continue working across time and surfaces.

**Can I use it from my phone or messengers?** — Yes. Pair the [mobile app](https://xopcai.github.io/xopc/mobile-app) by QR code, or configure a [messaging channel](https://xopcai.github.io/xopc/channels/) through the Gateway.

**Have a question?** — Ask on [GitHub Discussions](https://github.com/xopcai/xopc/discussions/categories/q-a).

---

## Security

xopc handles personal context and may be given execution tools, so capability boundaries matter as much as model choice:

- enable only the data sources, tools, and channels you currently need;
- before using a cloud model, understand what context may be sent to the provider;
- treat all inbound messenger content as **untrusted input** and prefer **pairing** or **allowlist** for DMs;
- keep gateway bind addresses, access tokens, and API keys private;
- preserve human confirmation for sending, deleting, purchasing, and other high-impact actions.

See [User understanding and privacy](./docs/user-understanding.md), [channel security](https://xopcai.github.io/xopc/channels), and the [configuration reference](https://xopcai.github.io/xopc/configuration).

---

## Contributing

```bash
pnpm install && pnpm run dev    # CLI via tsx
pnpm run dev:gateway            # dev gateway uses ~/.xopc-dev + info logs
pnpm run build && pnpm run test:all && pnpm run lint
```

**[AGENTS.md](./AGENTS.md)** · **[CONTRIBUTING.md](./CONTRIBUTING.md)**

**Issues:** [Bug report](https://github.com/xopcai/xopc/issues/new?template=bug_report.yml) · [Feature request](https://github.com/xopcai/xopc/issues/new?template=feature_request.yml) · [Q&A Discussions](https://github.com/xopcai/xopc/discussions/categories/q-a) · [Security advisory](https://github.com/xopcai/xopc/security/advisories/new) (not public issues)

**Tech stack:** TypeScript, Node.js ≥ 26.12.1, pnpm workspace. Built-in LLM layer via `@earendil-works/pi-ai`, React gateway console, Electron desktop.

## Credits

- LLM layer: [@earendil-works/pi-ai](https://github.com/earendil-works/pi-mono) · Agent runtime: [@earendil-works/pi-agent-core](https://github.com/earendil-works/pi-mono)
- User understanding: inspired by [OpenWiki](https://github.com/langchain-ai/openwiki)'s evidence-to-knowledge approach, reimplemented as a native XOPC capability with governed synthesis and per-turn context planning — see [User understanding](./docs/user-understanding.md)
- Inspired by [openclaw/openclaw](https://github.com/openclaw/openclaw) and [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)

---

<p align="center"><sub>Made with care by <a href="https://github.com/xopcai">xopcai</a> · <a href="https://xopc.ai">xopc.ai</a></sub></p>

## Code signing policy

Windows signing application status, proposed roles, and desktop privacy disclosures are documented in the [Code signing policy](./docs/code-signing.md). Current downloads are not SignPath-signed.
