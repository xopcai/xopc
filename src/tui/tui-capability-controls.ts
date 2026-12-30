import type { McpAuthorization } from '../agent/mcp/connection-setup.js';
import type { TuiBackend } from './tui-backend.js';
import type { TuiManagementCommand } from './tui-management.js';

export function createCapabilityControls(context: {
  client: TuiBackend; conversationId: () => string; sessionVersion: () => number;
  choose: (title: string, choices: string[]) => Promise<string | undefined>;
  input: (title: string) => Promise<string | undefined>;
  show: (title: string, content: string) => void;
}) {
  return async (kind: 'mcp', args: string) => {
    const conversationId = context.conversationId(), version = context.sessionVersion();
    const current = () => version === context.sessionVersion();
    const run = (command: TuiManagementCommand) => context.client.manageCapability(conversationId, command);
    const view = (title: string, data: unknown) => { if (current()) context.show(title, typeof data === 'string' ? data : JSON.stringify(data, null, 2)); };
    const confirm = async (title: string) => current() && await context.choose(title, ['Cancel', 'Confirm']) === 'Confirm' && current();
    const auth = async (initial: McpAuthorization) => {
      let attempt: McpAuthorization | null = initial;
      try {
        while (current() && attempt && ['starting', 'authorizing'].includes(attempt.state)) {
          const choice = await context.choose(`MCP sign-in [${attempt.state}]${attempt.authorizationUrl ? `\nOpen in your browser:\n${attempt.authorizationUrl}` : ''}`,
            ['Refresh status', ...(attempt.acceptsRedirect ? ['Paste callback URL'] : []), 'Cancel sign-in']);
          if (!choice || choice === 'Cancel sign-in' || !current()) { await run({ action: 'mcp.cancel', id: initial.id }); return; }
          if (choice === 'Paste callback URL') {
            const url = await context.input('Paste the callback URL from your browser');
            if (url && current()) await run({ action: 'mcp.redirect', id: initial.id, url });
          }
          attempt = await run({ action: 'mcp.auth', id: initial.id }) as McpAuthorization | null;
        }
        view('MCP sign-in', attempt);
      } finally {
        if (!current()) await run({ action: 'mcp.cancel', id: initial.id });
      }
    };
    let [action, ...remaining] = args.trim().split(/\s+/);
    let id = remaining.join(' ');
    if (!args.trim()) {
      const items = await context.client.listCapabilities(conversationId, kind);
      if (!current()) return;
      if (!items.length) { view('MCP connections', 'No configured MCP servers.'); return; }
      const choices = items.map(item => `${item.id} [${item.state}] ${item.description}`);
      const choice = await context.choose('MCP connections', choices);
      if (!choice || !current()) return;
      id = items[choices.indexOf(choice)]!.id;
      action = await context.choose(id, ['probe', 'tools', 'login', 'logout']) ?? '';
    }
    if (!action || !id || !current()) return;
    if (action === 'probe' || action === 'tools') view(`MCP ${action}: ${id}`, await run({ action: `mcp.${action}`, id }));
    else if (action === 'login') await auth(await run({ action: 'mcp.login', id }) as McpAuthorization);
    else if (action === 'logout') { if (await confirm(`Remove the saved MCP authorization for ${id}?`)) await run({ action: 'mcp.logout', id }); }
    else throw new Error('Usage: /mcp [probe|tools|login|logout] <server-id>');
  };
}
