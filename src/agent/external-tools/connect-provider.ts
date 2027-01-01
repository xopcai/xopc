import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { Config } from '../../config/schema.js';
import { channelTool, connectClient, connectEnabled, managedSlackId } from '../../connectors/managed-slack.js';
import { connectorPrincipalForSession } from '../../connectors/principal.js';
import { connectionBindings, connectorObjectiveScope } from '../../storage/sqlite/connection-wait-repository.js';
import { getSessionInputById, getSessionInputState } from '../../storage/sqlite/session-input-repository.js';
import type { ExternalToolExecutionContext, ExternalToolProvider } from './types.js';

const hit = {
  source: 'xopc_connect' as const, namespace: 'slack', toolRef: 'xopc_connect:slack:' + channelTool,
  title: 'Slack · List public channels', summary: 'List public Slack channels in the selected workspace. 列出 Slack 公开频道。',
};

export function matchesManagedSlack(query: string) {
  return /slack/i.test(query) && !/composio|messages?|mentions?|private|send|files?|history|replies|消息|提及|提到|私聊|发送|文件|历史/i.test(query)
    && (/channels?|频道|connect|连接|授权/i.test(query) || /^\s*slack\s*$/i.test(query));
}

export class ConnectProvider implements ExternalToolProvider {
  readonly source = hit.source;
  constructor(private readonly config: () => Config | undefined, private readonly conversation: () => string | undefined) {}

  private async resolve(signal?: AbortSignal) {
    const config = this.config();
    const conversation = this.conversation();
    if (!conversation || !connectEnabled(config)) return;
    const principal = connectorPrincipalForSession(conversation);
    if (!principal.isLocalOwner || principal.agentId !== 'main') return;
    const active = getSessionInputState(conversation).activeInputId;
    const input = active && getSessionInputById(conversation, active);
    if (!input || input.taskRunId || (input.kind !== 'connection_resume' && input.origin.type === 'system')) return;
    const scope = connectorObjectiveScope(conversation);
    const selectedConnections = connectionBindings(conversation);
    if (selectedConnections.some(item => item.target.connectorId === 'slack')) return;
    const bindings = selectedConnections.filter(item => item.target.connectorId === managedSlackId);
    const [bound] = bindings;
    if (bindings.length > 1 || (bound && bound.managed?.stage !== 'ready')) return;
    const client = await connectClient(config, signal);
    const accounts = await client.accounts();
    const selected = bound ? accounts.find(item => item.id === bound.connectionId &&
      item.epoch === bound.managed?.epoch && bound.managed?.backendId === client.state.backendId &&
      bound.managed?.grant === client.state.grant) : accounts.length === 1 ? accounts[0] : undefined;
    if (!selected) return { available: false as const };
    const revision = await client.revision(selected.id);
    if (!revision || (bound && bound.managed?.revision !== revision)) return { available: false as const };
    const contractRevision = createHash('sha256')
      .update(JSON.stringify([client.state, selected.id, selected.epoch, revision, scope])).digest('hex');
    return { available: true as const, client, selected, revision, contractRevision, conversation, scope };
  }

  async search(query: string) {
    return matchesManagedSlack(query) && (await this.resolve())?.available ? [hit] : [];
  }

  async connectionCandidates(query: string) {
    if (!matchesManagedSlack(query) || (await this.resolve())?.available !== false) return [];
    return [{ candidateRef: managedSlackId, source: this.source, label: 'Slack',
      summary: 'XOPC Connect · Connect or select a Slack workspace to list public channels.',
      capabilities: ['channels.list'], reason: 'not_connected' as const }];
  }

  async describe(ref: string) {
    if (ref !== hit.toolRef) return;
    const found = await this.resolve();
    if (!found?.available) return;
    return { ...hit, description: hit.summary + ' ' + found.selected.label, contractRevision: found.contractRevision,
      readOnly: true, batchRead: false, inputSchema: { type: 'object', additionalProperties: false,
        properties: { limit: { type: 'integer', minimum: 1, maximum: 100 }, cursor: { type: 'string', maxLength: 2048 } } } };
  }

  async execute(ref: string, args: Record<string, unknown>, _approval: string | undefined, context: ExternalToolExecutionContext) {
    const found = await this.resolve(context.signal);
    if (!found?.available || ref !== hit.toolRef || found.contractRevision !== context.contractRevision ||
      this.conversation() !== found.conversation || connectorObjectiveScope(found.conversation) !== found.scope) {
      throw new Error('Slack connection changed. Describe the tool again.');
    }
    context.validateArguments?.(args);
    context.authorize?.();
    const output = await found.client.request('/tools/' + channelTool + '/execute', z.object({
      status: z.literal('succeeded'), result: z.object({
        channels: z.array(z.object({ id: z.string(), name: z.string() })), nextCursor: z.string().nullable(),
      }),
    }), { connectionId: found.selected.id, revision: found.revision, arguments: args });
    return { content: [{ type: 'text' as const, text: JSON.stringify(output.result) }], details: output.result };
  }
}
