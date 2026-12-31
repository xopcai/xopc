<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center"><a href="https://xopc.ai">xopc</a></h1>

<p align="center">
  <strong>Keep what matters moving.</strong><br />
  An open-source, local-first personal AI agent for work and everyday life.<br />
  One local hub on your computer—synced across desktop, mobile, web, browser extension, terminal, and 7 messaging channels.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@xopcai/xopc"><img src="https://img.shields.io/npm/v/@xopcai/xopc" alt="npm version"></a>
  <img src="https://img.shields.io/badge/license-MIT-yellow" alt="MIT License">
  <a href="https://github.com/xopcai/xopc/stargazers"><img src="https://img.shields.io/github/stars/xopcai/xopc?style=flat-square" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="https://xopc.ai/en#download"><strong>Download desktop &amp; mobile →</strong></a> ·
  <a href="https://xopc.ai/en#film">Watch official films</a> ·
  <a href="https://xopcai.github.io/xopc/">Documentation</a> ·
  <a href="https://xopcai.github.io/xopc/getting-started">Getting started</a>
</p>

```bash
# macOS desktop app via Homebrew (bundles its own runtime — no Node.js required)
brew install --cask xopcai/tap/xopc

# Terminal CLI & TUI (macOS / Linux / WSL — auto-installs Node.js 26.12.1+ if needed)
curl -fsSL https://xopc.ai/install.sh | bash
```

https://github.com/user-attachments/assets/8c2d2eb8-b8ac-4d03-aeb3-cf626a77007a

<p align="center">
  <sub><strong>Launch Film · Next Stop, Tests Passed (0:40)</strong> — Fix a layout bug at your desk, then pick up the exact same chat on your phone on the ride home and run <code>pnpm test</code>.<br />
  <a href="https://xopc.ai/en#film">Watch 1080p with captions on xopc.ai</a> ·
  <a href="https://xopc.ai/media/product/launch/v10/en-US/video.mp4">Original 1080p MP4</a> ·
  <a href="#ada-film">Watch the Ada film ↓</a></sub>
</p>

---

## What is xopc?

**AI carries the execution. You keep the direction.**

Most AI tools reset every time you open a new tab, leave your desk, or switch coding agents. **xopc** runs as a single local-first hub on your computer (`~/.xopc/`), keeping your long-term memory, conversations, files, tasks, and browser automation in one continuous workspace—reachable from every device and messenger you already use.

- **One local hub, every surface.** Start at your desk and continue the exact same conversation from your phone, Chrome side panel, terminal, or chat apps—without handing your workspace over to a closed cloud.
- **Governed memory you own.** Confirmed facts and unconfirmed inferences stay separate, source-traceable, editable, and tombstone-protected so deleted items are never silently re-learned. [User understanding](https://xopcai.github.io/xopc/user-understanding)
- **Verifiable delegation & multi-agent handoff.** Hand off multi-step work to Ada, background specialists, or external coding agents (**Claude Code**, **Codex**, **Antigravity**), steer mid-run, and review real files against acceptance criteria.
- **Live browser with one-click takeover.** Watch the Agent work in the built-in browser in real time, approve high-impact actions, and take over or return control in one click—even from mobile.

Read more in [Product philosophy](https://xopcai.github.io/xopc/product).

---

## One local hub, every surface

Your **Local Gateway** runs on your computer (or a self-hosted machine) and owns all state under `~/.xopc/`. Every client and channel connects to that same hub, sharing one set of conversations, memory, projects, tasks, and tools:

```text
                      Your Computer (Local Gateway · ~/.xopc/)
         Memory · Sessions · Projects · Library · Tasks · Built-in Browser
           Agents: Ada · Background Specialists · Claude Code · Codex · AGY
                                         │
    ┌────────────────────┬───────────────┴───────────────┬────────────────────┐
    ▼                    ▼                               ▼                    ▼
  Desktop            Mobile Apps                   Web & Browser        7 Messengers
 macOS / Win       iOS · Android ·              Web Console · Chrome    WeChat · Feishu
   Linux          HarmonyOS (beta)              Side-Panel Extension   DingTalk · WeCom
  CLI / TUI       P2P xopc Link / LAN           & Local/Remote Access   Telegram · Slack
                 Tailscale / HTTPS                                          Discord
```

| Surface | Platforms & connection | What you can do |
| --- | --- | --- |
| **Desktop app** | macOS, Windows, Linux (Electron + bundled local Gateway) | Primary workspace: Ada, Projects, Library, editable Workbooks, native built-in browser (`WebContentsView`), keyboard screenshot capture, and background tray mode. [Desktop guide](https://xopcai.github.io/xopc/desktop-app) |
| **Mobile apps** | iOS, Android, HarmonyOS (beta) · QR pairing + desktop approval · embedded P2P **`xopc Link`** with LAN / Tailscale / HTTPS fallback | Continue any desktop conversation on the go, record voice notes, view live H.264 WebRTC browser sessions and take over in one tap, approve high-impact actions, browse Library & global Notes, receive push notifications, and queue messages offline. [Mobile guide](https://xopcai.github.io/xopc/mobile-app) |
| **Web console** | Any modern browser (local or authenticated remote access) | Full Gateway console—manage conversations, agents, models, channels, schedules, logs, and connectors without installing a native client. [Remote access](https://xopcai.github.io/xopc/remote-access) |
| **Chrome extension** | Chrome side panel connected to your local Gateway | Carry your persistent sessions while browsing, attach the current page, selected text, or specific tabs as context, and allow authorized page control. [Chrome extension](https://xopcai.github.io/xopc/browser-extension) |
| **Terminal (CLI & TUI)** | macOS, Linux, WSL, Windows, Docker (`xopc`, `xopc agent`, `xopc gateway`) | Interactive TUI, scriptable CLI, headless Gateway hosting, and MCP server bridge—sharing `~/.xopc/` seamlessly with the desktop app. [CLI & TUI](https://xopcai.github.io/xopc/first-5-minutes) · [Docker](https://xopcai.github.io/xopc/docker) |
| **7 messaging channels** | WeChat (Weixin), Feishu / Lark, DingTalk, WeCom, Telegram, Slack, Discord | Chat with your local agents, delegate tasks, and approve tool actions directly from the chat apps you already use, protected by pairing or allowlist DM policies. [Channels](https://xopcai.github.io/xopc/channels/) |

> **How multi-device works:** Your Agent, tools, and workspace run on your computer (or self-hosted Gateway). Mobile apps, browser extensions, and messaging channels stay synced to that running computer. Capabilities vary slightly by platform and release.

---

## Core capabilities

### 1. Ada — Personal Agent & verifiable task delivery

Ada is the personal Agent built right into xopc—no separate install required.

- **Text, live voice, and voice notes:** Talk through half-formed ideas by text or real-time voice call with full context, or record a quick voice note on your phone and return to organized notes and next steps.
- **Background delegation without blocking chat:** Hand off multi-step work to background specialists and async subagents while you keep talking, or open a parallel **Side Chat** for quick tangents.
- **Mid-run steering & real acceptance checks:** Adjust requirements while a task is running, then inspect actual generated files, sources, and acceptance criteria on the Task card before archiving or requesting a revision.
- **Calm proactivity:** Repeated requests surface as concrete automation drafts waiting for your approval, while followed topics respect your quiet hours.

<a id="ada-film"></a>

https://github.com/user-attachments/assets/cbd93e75-459e-48ef-89e1-d1f8a91875ac

<p align="center">
  <sub><strong>Ada Film · River Light (0:56)</strong> — Ada remembers you wanted to shoot morning light by the river, checks your schedule, and composes an acoustic guitar tune for the walk.<br />
  <a href="https://xopc.ai/en#film-ada">Watch 1080p with captions on xopc.ai</a> ·
  <a href="https://xopc.ai/media/product/ada/v4/en-US/video.mp4">Original 1080p MP4</a></sub>
</p>

[Meet Ada](https://xopcai.github.io/xopc/personal-ai) · [Task delegation](https://xopcai.github.io/xopc/task-delegation) · [Task review](https://xopcai.github.io/xopc/task-review)

### 2. External coding agents & seamless session handoff

Connect the coding CLIs you already use—**Claude Code**, **Codex**, and **Antigravity (AGY)**—directly into xopc in one click.

- **Reuse your existing CLI logins & subscriptions** with live model discovery and rate-limit visibility.
- **Supercharge coding agents with xopc context:** Automatically inject a filtered collaboration brief and scoped local MCP access so they can read/write project notes, update tasks, and inspect web pages through xopc's built-in browser (`browser_use`).
- **Carry context across agents:** Plan requirements with Ada and hand off distilled context to Claude Code or Codex—or switch between coding agents mid-task without re-explaining from scratch.
- **Approve edits from anywhere:** Monitor runs and approve permissions right from your phone or messaging channels.

[External coding agents](https://xopcai.github.io/xopc/external-agents)

### 3. Workspace, Library & editable Workbooks

Bring files, notes, and schedules into one organized local space so work never scatters across ephemeral threads.

- **Projects, global Notes, and Calendar:** Keep related chats, authorized folders, tasks, recurring events, and run history connected.
- **Versioned Library & AI diff review:** Track multi-version deliverables in Library. Open editable spreadsheets/workbooks in place, discuss specific cell ranges with AI, and review formula or value diffs before applying or exporting to Excel.

[Workspace walkthroughs](https://xopcai.github.io/xopc/workspace-guide)

### 4. Built-in live browser with one-click takeover

Let your Agent handle real web workflows while you stay in complete visual control.

- **Live visibility across devices:** Powered by Electron's native built-in browser (`WebContentsView`) alongside the Chrome extension, streamed in real time over H.264 WebRTC to desktop, web, iOS, Android, and HarmonyOS.
- **Pause & take over anytime:** Sensitive inputs, logins, and high-impact steps pause for your confirmation. Click **Take over** to step in yourself and hand control back in one click.

[Browser control & extension](https://xopcai.github.io/xopc/browser-extension)

### 5. Governed long-term memory

xopc builds a structured understanding of your goals, habits, active projects, and decisions over time—without turning everything into an opaque black box.

- **Facts vs. inferences:** Direct statements and explicit preferences stay strictly separate from tentative inferences, each backed by source evidence.
- **Inspect, correct, or truly forget:** Review and edit what xopc knows at any time. Deleted memories are **tombstone-protected** so they are never silently re-learned.

[User understanding & privacy](https://xopcai.github.io/xopc/user-understanding)

### 6. Open models, bidirectional MCP & extensible ecosystem

- **Any model you choose:** 23+ built-in cloud providers (bring your own API keys or OAuth), custom OpenAI-compatible endpoints via `models.json`, or fully on-device local models (Ollama, LM Studio, vLLM). [Models](https://xopcai.github.io/xopc/models)
- **Bidirectional MCP & sandboxed MCP Apps:** Connect outbound MCP servers (`stdio`, Streamable HTTP, SSE) with OAuth and interactive sandboxed MCP Apps, *or* expose xopc's workspace, channels, and tools inbound (`xopc mcp serve`) so external terminals and IDEs can call into xopc. [MCP guide](https://xopcai.github.io/xopc/mcp)
- **Rich UI, Skills & Automations:** Interactive **A2UI v1.0** cards (charts, forms, approval cards), Skills & Agent Plugins, Local Apps, Connectors, scheduled Automations, and in-chat image, voice, music, and video generation. [Skills](https://xopcai.github.io/xopc/skills) · [Automations](https://xopcai.github.io/xopc/automations) · [What's new](https://xopcai.github.io/xopc/whats-new)

---

## Two ways to start—and real things to try

Start **by talking with Ada** when an idea is still taking shape, or **open your Workspace** when you already have files, spreadsheets, or code in hand. Both share the exact same memory, tasks, and local hub.

| Your goal | Try saying | What to check |
| --- | --- | --- |
| Plan an easy weekend | “I want to take my camera out this weekend, but only have half an hour. Put together a one-page plan.” | Timing, details to verify, and an editable plan |
| Resume a project | “Use this project's notes and tasks to explain what is blocked and suggest the next step.” | Sources, unresolved decisions, and concrete next action |
| Turn files into a report | “Combine these sales files into a summary workbook. Keep sources, formulas, and exceptions.” | Versioned file in Library, formula diffs, and flagged exceptions |
| Delegate and keep moving | “Turn this week's plan into a one-page doc and tell me when it's ready. Meanwhile let's outline next week.” | Background Task card, actual deliverable, and mid-run revisions |

File work requires the relevant folder permissions, tools, or skills; voice, image generation, browser access, and external services require their own setup.

---

<a id="desktop-app"></a>
<a id="get-started"></a>
<a id="quick-start"></a>

## Get started

### 1. Desktop app (recommended — no Node.js required)

The desktop app bundles its own local Gateway and runtime, so you don't need Node.js installed.

**macOS (Homebrew):**

```bash
brew install --cask xopcai/tap/xopc
```

**macOS, Windows, and Linux installers:**

1. [Download xopc](https://xopc.ai/en#download) for **macOS** (`.dmg`), **Windows** (`.exe`), or **Linux** (`.AppImage` / `.deb`).
2. Connect XOPC Cloud, your own model API key, or a local model service (Ollama, LM Studio, vLLM).
3. Open **Ada** or **Chat**—try a small task, then bring in a real project folder or connect Claude Code / Codex.

[Desktop installation](https://xopcai.github.io/xopc/desktop-app) · [Configure your first model](https://xopcai.github.io/xopc/how-to/configure-first-model)

### 2. Terminal installation (CLI & TUI)

The installer scripts below automatically set up an isolated **Node.js 26.12.1+** runtime when your system Node.js is older, without changing your global Node version.

**macOS, Linux, WSL:**

```bash
curl -fsSL https://xopc.ai/install.sh | bash
xopc onboard --quick
xopc
```

**Windows PowerShell:**

```powershell
irm https://xopc.ai/install.ps1 | iex
xopc onboard --quick
xopc
```

Already running **Node.js 26.12.1+**? You can also install manually via `pnpm add -g @xopcai/xopc` or `npm install -g @xopcai/xopc`. See the [terminal quick start](https://xopcai.github.io/xopc/first-5-minutes) for mirrors, [Docker](https://xopcai.github.io/xopc/docker) (no local Node required), and troubleshooting.

### 3. Pair mobile, browser & messengers

- **Mobile app (iOS / Android / HarmonyOS beta):** Download from [xopc.ai](https://xopc.ai/en#mobile-download), open **Connect phone** on your computer, scan the QR code, and approve the pairing on desktop. Keep your computer awake with xopc running. [Mobile setup](https://xopcai.github.io/xopc/mobile-app)
- **Chrome extension:** Open **Settings → Device access → Connect browser extension** to load the side panel. [Chrome extension guide](https://xopcai.github.io/xopc/browser-extension)
- **Messaging channels:** Connect WeChat, Feishu/Lark, DingTalk, WeCom, Telegram, Slack, or Discord under **Channels** in the Gateway console. [Channels guide](https://xopcai.github.io/xopc/channels/)

---

## Data, privacy & security

xopc handles personal context and execution tools, so clear boundaries matter as much as model quality:

- **Local-first storage:** Core state, memory, sessions, and workspaces live under `~/.xopc/` on your machine by default. Connecting to XOPC Cloud does not automatically upload your local database or workspace.
- **Model data boundaries:** Choosing a cloud model sends the relevant request context (text, images, or audio) to that provider. For work that must stay strictly on-device, use a local model and review tool/source permissions.
- **Explicit, scoped authority:** Enable only the folders, tools, connectors, and channels you currently need. Keep Gateway bind addresses, access tokens, and API keys private.
- **Untrusted inbound channels:** Treat inbound messenger messages as untrusted input—use **pairing** or **allowlist** policies for DMs and allowlists for groups.
- **Human-in-the-loop for high-impact actions:** Execution confirmation depends on tool policy and authorized scope (browser control does not prompt on every click). Preserve confirmation before sending, deleting, purchasing, or modifying accounts.

See [User understanding & privacy](./docs/user-understanding.md), [Channels security](https://xopcai.github.io/xopc/channels/), and [Configuration](https://xopcai.github.io/xopc/configuration).

---

## Documentation map

| You want to… | Guide |
| --- | --- |
| Meet Ada & set up personal proactivity | [Meet Ada](https://xopcai.github.io/xopc/personal-ai) |
| Delegate, steer, and verify tasks | [Task delegation](https://xopcai.github.io/xopc/task-delegation) · [Task review](https://xopcai.github.io/xopc/task-review) |
| Work with files, Library & Workbooks | [Workspace guide](https://xopcai.github.io/xopc/workspace-guide) |
| Connect Claude Code, Codex & Antigravity | [External coding agents](https://xopcai.github.io/xopc/external-agents) |
| Pair phone, Chrome extension & messengers | [Mobile app](https://xopcai.github.io/xopc/mobile-app) · [Chrome extension](https://xopcai.github.io/xopc/browser-extension) · [Channels](https://xopcai.github.io/xopc/channels/) · [Remote access](https://xopcai.github.io/xopc/remote-access) |
| Add models, Skills, MCP & Connectors | [Models](https://xopcai.github.io/xopc/models) · [Skills](https://xopcai.github.io/xopc/skills) · [MCP](https://xopcai.github.io/xopc/mcp) · [Connectors](https://xopcai.github.io/xopc/connectors/) |
| Configure, self-host, or extend xopc | [Configuration](https://xopcai.github.io/xopc/configuration) · [Docker](https://xopcai.github.io/xopc/docker) · [Extensions](https://xopcai.github.io/xopc/extensions) · [XOPC Platform](https://xopcai.github.io/xopc/platform) |
| Follow recent releases | [What's new](https://xopcai.github.io/xopc/whats-new) · [GitHub Releases](https://github.com/xopcai/xopc/releases) |

---

## FAQ

**Is xopc a hosted cloud service?**
No. xopc runs on your own machine with configuration and state stored under `~/.xopc/` by default. It works completely standalone, or can optionally connect to XOPC Cloud or a private enterprise platform without migrating your local database.

**Does local-first mean data never leaves my computer?**
Local-first describes where your state lives and who owns it. If you use a cloud LLM provider, the context needed for that request is sent to the provider. Switch to a local model (Ollama, LM Studio, vLLM) when work must remain entirely on-device.

**How is xopc different from another chat UI or coding CLI?**
Chat is only one entry point. xopc combines governed long-term memory, background task delivery, versioned workspaces, live browser takeover, external coding agent handoff, and multi-device sync into one local hub that keeps working across time and devices.

**Can I use it from my phone or chat apps when away from my desk?**
Yes. Pair the [mobile app](https://xopcai.github.io/xopc/mobile-app) by QR code (connecting over embedded P2P `xopc Link`, LAN, Tailscale, or HTTPS), or connect any of the 7 supported [messaging channels](https://xopcai.github.io/xopc/channels/)—just keep your computer awake with xopc running.

**Does xopc remember everything about me automatically?**
No. User understanding can be inspected, confirmed, edited, and deleted, and unconfirmed inferences never silently become authoritative facts. Passwords, keys, and secrets do not belong in memory.

**Do I need a paid cloud model?**
No. Bring your own API keys, reuse existing CLI subscriptions via external coding agents, or run local models (Ollama, LM Studio, vLLM).

---

## Community

Join the xopc community to ask questions, share workflows, and help shape the project.

| Channel | Best for |
| --- | --- |
| [GitHub Discussions](https://github.com/xopcai/xopc/discussions) | Questions, ideas, and searchable technical discussions |
| [Discord](https://discord.gg/ZmK8FzZHG) | Real-time chat, showcases, and contributor coordination |
| [X (@xopcai)](https://x.com/xopcai) | Official announcements, product news, and release updates |
| [GitHub Issues](https://github.com/xopcai/xopc/issues) | Confirmed bugs and actionable feature requests |

Please read the [community guide](https://xopcai.github.io/xopc/community) and [Code of Conduct](./CODE_OF_CONDUCT.md) before participating. Report security vulnerabilities privately via [GitHub Security Advisories](https://github.com/xopcai/xopc/security/advisories/new).

---

## Contributing

```bash
pnpm install && pnpm run dev    # CLI via tsx
pnpm run dev:gateway            # dev gateway uses ~/.xopc-dev + info logs
pnpm run build && pnpm run test:all && pnpm run lint
```

**[AGENTS.md](./AGENTS.md)** · **[CONTRIBUTING.md](./CONTRIBUTING.md)**

**Issues:** [Bug report](https://github.com/xopcai/xopc/issues/new?template=bug_report.yml) · [Feature request](https://github.com/xopcai/xopc/issues/new?template=feature_request.yml) · [Q&A Discussions](https://github.com/xopcai/xopc/discussions/categories/q-a) · [Security advisory](https://github.com/xopcai/xopc/security/advisories/new) (not public issues)

**Tech stack:** TypeScript, Node.js ≥ 26.12.1, pnpm workspace. Built-in LLM layer via `@earendil-works/pi-ai`, React gateway console, Electron desktop, native iOS / Android / HarmonyOS clients.

## Credits

- LLM layer: [@earendil-works/pi-ai](https://github.com/earendil-works/pi-mono) · Agent runtime: [@earendil-works/pi-agent-core](https://github.com/earendil-works/pi-mono)
- User understanding: inspired by [OpenWiki](https://github.com/langchain-ai/openwiki)'s evidence-to-knowledge approach, reimplemented as a native XOPC capability with governed synthesis and per-turn context planning — see [User understanding](./docs/user-understanding.md)
- Inspired by [openclaw/openclaw](https://github.com/openclaw/openclaw) and [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)

## Code signing policy

Windows signing application status, proposed roles, and desktop privacy disclosures are documented in the [Code signing policy](./docs/code-signing.md). Current downloads are not SignPath-signed.

---

<p align="center"><sub>Made with care by <a href="https://github.com/xopcai">xopcai</a> · <a href="https://xopc.ai">xopc.ai</a></sub></p>
