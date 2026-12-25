import { Command } from 'commander';

import pkg from '../../../package.json' with { type: 'json' };
import { MCP_TOOLSETS, listMcpProductTools } from '../../mcp/product-tools.js';
import { MCP_AGENT_CLIENTS } from '../../mcp/client-setup.js';
import { XOPC_USE_MODES } from '../../agent/tools/xopc-use-shared.js';
import { ROOT_HELP_COMMANDS } from '../command-manifest.js';
import { CLI_EXIT } from '../utils/agent-cli.js';
import { register, type CLIContext } from '../registry.js';

export interface AgentDocsPayload {
  version: string;
  exitCodes: Record<string, number>;
  conventions: {
    jsonOutput: string;
    destructiveSafety: string;
    idempotency: string;
    externalMcpSetup: string;
  };
  mcpToolsets: Array<{ id: string; label: string; includesWrite: boolean; toolCount: number }>;
  supportedMcpClients: readonly string[];
  xopcUseModes: readonly string[];
  keyCommands: Array<{ name: string; description: string }>;
}

export function buildAgentDocsPayload(): AgentDocsPayload {
  const mcpToolsets = [
    ...MCP_TOOLSETS.map((t) => ({
      id: t.id,
      label: t.label,
      includesWrite: t.includesWrite,
      toolCount: t.capabilityIds.length,
    })),
    {
      id: 'full-read',
      label: 'Full Workspace Read-Only',
      includesWrite: false,
      toolCount: listMcpProductTools(false).length,
    },
    {
      id: 'full-write',
      label: 'Full Workspace Read & Write',
      includesWrite: true,
      toolCount: listMcpProductTools(true).length,
    },
  ];

  return {
    version: pkg.version,
    exitCodes: { ...CLI_EXIT },
    conventions: {
      jsonOutput: 'Pass --json for pure parseable JSON on stdout; notices and warnings are written to stderr and console logger output is suppressed automatically.',
      destructiveSafety: 'Destructive commands refuse to execute without a TTY unless --yes (or --force where supported) is passed after user confirmation.',
      idempotency: 'Create commands (agents add, project new/create, profile create, mcp grant) accept --if-not-exists; MCP write tools require a stable idempotencyKey.',
      externalMcpSetup: 'Run `xopc mcp setup` to auto-detect and configure Claude Code, Cursor, Codex, or Claude Desktop.',
    },
    mcpToolsets,
    supportedMcpClients: MCP_AGENT_CLIENTS,
    xopcUseModes: XOPC_USE_MODES,
    keyCommands: ROOT_HELP_COMMANDS.filter((c) => c.name !== 'help [command]'),
  };
}

export function renderAgentDocsMarkdown(payload: AgentDocsPayload): string {
  const lines: string[] = [
    `# xopc Agent Reference (v${payload.version})`,
    '',
    'Generated dynamically from the installed xopc CLI & capability catalog.',
    '',
    '## Conventions',
    `- **JSON output**: ${payload.conventions.jsonOutput}`,
    `- **Destructive safety**: ${payload.conventions.destructiveSafety}`,
    `- **Safe retries**: ${payload.conventions.idempotency}`,
    `- **External coding-agent setup**: ${payload.conventions.externalMcpSetup}`,
    '',
    '## Exit Codes',
    '| Code | Meaning | Recommended Agent Action |',
    '| --- | --- | --- |',
    `| ${CLI_EXIT.OK} | Success | Continue |`,
    `| ${CLI_EXIT.INVALID_INPUT} | Bad input / confirmation required | Fix arguments or ask user before passing \`--yes\` |`,
    `| ${CLI_EXIT.AUTH} | Auth required / cancelled | Ask user to authenticate or confirm |`,
    `| ${CLI_EXIT.NOT_FOUND} | Resource not found | Run the corresponding \`list\` command to discover valid IDs |`,
    `| ${CLI_EXIT.CONFLICT} | Resource conflict | Re-read state or retry with \`--if-not-exists\` |`,
    `| ${CLI_EXIT.TIMEOUT} | Timed out | Wait or narrow query |`,
    `| ${CLI_EXIT.UNAVAILABLE} | Service / Gateway unavailable | Check \`xopc gateway status --json\` or \`xopc doctor --json\` |`,
    `| ${CLI_EXIT.RATE_LIMITED} | Rate limited | Back off and retry |`,
    '',
    '## Quick Workflows',
    '- Connect coding agents: `xopc mcp setup` (auto-detects Claude Code, Cursor, Codex, Claude Desktop)',
    '- Health & incident triage: `xopc doctor --investigate --json`',
    '- Project overview: `xopc project overview <id-or-slug> --json`',
    '- Session inspection: `xopc session list --json` -> `xopc session info <key> --json`',
    '- Log query: `xopc logs query --level error --limit 50 --json`',
    '',
    '## MCP Toolsets (`xopc mcp grant --toolset <id>`)',
    ...payload.mcpToolsets.map(
      (t) => `- \`${t.id}\` (${t.toolCount} tools, ${t.includesWrite ? 'read+write' : 'read-only'}): ${t.label}`,
    ),
    '',
    '## `xopc_use` Modes',
    payload.xopcUseModes.map((m) => `\`${m}\``).join(', '),
    '',
    '## Installed CLI Commands',
    ...payload.keyCommands.map((c) => `- \`xopc ${c.name}\` — ${c.description}`),
  ];
  return lines.join('\n');
}

function createDocsCommand(_ctx: CLIContext): Command {
  const command = new Command('docs').description('Print generated documentation matched to the installed xopc version');

  command
    .command('agents')
    .description('Print a concise, version-matched CLI & MCP reference for coding agents')
    .option('--json', 'Output structured JSON reference', false)
    .action((options: { json?: boolean }) => {
      const payload = buildAgentDocsPayload();
      if (options.json) {
        console.log(JSON.stringify(payload, null, 2));
        return;
      }
      console.log(renderAgentDocsMarkdown(payload));
    });

  return command;
}

register({
  id: 'docs',
  name: 'docs',
  description: 'Print generated documentation matched to the installed xopc version',
  factory: createDocsCommand,
  metadata: {
    category: 'utility',
    examples: ['xopc docs agents', 'xopc docs agents --json'],
  },
});
