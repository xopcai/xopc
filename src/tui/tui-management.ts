import { z } from 'zod';

import { SessionEnvironmentService } from '../execution-environments/session-environment-service.js';
import { LocalWorktreeManager } from '../execution-environments/local-worktree-manager.js';
import { ExecutionEnvironmentStore } from '../execution-environments/store.js';
import { getProjectForSession } from '../projects/workspace.js';
import { isEmbeddedRunActive } from '../agent/embedded/runs.js';
import { commandRegistry } from '../agent/commands/command-registry.js';
import { listChildRuns } from '../agent/orchestration/child-run-monitor.js';
import { getSessionInteractionPolicy } from '../agent/session/interaction-policy-state.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import type { Config } from '../config/schema.js';
import { resolveMcpSetupConfig } from '../agent/mcp/effective-server.js';
import { probeMcpConnection, startMcpAuthorization, getMcpAuthorization, submitMcpRedirect, cancelMcpAuthorization } from '../agent/mcp/connection-setup.js';
import { discoverMcpTools } from '../agent/mcp/tool-catalog.js';
import { prepareNativeMcpConfig } from '../agent/mcp/native-mcp.js';
import { createNativeMcpCredentials } from '../agent/mcp/credential-store.js';
import { evictAllEmbeddedSessionRunners } from '../agent/embedded/session-runner.js';

export const tuiManagementSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('worktree.list') }),
  z.strictObject({ action: z.literal('worktree.create'), baseRef: z.string().min(1).max(1000).default('HEAD') }),
  z.strictObject({ action: z.literal('worktree.use'), id: z.string().uuid() }),
  z.strictObject({ action: z.literal('worktree.remove'), id: z.string().uuid() }),
  z.strictObject({ action: z.literal('mcp.probe'), id: z.string().min(1) }),
  z.strictObject({ action: z.literal('mcp.tools'), id: z.string().min(1) }),
  z.strictObject({ action: z.literal('mcp.login'), id: z.string().min(1) }),
  z.strictObject({ action: z.literal('mcp.logout'), id: z.string().min(1) }),
  z.strictObject({ action: z.literal('mcp.auth'), id: z.string().uuid() }),
  z.strictObject({ action: z.literal('mcp.cancel'), id: z.string().uuid() }),
  z.strictObject({ action: z.literal('mcp.redirect'), id: z.string().uuid(), url: z.string().max(16384) }),
]);
export type TuiManagementCommand = z.infer<typeof tuiManagementSchema>;

/** Shared user-initiated management actions. Agent tools cannot invoke this control plane. */
export async function manageTuiCapability(input: { config: Config; workspace: string; owner: string; conversationId?: string; command: TuiManagementCommand }): Promise<unknown> {
  const command = tuiManagementSchema.parse(input.command);
  const { config, workspace, owner } = input;
  if (command.action.startsWith('worktree.')) {
    const conversationId = input.conversationId;
    const project = conversationId ? getProjectForSession(conversationId) : null;
    if (!conversationId || !project) throw new Error('A persisted project conversation is required for worktree management.');
    const store = new ExecutionEnvironmentStore(), manager = new LocalWorktreeManager({ store });
    if (command.action === 'worktree.list') return store.list({ projectId: project.id, limit: 200 });
    const assertIdle = () => {
      if (isEmbeddedRunActive(conversationId) || commandRegistry().list(conversationId).some(job => job.status === 'running') || listChildRuns(conversationId).some(child => child.status === 'running')) throw new Error('Stop running work before changing execution environments.');
      const policy = getSessionInteractionPolicy(conversationId);
      if (policy.mode === 'plan' || policy.access === 'read-only') throw new Error('Switch out of Plan and read-only modes before changing worktrees.');
    };
    assertIdle();
    if (command.action === 'worktree.remove') {
      const environment = store.getRequired(command.id);
      if (environment.projectId !== project.id || environment.kind !== 'managed_worktree') throw new Error('Managed worktree not found in this project.');
      return manager.remove(command.id, { releaseConversationId: conversationId });
    }
    const environment = command.action === 'worktree.create'
      ? await manager.provisionManagedWorktree({ projectId: project.id, repositoryPath: project.workspaceRoot ?? workspace, baseRef: command.baseRef })
      : command.action === 'worktree.use' ? store.getRequired(command.id) : undefined;
    if (!environment || environment.projectId !== project.id || environment.status !== 'ready') throw new Error('Ready worktree not found in this project.');
    assertIdle();
    runSqliteWriteTransaction(() => {
      const current = new SessionEnvironmentService({ store }).get(conversationId);
      if (current) store.releaseBinding(conversationId, current.id);
      store.bind({ conversationId, environmentId: environment.id });
    });
    evictAllEmbeddedSessionRunners(); return environment;
  }
  if (command.action.startsWith('mcp.')) {
    if (command.action === 'mcp.auth') return getMcpAuthorization(command.id, owner, config) ?? null;
    if (command.action === 'mcp.cancel') { if (!cancelMcpAuthorization(command.id, owner)) throw new Error('Sign-in not found'); return null; }
    if (command.action === 'mcp.redirect') { if (!submitMcpRedirect(command.id, owner, command.url, config)) throw new Error('Callback does not match this sign-in.'); return null; }
    if (command.action === 'mcp.probe') return probeMcpConnection(resolveMcpSetupConfig(config, command.id), workspace, command.id);
    if (command.action === 'mcp.tools') return discoverMcpTools(resolveMcpSetupConfig(config, command.id), workspace, command.id);
    if (command.action === 'mcp.login') return startMcpAuthorization(config, workspace, command.id, owner);
    if (command.action === 'mcp.logout') {
      const prepared = await prepareNativeMcpConfig(resolveMcpSetupConfig(config, command.id), workspace);
      const server = prepared.servers.find(server => server.name === command.id);
      if (!server) throw new Error('MCP server not found');
      if ('url' in server.config) {
        const credentials = prepared.credentials ?? await createNativeMcpCredentials();
        credentials.remove(prepared.credentialAliases?.[command.id] ?? command.id, server.config.url);
      }
      evictAllEmbeddedSessionRunners(); return null;
    }
  }
  throw new Error('Unsupported capability action');
}
