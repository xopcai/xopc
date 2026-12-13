# External Coding Agents (Claude Code, Codex & Antigravity)

Bring the coding CLIs you already subscribe to — **Claude Code**, **Codex**, and **Antigravity (AGY)** — directly into xopc as first-class agents.

## Why connect external agents in xopc?

Using Claude Code, Codex, or Antigravity inside xopc adds four capabilities you do not get from a standalone terminal:

1. **Reuse your existing subscriptions.** Run directly against your local CLI login (ChatGPT / OpenAI, Claude, or Google OAuth) with live model discovery and usage/rate-limit visibility.
2. **Memory, project context, and built-in browser.** xopc automatically injects a warm collaboration brief (with sensitive memories filtered out) and mounts scoped built-in MCP tools so external agents can read/write your notes, tasks, project context, and even drive xopc's built-in browser (`browser_use`).
3. **Delegate and approve from anywhere.** Control your computer's Claude Code, Codex, or Antigravity from the xopc mobile app (over `xopc Link`) or from WeChat, Feishu/Lark, DingTalk, WeCom, Telegram, Slack, and Discord — including real-time progress and interactive action approval cards.
4. **Seamless Session Handoff with Ada.** Brainstorm requirements, research a topic, or break down a plan with Ada, then hand off the conversation context to Claude Code or Codex in one click without copy-pasting background.

## Connect in one click

xopc automatically detects local CLIs on your machine and offers one-click connection across four entry points:

- **Chat & Home composer:** Open the agent selector in the composer toolbar and click **Connect** under *Detected locally · Quick connect*, or choose **Connect Claude Code, Codex, or Antigravity**.
- **Agents directory:** Open **Capabilities → Agents → External coding** (or press `Cmd/Ctrl + K` and search *Connect external agents*). Ready CLIs connect in one click; signed-out CLIs support inline OAuth, device-code, or API-key login right inside the card.
- **Projects:** Open a project's **Settings** tab to connect a detected external agent and bind it as that project's default agent.
- **First-run onboarding:** During project setup, detected CLIs can be connected, bound to new projects, and have their existing skills/rules synced automatically.

## Three high-value workflows

### 1. Fix a bug and approve edits from your phone or chat app

1. Connect a messaging channel ([Channels](/channels/)) or pair the [Mobile app](/mobile-app).
2. Route that channel or start a chat with your connected **Claude Code** or **Codex** agent.
3. Ask it to investigate a failing test or apply a fix. When permission mode requires confirmation, tap **Approve** right from your phone or chat app.

### 2. Plan with Ada, implement with Codex or Claude Code

1. Discuss a feature spec or review meeting notes with **Ada** (using your governed personal memory).
2. Switch the agent selector in the composer to **Claude Code** or **Codex**.
3. Choose **Carry context** in the Session Handoff dialog to launch a coding session preloaded with the distilled context.

### 3. Let your coding agent read notes, update tasks, and inspect web pages

Set **xopc context & memory access** to **Read & write** (recommended) or **Read-only** on your external agent. During each turn, xopc issues a short-lived, scoped local MCP grant so the coding agent can inspect project notes, update task status, and verify UI changes through xopc's browser tools.

## Connect External Agents vs. xopc MCP Server

These two features are complementary — pick the direction that matches your workflow:

| Direction | Where to configure | What it does |
| --- | --- | --- |
| **Connect external agents (Inbound)** | **Capabilities → Agents → External coding** | Run Claude Code, Codex, or Antigravity *inside xopc* (desktop, web, mobile, and messaging channels). |
| **xopc MCP Server (Outbound)** | **Settings → MCP Server** ([MCP guide](/mcp)) | Expose xopc's channels, notes, and tools so an *external* terminal or IDE (Claude Code, Cursor, Codex) can call into xopc. |
