# Desktop app

The desktop app is the primary local home for xopc. It includes the Gateway console, starts the local service when needed, and brings conversation, user understanding, Projects, Tasks, models, permissions, and run history into one place without keeping a terminal open.

<LaunchFilm />

## Install

The desktop app bundles its own local Gateway and runtime, so you do **not** need Node.js installed.

### macOS via Homebrew

```bash
brew install --cask xopcai/tap/xopc
```

To upgrade later via Homebrew:

```bash
brew upgrade --cask xopc
```

### Direct installers (macOS, Windows, Linux)

1. Open the [xopc.ai download page](https://xopc.ai/en#download).
2. Choose your platform and download the newest package for your computer.
3. Install and launch **xopc**.

| Platform | Package |
| --- | --- |
| macOS | Homebrew (`brew install --cask xopcai/tap/xopc`) or `.dmg` |
| Windows | `.exe` matching your x64 or ARM64 system |
| Linux | `.AppImage` or `.deb` |

On macOS, move xopc to **Applications** (handled automatically by Homebrew). On Windows, run the installer. On Linux, install the `.deb` or allow the `.AppImage` to run.

Release notes and direct historical artifacts remain available on [GitHub Releases](https://github.com/xopcai/xopc/releases).

## First run

<!-- Screenshot placeholder: /screenshots/desktop-first-run.png -->

1. Wait for the local Gateway to become ready.
2. Follow the model setup screen and connect one provider.
3. Open **Chat** and keep the default Agent selected.
4. Send: `Reply with “xopc is ready” and tell me which model you are using.`

<!-- Screenshot placeholder: /screenshots/first-chat.png -->

Once that reply succeeds, the core setup is complete. Add channels, remote access, browser automation, or more Agents one at a time.

For provider choices and credential methods, see [Configure a model](./how-to/configure-first-model.md).

### Start getting acquainted

After the model connection works, give xopc one real direction:

```text
One thing I want to move forward this week is ____.
Help me clarify the outcome and identify the smallest credible next step.
```

Some releases also show experimental **Connect recent work** onboarding. This flow analyzes only folders you select, uses a bounded read-only scope, and shows evidence for its next-step suggestions. On macOS it may separately request access to Apple Notes, Calendar, and Reminders. Each permission is optional; you can skip the flow and begin with conversation.

Open **You** to inspect automatically maintained understanding, edit it, or delete it. See [User model and memory](./user-understanding.md).

## Find common features

| You want to… | Open |
| --- | --- |
| Review or correct what xopc knows | **User model** |
| Start or resume a conversation | **Chat** |
| Create and edit agents | **Agents** |
| Organize ongoing work | **Projects** or **Tasks** |
| Connect Telegram, Weixin, or Feishu | **Channels** |
| Inspect a problem | **Settings → Logs** |
| Pair another device | **Settings → Remote access** |
| Check for updates | **Settings → Gateway** |

The desktop app and terminal commands use the same xopc data by default, so you can start in the app and later run `xopc`, `xopc agent`, or `xopc gateway` without creating a separate setup.

## Check connected devices

Open **Capability Center → Device connections** to see the computers and phones connected to the Gateway and the capabilities each reports. On the computer where files are stored, you can grant or revoke read access to selected folders and choose which paired phones can use that access in chat. [Mobile pairing](./mobile-app.md)

## Capture a screenshot from the keyboard

Open **Settings → Keyboard shortcuts → Screenshot shortcut** to change the shortcut. It opens the system capture tool. Select a region, then paste the image from your clipboard into chat.

## Data and privacy

xopc stores its configuration, local database, Agents, and workspaces under `~/.xopc/` by default. Model requests still go to the provider you choose unless you use a local model.

Read [Data and file locations](./workspace.md) for backup and path details. Local storage does not prevent selected context from being sent to a configured cloud model. Use a local model when a task must remain on-device. Do not include keys, tokens, private chats, or personal paths in screenshots.

## Code signing policy

Windows signing application status and network disclosures are in the [Code signing policy](./code-signing.md). Windows v0.0.439 installers are unsigned. SignPath signing is not yet active.

## Uninstall

On Windows, close xopc and open **Settings → Apps → Installed apps → xopc → Uninstall**. On macOS, quit xopc and either run `brew uninstall --cask xopc` (if installed via Homebrew) or remove it from Applications. On Linux, use your package manager for a `.deb` installation, or remove the AppImage and shortcuts you created.

Removing the app does not necessarily remove its data. The default `~/.xopc` directory is shared with the CLI and can also be used by another Gateway process. Back it up and stop other owners before deliberately removing data. Uninstalling this desktop app does not delete a remote server's database or revoke its external service credentials.

Installation registers the `xopc` URL protocol, shortcuts, and Windows Open With entries. Optional login/background service settings and remote access can affect system configuration; review those settings before enabling them. The Windows Open With registration does not change existing default file associations.

## Troubleshooting

On Windows, closing the window keeps xopc in the background. To exit completely, use **Quit** in the system tray menu. The installer requests a full exit before replacing files. If a task confirmation appears, approve it to continue. If xopc still runs, retry after quitting from the tray; force close only if you accept losing running tasks. For older versions or elevated instances, exit the app manually in Task Manager. If PowerShell or process inspection is blocked, installation stops rather than guessing which processes to terminate.

Upgrade checks include the previous installation directories and packaged helper processes, even if the main window has already exited. Installation diagnostics are saved to `%TEMP%\xopc-install-<installer-pid>.log`; previous-version uninstall failures report their own phase and exit code. For regression verification, run `node scripts/verify-windows-installer-upgrade.mjs` on Windows, or add `--compile-only` to compile its legacy and current NSIS fixtures on another platform. Fixtures use an isolated temporary directory and registry key.

| Symptom | What to do |
| --- | --- |
| The Gateway does not start | Close other xopc windows, relaunch, and check whether the configured port is already in use |
| Model setup fails | Re-enter the credential, check the selected model, then follow [Configure a model](./how-to/configure-first-model.md) |
| The window opens but content stays blank | Restart the app; on Windows, install current graphics drivers |
| A channel or phone cannot connect | Confirm local chat works, then review [Channels](./channels/index.md) or [Remote access](./remote-access.md) |

If the problem remains, run `xopc doctor` in a terminal and follow [Troubleshooting](./how-to/diagnose-broken-setup.md).
