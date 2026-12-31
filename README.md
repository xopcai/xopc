<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center"><a href="https://xopc.ai">xopc</a></h1>

<p align="center">
  <strong>Keep what matters moving.</strong><br />
  An open-source, local-first personal AI agent for work and everyday life.<br />
  One local hub on your computer—with Rust P2P sync, external coding agents, a live browser with encrypted Vault, and personal Spaces across desktop, mobile, web, Chrome, terminal, and 7 messengers.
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

Most AI tools reset every time you open a new tab, step away from your desk, or switch coding agents. **xopc** runs as a single **local-first** hub on your computer (`~/.xopc/`), keeping your governed memory, conversations, projects, files, personal micro-apps (**Spaces**), and live browser automation in one continuous workspace—reachable from every device and messenger you already use.

- **One local hub, synced everywhere via Rust P2P.** Start at your desk and pick up the exact same thread from your phone (over embedded Iroh QUIC **`xopc Link`**), Chrome side panel, terminal, or chat apps—without handing your workspace over to a closed cloud.
- **Governed memory you actually own.** Confirmed facts and tentative inferences stay separate, source-traceable, editable, and **tombstone-protected** so deleted items are never silently re-learned. [User understanding](https://xopcai.github.io/xopc/user-understanding)
- **Verifiable delegation & isolated coding handoff.** Delegate overnight or multi-step work to Ada, background specialists, or external coding agents (**Claude Code**, **Codex**, **Antigravity**) running in managed Git worktrees—steer mid-run and verify real deliverables.
- **Live browser with encrypted Vault & one-click takeover.** Watch the Agent work in real time across desktop, web, and mobile. Logins use an encrypted credential Vault (`browser_request_input`), and CAPTCHAs, QR codes, or payments pause for one-tap human takeover (`browser_takeover`).

| Typical tool | Where xopc goes further |
| --- | --- |
| **Chat UIs** | Preserves governed memory, Projects, Tasks, versioned Library, and durable run history across sessions and devices. |
| **Standalone coding CLIs** | Connects Claude Code, Codex, and Antigravity into your memory, managed Git worktrees, built-in browser, and mobile/messenger approvals—with two-way handoff to Ada. |
| **Browser & automation bots** | Keeps every action visible via live WebRTC streaming, separates credentials in a local Vault, and requires explicit authority for high-impact steps. |
| **Cloud-only AI assistants** | Stores core state locally in `~/.xopc/` by default, supports 23+ BYOK cloud or local models, and lets you optionally add Hybrid Cloud only when you want it. |

Read more in [Product philosophy](https://xopcai.github.io/xopc/product) and [Where xopc fits](https://xopcai.github.io/xopc/comparison).

---

## One local hub, every surface

By default, your **Local Gateway** runs on your computer (or self-hosted server) and owns all state under `~/.xopc/`. Every client and channel connects to that same hub—sharing one set of conversations, memory, Work Hub, Library, Spaces, and tools:

```text
                    Your Computer (Local Gateway · ~/.xopc/)
   Memory · Work Hub (Tasks / Projects / Automations) · Library & Notes · Spaces
    Built-in Browser + Encrypted Vault · Agents (Ada · Claude Code · Codex · AGY)
                                       │
          Embedded Rust xopc Link (P2P QUIC · LAN · Wi-Fi↔5G Migration)
                Fallback: Tailscale / HTTPS · Optional: Hybrid Cloud
                                       │
    ┌────────────────────┬─────────────┴───────────────┬────────────────────┐
    ▼                    ▼                             ▼                    ▼
  Desktop            Mobile Apps                 Web & Browser        7 Messengers
 macOS / Win       iOS · Android ·            Web Console · Chrome    WeChat · Feishu
   Linux          HarmonyOS (beta)            Side-Panel Extension   DingTalk · WeCom
  CLI / TUI     xopc-net-core · Offline      Local or Remote Access  Telegram · Slack
                 Queue · Push · Voice                                     Discord
```

| Surface | Platforms & transport | What you can do |
| --- | --- | --- |
| **Desktop app** | macOS, Windows, Linux (Electron + bundled Gateway & Rust `xopc-link` daemon) | Primary workspace: Ada, Work Hub, Library, editable Workbooks, Spaces, native built-in browser (`WebContentsView`), screenshot capture, lid-closed keep-awake for overnight runs, and tray mode. [Desktop guide](https://xopcai.github.io/xopc/desktop-app) |
| **Mobile apps** | iOS, Android, **HarmonyOS (beta)** · QR pairing + desktop approval · Rust **`xopc Link`** P2P-first (LAN / Tailscale / HTTPS fallback) | Continue any desktop chat on the go, join realtime voice calls, record up to 4-hour streaming voice notes, view & take over live H.264 WebRTC browser sessions in one tap, approve actions, browse Spaces / Notes / Library, and queue messages offline with weak-network QoS. [Mobile guide](https://xopcai.github.io/xopc/mobile-app) |
| **Web console** | Any modern browser (local or authenticated remote access) | Full Gateway console—manage conversations, agents, models, xopc Store, channels, automations, logs, and connectors without installing a native client. [Remote access](https://xopcai.github.io/xopc/remote-access) |
| **Chrome extension** | Chrome side panel (auto local discovery via Native Messaging) | Carry persistent sessions while browsing, attach the current page, selected text, or specific tabs as context, and allow authorized page control. [Chrome extension](https://xopcai.github.io/xopc/browser-extension) |
| **Terminal (CLI & TUI)** | macOS, Linux, WSL, Windows, Docker (`xopc`, `xopc agent`, `xopc gateway`) | Interactive TUI, scriptable CLI, headless Gateway hosting, and inbound/outbound MCP bridge—sharing `~/.xopc/` seamlessly with desktop. [CLI & TUI](https://xopcai.github.io/xopc/first-5-minutes) · [Docker](https://xopcai.github.io/xopc/docker) |
| **7 messaging channels** | WeChat (Weixin), Feishu / Lark, DingTalk, WeCom, Telegram, Slack, Discord | Chat with your agents, delegate tasks, and tap approval cards directly from the messengers you already use, protected by pairing or allowlist DM policies. [Channels](https://xopcai.github.io/xopc/channels/) |

### Deployment modes

xopc is **local-first by default**, and scales cleanly when you need remote or always-on operation:

| Mode | Where state & execution live | Best for |
| --- | --- | --- |
| **Local Standalone *(default)*** | Everything lives on your computer under `~/.xopc/` | Maximum privacy, zero cloud dependency, direct access to your local folders, CLIs, and browser. |
| **Self-Hosted / Docker** | Your own Linux server, NAS, or private XOPC Platform | Always-on headless Gateway, Docker hosting, or private team/organization deployments. [Docker](https://xopcai.github.io/xopc/docker) · [Platform](https://xopcai.github.io/xopc/platform) |
| **Hybrid Cloud + Local Companion *(preview)*** | Hosted XOPC Cloud workspace optionally bridged to your local desktop | Stay reachable from mobile and 1-click messenger webhooks even when your laptop is asleep, while still bridging into local files and tools when online. |

---

## Core capabilities

### 1. Ada — Personal Agent, realtime voice & overnight delegation

Ada is the personal Agent built directly into xopc—no separate install or account required.

- **Text, realtime voice calls & 4-hour voice notes:** Talk through ideas by text or **action-capable realtime voice calls** (powered by a native Rust media engine) with dual-channel spoken + chat card output—hanging up never cancels delegated background work. Or record up to **4-hour streaming AAC voice/meeting notes** with live transcription on mobile and desktop.
- **Overnight & background delegation without blocking chat:** Hand off multi-step work to background specialists and async subagents with explicit **delegation budgets**, outbox approvals, desktop keep-awake, and morning delivery briefings. Open a parallel **Side Chat** anytime for quick tangents.
- **Mid-run steering & real acceptance checks:** Steer requirements mid-run, then inspect actual generated files, sources, and acceptance criteria on the Task card before archiving or requesting an in-place revision.
- **Calm, signal-driven proactivity:** **Signal Feeds** coalesce incoming updates (`SignalFold`) and run read-only fact checks (`FactScout`), surfacing concrete automation drafts for approval while strictly respecting quiet hours.

<a id="ada-film"></a>

https://github.com/user-attachments/assets/cbd93e75-459e-48ef-89e1-d1f8a91875ac

<p align="center">
  <sub><strong>Ada Film · River Light (0:56)</strong> — Ada remembers you wanted to shoot morning light by the river, checks your schedule, and composes an acoustic guitar tune for the walk.<br />
  <a href="https://xopc.ai/en#film-ada">Watch 1080p with captions on xopc.ai</a> ·
  <a href="https://xopc.ai/media/product/ada/v4/en-US/video.mp4">Original 1080p MP4</a></sub>
</p>

[Meet Ada](https://xopcai.github.io/xopc/personal-ai) · [Task delegation](https://xopcai.github.io/xopc/task-delegation) · [Task review](https://xopcai.github.io/xopc/task-review) · [Voice](https://xopcai.github.io/xopc/voice)

### 2. External coding agents & managed Git worktrees

Connect the coding CLIs you already subscribe to—**Claude Code**, **Codex**, and **Antigravity (AGY)**—directly into xopc as first-class agents in one click.

- **Reuse existing subscriptions & logins:** Connect local CLI accounts with live model discovery and usage/rate-limit visibility.
- **Isolated managed Git worktrees:** Delegated coding tasks run in zero-copy hydrated, locked Git worktrees with conservative garbage collection and a dedicated delivery UI—so background changes never clobber your active checkout.
- **Full xopc context, browser & media parity:** Injects a filtered collaboration brief and scoped progressive MCP access (`xopc_discover` / `xopc_call`) so external coding agents can read/write project notes, update tasks, emit A2UI interactive cards, send generated media, and inspect UI changes via xopc's built-in browser.
- **Two-way Session Handoff & remote approvals:** Plan with Ada, hand off distilled context to Claude Code or Codex, and hand results (with summary and changed files) right back to Ada—while approving edits from your phone or chat apps.

[External coding agents](https://xopcai.github.io/xopc/external-agents)

### 3. Built-in live browser, encrypted Vault & one-click takeover

Let your Agent handle real web workflows while you keep full visual and credential control.

- **Live visibility across devices:** Powered by Electron's native built-in browser (`WebContentsView`), managed Chrome runtime, and the Chrome extension—streamed in real time over H.264 WebRTC to desktop, web, iOS, Android, and HarmonyOS (beta).
- **Encrypted Credential Vault & two-tool safety protocol:** Structured form fills, logins, and OTPs go through `browser_request_input` backed by an **encrypted local Credential Vault** (secrets stay isolated from LLM prompts and WebViews). CAPTCHAs, QR codes, payments, and manual steps trigger `browser_takeover` so you can step in and hand control back in one click—even from mobile.
- **Site Playbooks & visual grounding:** Combines DOM delta observation, visual grounding, circuit breakers, and reusable Site Playbooks for reliable multi-step web tasks.

[Browser control & extension](https://xopcai.github.io/xopc/browser-extension)

### 4. Work Hub, Library & Living Spaces

Keep files, notes, schedules, and bespoke personal apps in one organized local workspace instead of scattering work across ephemeral threads.

- **Work Hub (Tasks · Projects · Automations) & Calendar:** Connect related chats, authorized folders, managed worktrees, recurring schedules, and run history under one Project context.
- **Library, global Notes & editable Workbooks:** Track multi-version deliverables in Library; edit global Notes with outlines, conflict recovery, and voice notes; open spreadsheets/workbooks in place, discuss cell ranges with AI, and review formula or value diffs before applying or exporting to Excel.
- **Living Spaces / Local Apps:** Turn recurring workflows or conversations into sandboxed personal micro-apps backed by local SQLite records and `@xopcai/extension-ui-sdk`. Optionally publish read-only/collaborative views via **`*.xopc.space` sharing and 1-click Remix *(preview)*** across web and mobile.

[Workspace walkthroughs](https://xopcai.github.io/xopc/workspace-guide) · [Projects, Tasks & Notes](https://xopcai.github.io/xopc/projects-tasks-notes)

### 5. Governed long-term memory

xopc builds a structured understanding of your goals, habits, active projects, and decisions over time—without turning everything into an opaque black box.

- **Facts vs. inferences with provenance:** Direct statements and explicit collaboration rules stay strictly separate from tentative inferences, each backed by traceable evidence and recency/reorganization guardrails.
- **Inspect, correct, or truly forget:** Review and edit what xopc knows at any time. Deleted memories are **tombstone-protected** so they are never silently re-learned.

[User understanding & privacy](https://xopcai.github.io/xopc/user-understanding)

### 6. Open models, bidirectional MCP & xopc Store

- **Any model you choose:** 23+ built-in cloud providers (BYOK or OAuth), custom OpenAI-compatible endpoints via `models.json`, or strictly on-device local models (Ollama, LM Studio, vLLM). [Models](https://xopcai.github.io/xopc/models)
- **Bidirectional MCP & sandboxed MCP Apps:** Connect outbound MCP servers (`stdio`, Streamable HTTP, SSE) with OAuth 2.1 and SEP-1865 sandboxed MCP Apps, *or* expose xopc's workspace, channels, and tools inbound (`xopc mcp serve`) to external terminals and IDEs. [MCP guide](https://xopcai.github.io/xopc/mcp)
- **Progressive Rich UI & xopc Store:** Interactive **A2UI v1.0** cards (charts, forms, approval cards—enabled by default), unified **xopc Store** for Skills & Connectors (with BYOK/custom fallback) across desktop, web, and mobile, plus in-chat image, voice, music, and video draft generation. [Skills](https://xopcai.github.io/xopc/skills) · [Automations](https://xopcai.github.io/xopc/automations) · [What's new](https://xopcai.github.io/xopc/whats-new)

---

## Two ways to start—and real things to try

Start **by talking with Ada** when an idea is still taking shape, or **open your Work Hub** when you already have files, spreadsheets, or code in hand. Both share the exact same memory, tasks, and local hub.

| Your goal | Try saying | What to check |
| --- | --- | --- |
| Plan an easy weekend | “I want to take my camera out this weekend, but only have half an hour. Put together a one-page plan.” | Timing, details to verify, and an editable plan |
| Resume a project | “Use this project's notes and tasks to explain what is blocked and suggest the next step.” | Sources, unresolved decisions, and concrete next action |
| Turn files into a report | “Combine these sales files into a summary workbook. Keep sources, formulas, and exceptions.” | Versioned file in Library, formula diffs, and flagged exceptions |
| Delegate coding safely | “Fix the flaky auth test in an isolated worktree and let me approve the diff from my phone.” | Isolated Git worktree, test proof, and delivery review card |
| Build a personal Space | “Turn our trip notes and budget into a personal itinerary Space I can check from my phone.” | Sandboxed Space with local SQLite records across desktop & mobile |

File work requires the relevant folder permissions, tools, or skills; voice, image generation, browser access, and external services require their own setup.

---

<a id="desktop-app"></a>
<a id="get-started"></a>
<a id="quick-start"></a>

## Get started

### 1. Desktop app (recommended — no Node.js required)

The desktop app bundles its own local Gateway, Node runtime, and Rust `xopc-link` daemon.

**macOS (Homebrew):**

```bash
brew install --cask xopcai/tap/xopc
```

**macOS, Windows, and Linux installers:**

1. [Download xopc](https://xopc.ai/en#download) for **macOS** (`.dmg`), **Windows** (`.exe`), or **Linux** (`.AppImage` / `.deb`).
2. Connect your own model API key, a local model service (Ollama, LM Studio, vLLM), or optionally XOPC Cloud.
3. Open **Ada** or **Work Hub**—try a small task, then add a real project folder or connect Claude Code / Codex / Antigravity.

[Desktop installation](https://xopcai.github.io/xopc/desktop-app) · [Configure your first model](https://xopcai.github.io/xopc/how-to/configure-first-model)

### 2. Terminal installation (CLI & TUI)

The installer scripts automatically provision an isolated **Node.js 26.12.1+** runtime if your system Node.js is older, without modifying your global Node installation.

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

Already running **Node.js 26.12.1+**? Install manually via `pnpm add -g @xopcai/xopc` or `npm install -g @xopcai/xopc`. See the [terminal quick start](https://xopcai.github.io/xopc/first-5-minutes) for mirrors, [Docker](https://xopcai.github.io/xopc/docker) (no local Node required), and troubleshooting.

### 3. Pair mobile, browser & messengers

- **Mobile app (iOS / Android / HarmonyOS beta):** Download from [xopc.ai](https://xopc.ai/en#mobile-download), open **Connect phone** on desktop, scan the QR code, and approve pairing on your computer. Connects P2P-first via **`xopc Link`** (with LAN, Tailscale, and HTTPS fallback). [Mobile setup](https://xopcai.github.io/xopc/mobile-app)
- **Chrome extension:** Open **Settings → Device access → Connect browser extension** to load the side panel with automatic local discovery. [Chrome extension guide](https://xopcai.github.io/xopc/browser-extension)
- **Messaging channels:** Connect WeChat, Feishu/Lark, DingTalk, WeCom, Telegram, Slack, or Discord under **Capabilities → Channels** (with 1-click auto-wake webhook setup available for Telegram, Slack, Feishu, and DingTalk on Cloud mode *(preview)*). [Channels guide](https://xopcai.github.io/xopc/channels/)

---

## Data, privacy & security

xopc handles personal context and real execution tools, so clear boundaries matter as much as model quality:

- **Local-first storage:** Core state, SQLite database, memory, sessions, and workspaces live under `~/.xopc/` on your machine by default. Connecting to XOPC Platform does not automatically upload your local database or workspace.
- **Model data boundaries:** Choosing a cloud model sends the request context (text, images, or audio) needed for that turn to that provider. For strictly on-device work, switch to a local model and review tool/source permissions.
- **Credential & UI isolation:** Browser logins use an encrypted local **Credential Vault** so raw secrets stay out of LLM context and sandboxed views. Spaces / Local Apps and MCP Apps run in isolated sandboxes with capability-scoped host permissions—never direct host shell access.
- **Explicit authority & untrusted inbound channels:** Enable only the folders, tools, connectors, and channels you need. Treat inbound messenger traffic as untrusted—use **pairing** or **allowlist** policies for DMs and allowlists for groups.
- **Human-in-the-loop for high-impact actions:** Execution confirmation depends on tool policy and authorized scope. Keep confirmation enabled before sending externally, deleting data, purchasing, or modifying accounts.

See [User understanding & privacy](./docs/user-understanding.md), [Channels security](https://xopcai.github.io/xopc/channels/), and [Configuration](https://xopcai.github.io/xopc/configuration).

---

## Documentation map

| You want to… | Guide |
| --- | --- |
| Meet Ada, voice calls & calm proactivity | [Meet Ada](https://xopcai.github.io/xopc/personal-ai) · [Voice](https://xopcai.github.io/xopc/voice) |
| Delegate, steer, and verify tasks | [Task delegation](https://xopcai.github.io/xopc/task-delegation) · [Task review](https://xopcai.github.io/xopc/task-review) |
| Work with Projects, Notes, Library & Workbooks | [Workspace guide](https://xopcai.github.io/xopc/workspace-guide) · [Projects, Tasks & Notes](https://xopcai.github.io/xopc/projects-tasks-notes) |
| Connect Claude Code, Codex & Antigravity | [External coding agents](https://xopcai.github.io/xopc/external-agents) |
| Pair phone, Chrome extension & 7 messengers | [Mobile app](https://xopcai.github.io/xopc/mobile-app) · [Chrome extension](https://xopcai.github.io/xopc/browser-extension) · [Channels](https://xopcai.github.io/xopc/channels/) · [Remote access](https://xopcai.github.io/xopc/remote-access) |
| Add models, Skills, MCP & Connectors | [Models](https://xopcai.github.io/xopc/models) · [Skills](https://xopcai.github.io/xopc/skills) · [MCP](https://xopcai.github.io/xopc/mcp) · [Connectors](https://xopcai.github.io/xopc/connectors/) |
| Configure, self-host, or extend xopc | [Configuration](https://xopcai.github.io/xopc/configuration) · [Docker](https://xopcai.github.io/xopc/docker) · [Extensions](https://xopcai.github.io/xopc/extensions) · [XOPC Platform](https://xopcai.github.io/xopc/platform) |
| Follow recent releases | [What's new](https://xopcai.github.io/xopc/whats-new) · [GitHub Releases](https://github.com/xopcai/xopc/releases) |

---

## FAQ

<details>
<summary><strong>Is xopc a hosted cloud service?</strong></summary>

No. xopc is open-source and **local-first**—by default it runs completely standalone on your own machine with all configuration and state under `~/.xopc/`. Optionally, you can self-host via Docker or connect to XOPC Cloud / Hybrid Cloud + Local Companion *(preview)* without migrating away from local ownership.
</details>

<details>
<summary><strong>Does local-first mean data never leaves my computer?</strong></summary>

Local-first describes where your durable state lives and who owns it. When you choose a cloud LLM provider, the context required for that request is sent to that provider. Switch to a local model (Ollama, LM Studio, vLLM) whenever work must remain strictly on-device.
</details>

<details>
<summary><strong>How does mobile sync work without setting up a VPN or port forwarding?</strong></summary>

xopc embeds a lightweight Rust P2P transport (**`xopc Link`**, built on Iroh QUIC) inside desktop, Gateway, and mobile clients. After QR pairing and desktop approval, your phone routes P2P-first (with automatic LAN discovery, Wi-Fi↔5G connection migration, and Tailscale / HTTPS fallback) without manual firewall or VPN configuration.
</details>

<details>
<summary><strong>What happens when my laptop goes to sleep?</strong></summary>

In Local Standalone mode, mobile apps and channels connect to your running computer—so putting the computer to sleep pauses remote access (though mobile queues offline drafts and retries automatically, and desktop offers lid-closed keep-awake for overnight runs). If you want 24/7 availability while your laptop is closed, run xopc on a self-hosted always-on machine/Docker host or use the optional **Hybrid Cloud + Local Companion *(preview)*** mode.
</details>

<details>
<summary><strong>Does xopc remember everything about me automatically?</strong></summary>

No. User understanding is transparent and governed: direct facts and tentative inferences stay separate, you can inspect, confirm, edit, or delete entries anytime, and deleted items are tombstone-protected against silent re-learning. Passwords and tokens belong in the encrypted Credential Vault—never in memory.
</details>

<details>
<summary><strong>Do I need a paid cloud model?</strong></summary>

No. Bring your own API keys, reuse existing CLI subscriptions through external coding agents (Claude Code, Codex, Antigravity), or run local models (Ollama, LM Studio, vLLM).
</details>

---

## Community

Join the xopc community to ask questions, share workflows and Spaces, and help shape the project.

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
pnpm install
pnpm run dev:init               # initialize isolated ~/.xopc-dev (port 18791)
pnpm run dev:gateway            # foreground dev Gateway
pnpm run dev -- <command>       # dev CLI via tsx (e.g. gateway status)
pnpm run build && pnpm run test:all && pnpm run lint
```

**[AGENTS.md](./AGENTS.md)** · **[CONTRIBUTING.md](./CONTRIBUTING.md)**

**Issues:** [Bug report](https://github.com/xopcai/xopc/issues/new?template=bug_report.yml) · [Feature request](https://github.com/xopcai/xopc/issues/new?template=feature_request.yml) · [Q&A Discussions](https://github.com/xopcai/xopc/discussions/categories/q-a) · [Security advisory](https://github.com/xopcai/xopc/security/advisories/new) (not public issues)

**Tech stack:** TypeScript, Node.js ≥ 26.12.1, pnpm workspace, SQLite; built-in LLM & agent runtime via `@earendil-works/pi-ai` and `@earendil-works/pi-agent-core`; **Rust** native networking & voice media engine (`xopc-link` / Iroh QUIC, `xopc-net-core`, `xopc-voice-media`); React + Vite + Tailwind v4 gateway console; Electron desktop; native iOS, Android, and HarmonyOS (beta) clients.

## Credits

- LLM layer: [@earendil-works/pi-ai](https://github.com/earendil-works/pi-mono) · Agent runtime: [@earendil-works/pi-agent-core](https://github.com/earendil-works/pi-mono)
- User understanding: inspired by [OpenWiki](https://github.com/langchain-ai/openwiki)'s evidence-to-knowledge approach, reimplemented as a native XOPC capability with governed synthesis and per-turn context planning — see [User understanding](./docs/user-understanding.md)
- Inspired by [openclaw/openclaw](https://github.com/openclaw/openclaw) and [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)

## Code signing policy

Windows signing application status, proposed roles, and desktop privacy disclosures are documented in the [Code signing policy](./docs/code-signing.md). Current downloads are not SignPath-signed.

---

<p align="center"><sub>Made with care by <a href="https://github.com/xopcai">xopcai</a> · <a href="https://xopc.ai">xopc.ai</a></sub></p>
