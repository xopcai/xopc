# Get started with xopc

xopc is an open-source, local-first personal AI agent for work and everyday life. It keeps governed memory on your machine, delegates tasks for verifiable deliverables, supports live browser automation with one-click takeover, and syncs across desktop, mobile, and messengers. Start with the desktop app, connect one model, then talk with Ada or open your workspace for files and projects.

## Choose a model and a starting point

| Model route | What you need |
| --- | --- |
| XOPC Cloud | Sign in during onboarding to configure available chat, image, and voice services automatically |
| Your API key | Connect a supported provider and choose a model |
| Local model | Start and connect a compatible local model service such as Ollama |

Once the model works, [talk with Ada](./personal-ai.md) or go directly to [files and projects](./workspace-guide.md). XOPC Cloud onboarding configures available image and voice services and enables supported realtime voice modes, while preserving existing explicit settings. Automatic reply playback stays off by default. Other model providers need their own compatible service configuration.

## Choose how to start

| If you prefer… | Start with |
| --- | --- |
| A desktop application (macOS via Homebrew) | `brew install --cask xopcai/tap/xopc` |
| A desktop application (macOS, Windows, Linux) | [Download from xopc.ai](https://xopc.ai/en#download) |
| A terminal | [Terminal quick start](./first-5-minutes.md) |
| A self-hosted container | [Docker](./docker.md) |

The desktop app is the simplest choice for most people and bundles its own runtime (no Node.js required). See the [desktop guide](./desktop-app.md) for installation details. Terminal and Docker use the same configuration and can be added later.

## What you need

- An XOPC Cloud account, a supported provider API key, or a local model server such as Ollama.
- **No Node.js required** for the desktop app, Docker, or the one-line installer scripts (`install.sh` / `install.ps1` manage Node.js 26.12.1+ automatically). Node.js 26.12.1+ is only needed if you install `@xopcai/xopc` manually with `npm` or `pnpm`.
- Docker only when choosing the container installation.

You do not need to configure channels, tools, extra Agents, or remote access before the first chat.

## Your first successful setup

1. [Download](https://xopc.ai/en#download), install, and open xopc using one of the options above.
2. Add one model provider. In the desktop or web console, follow the model setup screen. In a terminal, run `xopc onboard --quick`.
3. Open **Chat** or run `xopc`.
4. Send: `Reply with “xopc is ready” and tell me which model you are using.`

The setup is complete when the agent replies without a credential or connection error.

If it does not, run `xopc doctor` and continue with [Troubleshooting](./how-to/diagnose-broken-setup.md).

## Give it something real

Once the connection works, skip the feature tour and give xopc one meaningful direction:

```text
One thing I want to move forward this week is ____.
Help me clarify the outcome and choose the smallest credible next step.
Do not remember anything long-term unless I can review it.
```

When the user model is enabled, ordinary understanding is maintained automatically. Open **You** to inspect, edit, or delete it. See [User model and memory](./user-understanding.md).

Some desktop releases also offer experimental **Connect recent work** onboarding. It analyzes only folders you select, within a bounded read-only scope, and shows evidence-backed next steps. On macOS it may separately request access to Apple Notes, Calendar, and Reminders. Skip it if you prefer to begin with conversation.

## Learn the main parts as you need them

| Part | What it is for | Guide |
| --- | --- | --- |
| User model | Reviewable assertions, goals, priority windows, collaboration rules, and knowledge | [User model and memory](./user-understanding.md) |
| Session | A conversation you can return to from any connected client | [Chat and sessions](./session.md) |
| Agent | A named agent with its own role, model choices, tools, and workspace | [Agents](./routing-system.md) |
| Project and Task | Long-running work with an explicit result, status, and next action | [Projects, Tasks, and Notes](./projects-tasks-notes.md) |
| Automation | A schedule, webhook, or manual trigger that starts work | [Automations](./automations.md) |
| Browser automation | Live built-in browser control with approvals and one-click takeover | [Browser extension](./browser-extension.md) |
| Mobile & Remote access | Pair iOS, Android, or HarmonyOS over embedded P2P `xopc Link` or remote tunnels | [Mobile app](./mobile-app.md) |
| Channel | WeChat, Feishu/Lark, DingTalk, WeCom, Telegram, Slack, or Discord access to the same agent | [Channels](./channels/index.md) |


## Recommended next steps

1. Read [Product philosophy](./product.md) to understand the intended trust and initiative model.
2. Review [Data and file locations](./workspace.md) so you know what is stored locally.
3. Read [Models and providers](./models.md) before adding a second model, especially if personal context may be sent to a cloud provider.
4. Configure [remote access](./remote-access.md) only if another device must reach the Gateway.
5. Connect a [channel](./channels/index.md) after local chat works.

## Where configuration lives

The default xopc state directory is `~/.xopc/`. The main configuration file is `~/.xopc/xopc.json`. Use these commands instead of finding the file manually:

```bash
xopc config path
xopc config validate
xopc config show
```

`config show` masks sensitive values. Never paste API keys, Gateway tokens, or bot tokens into an issue or screenshot.

## Start from the current experience

[Meet Ada](./personal-ai.md) · [Delegate and receive results](./task-delegation.md) · [Work with files and projects](./workspace-guide.md) · [Task acceptance](./task-review.md).
