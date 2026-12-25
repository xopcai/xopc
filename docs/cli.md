# CLI commands

Run `xopc` with no command to open the terminal interface. Use subcommands for setup, scripting, maintenance, and diagnosis.

## Basics

```bash
xopc --help
xopc <command> --help
xopc --version
```

Global options such as `--config <path>` and `--workspace <path>` select a different configuration or workspace for that invocation. Prefer [profiles](#profiles-and-paths) when you need a reusable isolated setup.

## Command overview

| Command | Description |
| --- | --- |
| `init` | Advanced / scripting. Initialize state, configuration, and the Agent workspace |
| `setup` | Advanced / scripting. Create the base configuration and workspace without the model wizard |
| `profile` | Manage separate xopc state profiles |
| `backup` | Create, verify, and restore encrypted offline state backups |
| `onboard` | Main first-run path (`xopc onboard --quick`) |
| `channels` | Configure messaging channels and pairing |
| `auth` | Manage authentication credentials |
| `agent` | Send one message or start interactive Agent chat |
| `tui` | Open the full-screen terminal interface |
| `resume` | Resume a previous TUI Session |
| `tunnel` | Manage public tunnel access |
| `gateway` | Run and manage the Gateway |
| `device-host` | Publish configured device-local MCP capabilities to a Gateway |
| `sandbox-host` | Connect an isolated stateless sandbox workspace daemon to a Gateway |
| `mcp` | Configure MCP connections or serve Gateway capabilities |
| `history` | Export Session history for external tools such as ctx |
| `import` | Select Skills, context, and Projects to import from another AI app |
| `session` | List and manage Sessions |
| `project` | Manage long-running Projects |
| `doctor` | Diagnose installation, data, and security issues |
| `support` | Create a redacted diagnostic report for an xopc problem |
| `runtime` | Manage Node.js and Python tool runtimes |
| `platform` | Connect to XOPC Cloud or an enterprise platform |
| `update` | Check for and install updates |
| `docs` | Print a CLI and MCP reference for the installed xopc version |
| `logs` | Query and follow logs |
| `config` | Read, edit, and validate configuration |
| `image` | Inspect image provider availability |
| `models` | List models and choose defaults |
| `providers` | Manage provider credentials |
| `voice` | Configure text-to-speech output |
| `search` | Configure web-search providers |
| `skills` | Install, configure, audit, and test Skills |
| `connectors` | Browse and install connector capabilities |
| `app` | Verify and package local apps (`type=app`) |
| `tailscale` | Inspect Tailscale access status |
| `browser` | Diagnose browser control and install the Chrome extension bridge |
| `agents` | Create, list, and remove Agents |
| `extensions` | Install and manage extensions |

This table follows the current top-level `xopc --help`. Run the command's own `--help` for available options and examples.

`onboard` is the main path. Use `xopc doctor --fix` to repair a missing config file or state directory. `init` and `setup` are for scripts and other advanced use.

## Common tasks

```bash
# First setup
xopc onboard --quick

# Start or send Chat
xopc
xopc agent -m "Summarize this folder"

# Model status
xopc providers list
xopc models status

# Gateway
xopc gateway
xopc gateway health

# Platform connection
xopc platform status
xopc platform connect https://xopc.example.com

# Configuration and diagnostics
xopc config validate
xopc doctor
xopc doctor --fix
xopc logs tail

# Offline backup after stopping the Gateway
xopc backup create --output /secure/xopc-backup --passphrase-file /secure/passphrase
```

To make XOPC Sessions searchable in ctx, see [Export history to ctx](./ctx-history.md).

Platform connection, discovery, and runtime registration are documented in [XOPC Platform](./platform.md).

Backup prerequisites, verification, and restoration are documented in [Back up and restore xopc](./backup.md).

## Profiles and paths

Profiles keep separate state, Agents, credentials, and Sessions for different contexts. Run `xopc profile --help` to create or select one. Always confirm the active paths when a command appears to use different data:

```bash
xopc profile list
xopc config path
```

## Script-friendly output

Run `xopc docs agents` for a Markdown reference to the installed CLI and MCP capabilities. Use `xopc docs agents --json` to read the same reference in scripts.

Commands that support `--json` should be preferred in scripts. Check exit status, avoid parsing human tables, and never print unmasked credentials. Use `--help` on the exact command to confirm its JSON support.

## Safety

- Read confirmation prompts before deletion, cleanup, token rotation, or update actions.
- Avoid passing secrets directly on the command line on shared systems.
- Verify the current profile, Agent, workspace, and Gateway before commands with external side effects.
- Use `--help` from the installed version; online documentation may describe a newer release.
