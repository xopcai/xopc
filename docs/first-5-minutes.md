# Terminal quick start

This is the shortest path from a new installation to a working terminal conversation.

## 1. Install xopc

On macOS, Linux, WSL2, or Termux (recommended — automatically sets up an isolated **Node.js 26.12.1+** runtime if your system Node is older):

```bash
curl -fsSL https://xopc.ai/install.sh | bash
```

On Windows PowerShell:

```powershell
irm https://xopc.ai/install.ps1 | iex
```

If you prefer the macOS desktop app instead of a standalone CLI (no Node.js required):

```bash
brew install --cask xopcai/tap/xopc
```

Only if **Node.js 26.12.1+** is already active in your shell, you can also install manually via npm or pnpm:

```bash
pnpm add -g @xopcai/xopc
# or
npm install -g @xopcai/xopc
```

> Prefer not to install Node.js 26.12.1+ locally? Use the installer script above, the [desktop app](./desktop-app.md), or [Docker](./docker.md).

Confirm that the command is available:

```bash
xopc --version
```

## 2. Connect one model

Run the short setup wizard:

```bash
xopc onboard --quick
```

Choose one provider, enter its credential, and select a model. Gateway, channels, skills, and additional Agents can wait.

## 3. Start chatting

```bash
xopc
```

Send a small verification prompt:

```text
Reply with “xopc is ready” and tell me which model you are using.
```

Exit with the key shown in the TUI help. The Session is saved, so you can resume it later with `xopc resume`.

## 4. Start with one important thing

Give xopc one real direction without expecting it to know you already:

```text
One thing I want to move forward this week is ____.
Ask only for missing context, help me define what done means,
and propose the smallest credible next action.
```

The agent can use enabled tools and your workspace when the task requires them. It should ask before actions that need missing access or credentials. Review any proposed long-term understanding instead of assuming every message should be remembered.

## If it does not work

```bash
xopc models status
xopc doctor
xopc logs tail
```

- If no provider is configured, follow [Configure a model](./how-to/configure-first-model.md).
- If the config file or state directory is missing, run `xopc doctor --fix`.
- If the command is not found, open a new terminal and verify that the installer added xopc to `PATH`.
- If the model rejects the request, verify the key, model name, account balance, and network access.

Continue with [User understanding](./user-understanding.md), [Chat and sessions](./session.md), or open the browser console with `xopc gateway`.
