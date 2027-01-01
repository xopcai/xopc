import { ConnectProvider } from '../../agent/external-tools/connect-provider.js';
import { ExternalToolService } from '../../agent/external-tools/service.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { seedTestDatabase } from '../../../test/sqlite-fixture.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { createExternalToolGatewayTools } from '../../agent/external-tools/gateway-tools.js';
import { ComposioToolProvider } from '../../agent/external-tools/composio-provider.js';
import { ConfigSchema, type Config } from '../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { ensureSessionRecord, resetSessionRecord } from '../../storage/sqlite/session-repository.js';
import { claimNextSessionInput, finishSessionInputRun, getSessionInputById, getSessionInputState, insertSessionInput, recoverSessionInputState, setSessionInputStatus } from '../../storage/sqlite/session-input-repository.js';
import { cancelConnectionObjective, consumeConnectionResume, getActiveConnectionWait, getConnectionWait, invalidateConnectionResumeIntent, queueConnectionResolution, requireSessionConnection, updateConnectionWait, reconcileConnectionWaits } from '../../storage/sqlite/connection-wait-repository.js';
import { SessionInputCoordinator } from '../../gateway/service/session-input-coordinator.js';
import { createHonoApp } from '../../gateway/hono/app.js';
import type { GatewayService } from '../../gateway/service.js';
import { buckets } from '../../gateway/rate-limit/index.js';
import { decideConnectorApproval, listConnectorApprovals, getConnectorInstallation, listConnectorConnections, upsertConnectorActionMetadata, upsertConnectorConnection, upsertConnectorInstallation } from '../../storage/sqlite/connector-repository.js';
import { updateConnectorAccount } from '../../storage/sqlite/connector-account-repository.js';
import { resumeApprovedConnectorAction } from '../approval-resume.js';
import { ConnectionRecoveryService, type ConnectionAction } from '../connection-recovery-service.js';
import { resolveConnectionCandidate } from '../connection-candidates.js';
import { attachStoreComposioToConfig, makeStoreComposioDefinition } from './test-connector-fixtures.js';
import { installConnectorDefinition } from '../install.js';
import type { ConnectorDefinition } from '../types.js';
import type { ComposioSessionsAdapter } from '../composio-sessions.js';

const conversationId = "f04efcc8-b008-406b-8c54-760428488f0a";
const connectorId = 'gmail';
const origin = { type: 'endpoint' as const, endpointId: 'test' };

describe('durable connection recovery', () => {
  let dir: string;
  let config: Config;
  let recovery: ConnectionRecoveryService;
  let need: ReturnType<typeof resolveConnectionCandidate>;
  const authorize = vi.fn();
  const syncConnections = vi.fn();
  const searchCapabilities = vi.fn();
  const drain = vi.fn();
  beforeEach(() => {
    vi.resetAllMocks();
    dir = mkdtempSync(join(tmpdir(), 'xopc-recovery-'));
    resetXopcDatabaseSingletonForTest();
    seedTestDatabase(join(dir, 'xopc.db'));
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    ensureSessionRecord(conversationId, dir, { agentId: "main", sourceChannel: "webchat", sourceChatId: "recovery" });
    config = ConfigSchema.parse({});
    attachStoreComposioToConfig(config, [
      makeStoreComposioDefinition('gmail', 'gmail', { displayName: 'Gmail' }),
      makeStoreComposioDefinition('outlook', 'outlook', { displayName: 'Outlook' }),
      makeStoreComposioDefinition('google-calendar', 'googlecalendar', { displayName: 'Google Calendar' }),
      makeStoreComposioDefinition('slack', 'slack', { displayName: 'Slack' }),
    ]);
    need = resolveConnectionCandidate(connectorId, config);
    upsertConnectorInstallation({ id: 'gmail-local-owner', connectorId: 'gmail', principalId: 'local-owner',
      enabled: true, allowedAgentIds: [], maxScope: 'read', confirmationPolicy: 'writes', selectedAccountIds: null });
    insertSessionInput({ id: 'origin', conversationId, clientMessageId: 'origin', requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'Summarize my unread Gmail messages from last week.', origin });
    claimNextSessionInput(conversationId, 'run-original');
    syncConnections.mockImplementation(async () => listConnectorConnections({ principalId: 'local-owner' }));
    authorize.mockResolvedValue({ toolkit: 'gmail', connectionId: 'provider-1', connectUrl: 'https://example.test/oauth', status: 'INITIATED' });
    searchCapabilities.mockResolvedValue({ toolSchemas: { GMAIL_FETCH_EMAILS: { inputSchema: { type: 'object' } } } });
    recovery = new ConnectionRecoveryService({ getConfig: () => config, saveConfig: vi.fn(async () => ({ saved: true })), drain,
      adapter: { authorize, syncConnections, createSession: async () => ({ search: searchCapabilities }) } as unknown as ComposioSessionsAdapter });
  });
  afterEach(() => { vi.unstubAllEnvs(); closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); rmSync(dir, { recursive: true, force: true }); });

  function requireWait() {
    requireSessionConnection({ conversationId, principalId: 'local-owner', agentId: 'main', summary: 'Read Gmail', needs: [need] });
    return getActiveConnectionWait(conversationId)!;
  }
  function activeConnection(id = 'connection-1') {
    return upsertConnectorConnection({ id, connectorId, provider: 'composio', principalId: 'local-owner',
      providerConnectionId: id === 'connection-1' ? 'provider-1' : id, identity: { email: `${id}@example.test` }, status: 'active', isDefault: false, metadata: { toolkit: 'gmail' } });
  }

  it('keeps the current OAuth attempt visible while older accounts exist', async () => {
    requireWait();
    await recovery.act(conversationId, action('connect', { needKey: need.key }));
    activeConnection('old-1');
    activeConnection('old-2');
    expect(recovery.snapshot(conversationId).wait?.needs[0]?.phase).toBe('authorizing');
    activeConnection();
    searchCapabilities.mockRejectedValueOnce(Object.assign(new Error('slow down'), { status: 429 }));
    await recovery.poll();
    expect(getActiveConnectionWait(conversationId)?.intent).toBeDefined();
    expect(drain).not.toHaveBeenCalled();
    const wait = getActiveConnectionWait(conversationId)!;
    updateConnectionWait({ ...wait, lastCheckedAt: Date.now() - 31_000 }, wait.version);
    await recovery.poll();
    expect(drain).toHaveBeenCalledOnce();
    expect(getActiveConnectionWait(conversationId)?.needs[0]?.connectionId).toBe('connection-1');
  });

  it('marks Gmail authorization as a browser flow for mobile clients', () => {
    requireWait();
    expect(recovery.snapshot(conversationId).wait?.needs[0]).toMatchObject({
      phase: 'connect', authorizationMode: 'browser',
    });
  });

  it('reports exhausted managed quota without requesting another authorization', async () => {
    activeConnection();
    upsertConnectorActionMetadata({ connectorId, actionId: 'GMAIL_FETCH_EMAILS', toolkit: 'gmail', scope: 'read', curated: true,
      inputSchema: { type: 'object' }, cachedAt: new Date().toISOString() });
    const execute = vi.fn().mockRejectedValue(Object.assign(new Error('quota'), { status: 429, code: 'connector_quota_exceeded' }));
    const provider = new ComposioToolProvider({ getConfig: () => config,
      getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId }),
      adapter: { syncConnections, executeWithPolicy: execute } as unknown as ComposioSessionsAdapter });
    const result = await provider.execute('composio:gmail-local-owner:GMAIL_FETCH_EMAILS', {}, undefined, { toolCallId: 'quota' });
    expect(JSON.stringify(result)).toContain('connector_quota_exceeded');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(syncConnections).toHaveBeenCalledTimes(1); // Preflight only.
    expect(syncConnections.mock.invocationCallOrder[0]).toBeLessThan(execute.mock.invocationCallOrder[0]!);
    expect(getActiveConnectionWait(conversationId)).toBeFalsy();
  });

  it('binds approval to the account and resumes the same objective without accepting changed arguments', async () => {
    const account = activeConnection();
    upsertConnectorInstallation({ ...getConnectorInstallation('gmail-local-owner')!, maxScope: 'write' });
    const inputSchema = { type: 'object', properties: { body: { type: 'string' } } };
    upsertConnectorActionMetadata({ connectorId, actionId: 'GMAIL_SEND_EMAIL', toolkit: 'gmail', scope: 'write', curated: true,
      inputSchema, cachedAt: new Date().toISOString() });
    searchCapabilities.mockResolvedValue({ toolSchemas: { GMAIL_SEND_EMAIL: { inputSchema } } });
    const execute = vi.fn(async (input: { confirmed?: boolean; beforeExecute?: () => void }) => {
      input.beforeExecute?.();
      return { decision: 'allowed', result: { sent: true } };
    });
    const provider = new ComposioToolProvider({ getConfig: () => config, getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId }),
      adapter: { syncConnections, executeWithPolicy: execute } as unknown as ComposioSessionsAdapter });
    const ref = 'composio:gmail-local-owner:GMAIL_SEND_EMAIL';
    await provider.execute(ref, { body: 'Hello' }, undefined, { toolCallId: 'request' });
    const approval = listConnectorApprovals({ status: 'pending' })[0]!;
    expect(approval.waitId).toBe(getActiveConnectionWait(conversationId)?.id);
    expect(approval.argumentsPreview).toMatchObject({ account: { id: account.accountId }, arguments: { body: 'Hello' } });
    const approved = decideConnectorApproval(approval.id, 'approved')!;
    expect(await resumeApprovedConnectorAction(approved, recovery)).toBe(true);
    finishSessionInputRun(conversationId, 'run-original', 'completed');
    const resumed = claimNextSessionInput(conversationId, 'approved-run')!;
    consumeConnectionResume(resumed);
    const changed = await provider.execute(ref, { body: 'Different' }, approval.id, { toolCallId: 'changed' });
    expect(JSON.stringify(changed)).toContain('invalid');
    expect(execute).not.toHaveBeenCalled();
    const result = await provider.execute(ref, { body: 'Hello' }, approval.id, { toolCallId: 'approved' });
    expect(JSON.stringify(result)).toContain('sent');
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ confirmed: true, connection: expect.objectContaining({ accountId: account.accountId }) }));
    await provider.execute(ref, { body: 'Hello' }, approval.id, { toolCallId: 'replay' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('does not expose restricted identities to agent descriptors or let explicit IDs bypass account policy', async () => {
    const a = activeConnection(); const b = activeConnection('secret-account');
    updateConnectorAccount(b.accountId!, { allowedAgentIds: [] });
    upsertConnectorActionMetadata({ connectorId, actionId: 'GMAIL_FETCH_EMAILS', toolkit: 'gmail', scope: 'read', curated: true,
      inputSchema: { type: 'object' }, cachedAt: new Date().toISOString() });
    const execute = vi.fn();
    const provider = new ComposioToolProvider({ getConfig: () => config, getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId }),
      adapter: { syncConnections, executeWithPolicy: execute } as unknown as ComposioSessionsAdapter });
    const ref = 'composio:gmail-local-owner:GMAIL_FETCH_EMAILS';
    const description = JSON.stringify(await provider.describe(ref));
    expect(description).toContain(a.accountId);
    expect(description).not.toContain('secret-account');
    await provider.execute(ref, { xopcAccountId: b.accountId }, undefined, { toolCallId: 'denied' });
    expect(execute).not.toHaveBeenCalled();
    expect(recovery.snapshot(conversationId).wait?.needs[0].accounts).toHaveLength(0);
  });

  function writeFixture(execute: (input: { beforeExecute?: () => void }) => Promise<unknown>, confirmationPolicy: 'never' | 'writes' = 'never') {
    const connection = activeConnection();
    upsertConnectorInstallation({ ...getConnectorInstallation('gmail-local-owner')!, maxScope: 'write', confirmationPolicy });
    const action = { connectorId, actionId: 'GMAIL_SEND_EMAIL', toolkit: 'gmail', scope: 'write' as const,
      curated: true, inputSchema: { type: 'object', properties: { body: { type: 'string' } } }, cachedAt: new Date().toISOString() };
    upsertConnectorActionMetadata(action);
    const provider = new ComposioToolProvider({ getConfig: () => config,
      getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId }),
      adapter: { syncConnections, executeWithPolicy: execute } as unknown as ComposioSessionsAdapter });
    const call = (toolCallId = 'intent', body = 'Hello', approvalId?: string) => provider.execute(
      'composio:gmail-local-owner:GMAIL_SEND_EMAIL', { body }, approvalId, { toolCallId });
    return { connection, action, call };
  }

  it('replays Composio receipts after reopen, rejects changed intent, and permits a distinct intent', async () => {
    const execute = vi.fn(async (input: { beforeExecute?: () => void }) => {
      input.beforeExecute?.();
      return { decision: 'allowed', result: { sent: true } };
    });
    const { call } = writeFixture(execute);
    const result = await call();
    closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); openXopcDatabase({ path: join(dir, 'xopc.db') });
    expect(await call()).toEqual(result);
    await expect(call('intent', 'Changed')).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    await call('second-intent');
    expect(execute).toHaveBeenCalledTimes(2);
    upsertConnectorInstallation({ ...getConnectorInstallation('gmail-local-owner')!, maxScope: 'read' });
    await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('never resends an uncertain Composio action', async () => {
    const execute = vi.fn(async (input: { beforeExecute?: () => void }) => {
      input.beforeExecute?.();
      throw new Error('Provider accepted the action but the response was lost');
    });
    const { call } = writeFixture(execute);
    await expect(call()).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    await expect(call()).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('retains an unsuccessful provider response as evidence without declaring the write unapplied', async () => {
    const execute = vi.fn(async (input: { beforeExecute?: () => void }) => {
      input.beforeExecute?.();
      return { decision: 'allowed', result: { successful: false, error: 'Remote response incomplete' } };
    });
    const { call } = writeFixture(execute);
    await expect(call()).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    await expect(call()).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(getSqliteDatabase().prepare('SELECT evidence_json FROM capability_operations').get()!.evidence_json).toContain('Remote response incomplete');
  });

  it('claims concurrent Composio writes once and rechecks authorization after session setup', async () => {
    let finish!: () => void;
    const send = vi.fn();
    const execute = vi.fn(async (input: { beforeExecute?: () => void }) => {
      await new Promise<void>(resolve => { finish = resolve; });
      input.beforeExecute?.();
      send();
      return { decision: 'allowed', result: {} };
    });
    const { call } = writeFixture(execute);
    const first = call();
    const rejected = expect(first).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    await expect(call()).rejects.toMatchObject({ code: 'IN_PROGRESS' });
    upsertConnectorInstallation({ ...getConnectorInstallation('gmail-local-owner')!, maxScope: 'read' });
    finish();
    await rejected;
    expect(send).not.toHaveBeenCalled();
  });

  it('binds Composio approval to the exact contract but not metadata cache time', async () => {
    const execute = vi.fn(async (input: { beforeExecute?: () => void }) => {
      input.beforeExecute?.();
      return { decision: 'allowed', result: {} };
    });
    const { call, action } = writeFixture(execute, 'writes');
    await call();
    const approval = listConnectorApprovals({ status: 'pending' })[0]!;
    decideConnectorApproval(approval.id, 'approved');
    upsertConnectorActionMetadata({ ...action, inputSchema: { type: 'object' } });
    expect(JSON.stringify(await call('changed-contract', 'Hello', approval.id))).toContain('invalid');
    expect(execute).not.toHaveBeenCalled();
    upsertConnectorActionMetadata({ ...action, cachedAt: '2030-01-01T00:00:00.000Z' });
    await call('approved', 'Hello', approval.id);
    await call('replay', 'Hello', approval.id);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(listConnectorApprovals({ status: 'consumed' })).toHaveLength(1);
  });
  function action(action: ConnectionAction['action'], extra: Partial<ConnectionAction> = {}): ConnectionAction {
    const wait = getActiveConnectionWait(conversationId)!;
    return { action, waitId: wait.id, expectedTranscriptId: wait.transcriptId, expectedVersion: wait.version, idempotencyKey: crypto.randomUUID(), ...extra };
  }

  async function withAuthenticatedGateway<T>(run: (base: string, headers: Record<string, string>) => Promise<T>): Promise<T> {
    const auth = { mode: 'token' as const, token: 'connection-fixture-token' };
    config.gateway.auth = auth;
    buckets.resetAllForTests();
    const service = { currentConfig: config, getResolvedAuth: () => auth, getEffectiveListenPort: () => 18790,
      isGatewayReady: () => true, getHealth: () => ({ status: 'healthy' }), connectionRecovery: recovery } as unknown as GatewayService;
    const server = serve({ fetch: createHonoApp({ service }).fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP address');
      return await run(`http://127.0.0.1:${address.port}/api/sessions/${conversationId}/connection-wait`,
        { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' });
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  }

  it.each(['confirm', 'deny', 'cancel', 'reset'])('recovers Slack in authenticated chat after %s', async outcome => {
    getSqliteDatabase().prepare('UPDATE session_inputs SET content = ? WHERE id = ?').run('List my Slack channels', 'origin');
    vi.stubEnv('XOPC_CONNECT_SLACK', '1');
    vi.stubEnv('XOPC_CREDENTIALS_DIR', join(dir, 'credentials'));
    const issuer = 'https://console.example';
    const rest = 'https://connect.example/v1';
    config.platform = { mode: 'connected', url: issuer, discovery: {
      platformId: 'fixture', displayName: 'Test', deploymentMode: 'development', region: 'local', schemaVersion: '1',
      endpoints: { authorizationServer: issuer, controlApi: issuer + '/api/v1' },
      capabilities: { connectors: true }, protocols: { xopc: { min: '1', max: '1' }, mcp: [], a2a: [] },
    } };
    const account = { teamId: 'T1', userId: 'U1', label: 'Example' };
    const attempt = { attemptId: 'attempt1', expiresAt: new Date(Date.now() + 600000).toISOString() };
    let confirmed = 0;
    let epoch = 1;
    const native = globalThis.fetch;
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1')) return native(input, init);
      expect(init?.redirect).toBe('error');
      if (url === issuer + '/api/v1/connectors/discovery') return Response.json({
        schemaVersion: '1', platformId: 'fixture', authorizationServer: issuer, rest, features: ['managed'],
      });
      if (url.startsWith(issuer + '/oauth/')) {
        expect((init?.body as URLSearchParams).get('resource')).toBe(rest);
        if (url.endsWith('/device_authorization')) return Response.json({ device_code: 'secret-device', interval: 0.001,
          expires_in: 600, verification_uri_complete: issuer + '/oauth/device?user_code=test' });
        return Response.json({ access_token: 'secret-access', refresh_token: 'secret-refresh', expires_in: 3600,
          scope: 'connectors:read connectors:manage connectors:execute offline_access' });
      }
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret-access');
      if (url === rest + '/connections') return Response.json({ items: confirmed ? [{
        connectorId: 'slack', backend: 'xopc_connect', connectionId: 'selected', account, epoch,
        status: 'active', capabilities: { 'channels.list': { state: 'ready' } },
      }] : [] });
      if (url === rest + '/authorizations') return Response.json({ ...attempt, status: 'pending',
        authorizationUrl: issuer + '/api/v1/connectors/slack/start?attempt=attempt1' });
      if (url.endsWith('/attempt1') && init?.method === 'DELETE') return new Response(null, { status: 204 });
      if (url.endsWith('/attempt1')) return Response.json({ ...attempt, status: outcome === 'deny' ? 'denied' : 'awaiting_confirmation', account });
      if (url.endsWith('/attempt1/confirm')) {
        expect(JSON.parse(String(init?.body))).toEqual({ teamId: 'T1', userId: 'U1' });
        confirmed++;
        return Response.json({ ...attempt, status: 'succeeded', connectionId: 'selected', account });
      }
      if (url === rest + '/tools?connectionId=selected') return Response.json({ items: [
        { name: 'slack_list_channels', revision: 'r1', effect: 'read', delivery: 'standard', approval: 'never' },
      ] });
      if (url.endsWith('/slack_list_channels/execute')) {
        expect(JSON.parse(String(init?.body))).toEqual({ connectionId: 'selected', revision: 'r1', arguments: {} });
        return Response.json({ status: 'succeeded', result: { channels: [{ id: 'C1', name: 'general' }], nextCursor: null } });
      }
      throw new Error('Unexpected request');
    });
    try {
      const provider = new ConnectProvider(() => config, () => conversationId);
      const context = () => ({ conversationId, channel: 'webchat', chatId: 'recovery', origin });
      const tools = createExternalToolGatewayTools([provider], context, () => config);
      const search = await tools.find(tool => tool.name === 'xopc_tool_search')!.execute('search', { query: 'Slack list channels' });
      expect(JSON.stringify(search)).toContain('xopc-connect-slack');
      await tools.find(tool => tool.name === 'xopc_require_connection')!.execute('require', {
        requirements: [{ candidateRef: 'xopc-connect-slack' }], purpose: 'List Slack channels',
        checkpoint: { completedSteps: [], pendingSteps: ['List Slack channels'] },
      });
      finishSessionInputRun(conversationId, 'run-original', 'suspended');
      const needKey = getActiveConnectionWait(conversationId)!.needs[0]!.key;
      await withAuthenticatedGateway(async (base, headers) => {
        const send = async (body: ConnectionAction) => {
          const response = await fetch(base + '/actions', { method: 'POST', headers, body: JSON.stringify(body) });
          const result = await response.json() as { payload: { authorizationUrl?: string } };
          expect(response.status, JSON.stringify(result)).toBe(200);
          return result.payload;
        };
        expect((await fetch(base)).status).toBe(401);
        expect((await send(action('connect', { needKey }))).authorizationUrl).toContain('/oauth/device');
        await new Promise(resolve => setTimeout(resolve, 5));
        await recovery.poll();
        expect((await send(action('connect', { needKey }))).authorizationUrl).toContain('/slack/start');
        expect(JSON.stringify(getActiveConnectionWait(conversationId))).not.toMatch(/secret-|https:/);
        const restarted = new ConnectionRecoveryService({ getConfig: () => config,
          saveConfig: async () => ({ saved: true }), drain });
        reconcileConnectionWaits(true);
        if (outcome === 'cancel') await send(action('cancel'));
        if (outcome === 'reset') resetSessionRecord(conversationId, dir);
        await Promise.all([restarted.poll(), restarted.poll()]);
        if (outcome !== 'confirm') {
          expect(confirmed).toBe(0);
          expect(drain).not.toHaveBeenCalled();
          if (outcome === 'deny') expect(recovery.snapshot(conversationId).wait?.needs[0]).toMatchObject({
            phase: 'reconnect', managed: { failure: 'denied' },
          });
          else expect(recovery.snapshot(conversationId).wait).toBeNull();
          return;
        }
        expect(recovery.snapshot(conversationId).wait?.needs[0]).toMatchObject({ phase: 'choose_account', accounts: [{ label: 'Example · T1 · U1' }] });
        expect(drain).not.toHaveBeenCalled();
        const select = action('select_account', { needKey, accountId: 'attempt1' });
        await send(select);
        await send(select);
        expect(confirmed).toBe(1);
        expect(drain).toHaveBeenCalledTimes(1);
      });
      if (outcome !== 'confirm') return;
      const input = claimNextSessionInput(conversationId, 'resume')!;
      expect(input.content).toContain('List my Slack channels');
      expect(input.content).toContain('List Slack channels');
      expect(await recovery.preflight(input)).toBe(true);
      const service = new ExternalToolService([provider]);
      const [hit] = (await service.search({ query: 'Slack list channels' })).tools;
      const [tool] = (await service.describe([hit!.toolRef])).tools;
      const execute = () => service.execute({ toolRef: tool!.toolRef, revision: tool!.revision, context: { toolCallId: 'call' } });
      expect(JSON.stringify(await execute())).toContain('general');
      epoch++;
      await expect(execute()).rejects.toThrow('unavailable');
      expect(await recovery.preflight(input)).toBe(false);
      expect(syncConnections).not.toHaveBeenCalled();
    } finally { mock.mockRestore(); }
  });

  it('cancels a queued continuation and acknowledges a duplicate cancellation', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    const queued = getActiveConnectionWait(conversationId)!;
    expect(recovery.snapshot(conversationId).wait).toMatchObject({ recoveryStage: 'queued', queueBlocked: true });
    const cancel = action('cancel');
    expect((await recovery.act(conversationId, cancel)).snapshot.wait).toBeNull();
    expect(getSessionInputById(conversationId, queued.queuedInputId!)?.status).toBe('cancelled');
    expect((await recovery.act(conversationId, cancel)).snapshot.wait).toBeNull();
    expect(reconcileConnectionWaits()).toEqual([]);
  });

  it('exposes connection/tool verification and prevents a late check from reviving a cancelled objective', async () => {
    const wait = requireWait(); activeConnection();
    const cancel = action('cancel', { expectedObjectiveRevision: wait.objectiveRevision });
    let finishTools!: (value: unknown) => void;
    searchCapabilities.mockImplementationOnce(() => new Promise(resolve => { finishTools = resolve; }));
    const checking = recovery.act(conversationId, action('check'));
    const rejection = expect(checking).rejects.toThrow('cancelled');
    expect(recovery.snapshot(conversationId).wait?.recoveryStage).toBe('checking_connection');
    await vi.waitFor(() => expect(recovery.snapshot(conversationId).wait?.recoveryStage).toBe('checking_tools'));
    await recovery.act(conversationId, cancel);
    await rejection;
    finishTools({ toolSchemas: { GMAIL_FETCH_EMAILS: { inputSchema: { type: 'object' } } } });
    await Promise.resolve();
    expect(getActiveConnectionWait(conversationId)).toBeUndefined();
    expect(drain).not.toHaveBeenCalled();
  });

  it('lets cancellation stop queued preflight before any task execution', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'run-resume')!;
    syncConnections.mockImplementationOnce(() => new Promise(() => {}));
    const checking = recovery.preflight(input);
    expect(recovery.snapshot(conversationId).wait?.recoveryStage).toBe('checking_connection');
    await recovery.act(conversationId, action('cancel'));
    expect(await checking).toBe(false);
    expect(consumeConnectionResume(input)).toBe(false);
    expect(getConnectionWait(input.payload!.waitId)?.resolution).toBe('cancelled');
  });

  it('bounds readiness checks without requesting another authorization', async () => {
    requireWait(); activeConnection();
    const bounded = new ConnectionRecoveryService({ getConfig: () => config, saveConfig: async () => ({ saved: true }), drain,
      checkTimeoutMs: 5, adapter: { syncConnections: async () => new Promise(() => {}) } as unknown as ComposioSessionsAdapter });
    await expect(bounded.act(conversationId, action('check'))).rejects.toThrow('timed out');
    expect(bounded.snapshot(conversationId).wait).toMatchObject({ recoveryError: 'check_failed', lastCheckedAt: expect.any(Number) });
    expect(getActiveConnectionWait(conversationId)?.checking).toBeUndefined();
    expect(authorize).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
  });

  it('does not acknowledge a failed check as a completed idempotent command', async () => {
    requireWait(); activeConnection();
    const command = action('check');
    syncConnections.mockRejectedValueOnce(new Error('Temporary network failure'));
    await expect(recovery.act(conversationId, command)).rejects.toThrow('Temporary network failure');
    expect(getActiveConnectionWait(conversationId)?.lastAction).toBeUndefined();
    const retried = await recovery.act(conversationId, action('check', { idempotencyKey: command.idempotencyKey }));
    expect(retried.snapshot.wait?.phase).toBe('queued');
    expect(drain).toHaveBeenCalledOnce();
  });

  it('cancels the same objective despite multiple intervening phase updates', async () => {
    const wait = requireWait();
    const command = action('cancel', { expectedObjectiveRevision: wait.objectiveRevision });
    const checking = updateConnectionWait({ ...wait, checking: { phase: 'connection', startedAt: Date.now() } }, wait.version);
    updateConnectionWait({ ...checking, checking: { phase: 'tools', startedAt: Date.now() } }, checking.version);
    expect((await recovery.act(conversationId, command)).snapshot.wait).toBeNull();
    expect(getConnectionWait(wait.id)?.resolution).toBe('cancelled');
  });

  it('never cancels a revised objective using an earlier objective revision', async () => {
    const wait = requireWait();
    const command = action('cancel', { expectedObjectiveRevision: wait.objectiveRevision });
    updateConnectionWait({ ...wait, summary: 'Changed request', objectiveRevision: wait.objectiveRevision + 1 }, wait.version);
    await expect(recovery.act(conversationId, command)).rejects.toThrow('WAIT_CHANGED');
    expect(getActiveConnectionWait(conversationId)?.summary).toBe('Changed request');
  });

  it('rechecks an interrupted command instead of acknowledging its unfinished receipt', async () => {
    const wait = requireWait(); activeConnection();
    const key = 'interrupted-command';
    updateConnectionWait({ ...wait, lastAction: { key, action: 'check' }, checking: { phase: 'connection', startedAt: Date.now() } }, wait.version);
    recoverSessionInputState(); reconcileConnectionWaits(true);
    expect(getActiveConnectionWait(conversationId)?.lastAction).toBeUndefined();
    const result = await recovery.act(conversationId, action('check', { idempotencyKey: key }));
    expect(result.snapshot.wait?.phase).toBe('queued');
    expect(syncConnections).toHaveBeenCalledOnce();
    expect(drain).toHaveBeenCalledOnce();
  });

  it.each(['connection', 'tools'] as const)('preserves the selected account when the %s check times out', async stage => {
    requireWait(); activeConnection(); const selected = activeConnection('connection-2');
    const adapter = { syncConnections: stage === 'connection' ? async () => new Promise(() => {}) : syncConnections,
      createSession: async () => ({ search: async () => new Promise(() => {}) }) } as unknown as ComposioSessionsAdapter;
    const bounded = new ConnectionRecoveryService({ getConfig: () => config, saveConfig: async () => ({ saved: true }), drain,
      checkTimeoutMs: 5, adapter });
    await expect(bounded.act(conversationId, action('select_account', { needKey: need.key, accountId: selected.accountId }))).rejects.toThrow('timed out');
    expect(getActiveConnectionWait(conversationId)?.needs[0].accountId).toBe(selected.accountId);
    expect(getActiveConnectionWait(conversationId)?.lastAction).toBeUndefined();
    expect(drain).not.toHaveBeenCalled();
    expect((await recovery.act(conversationId, action('check'))).snapshot.wait).toMatchObject({ phase: 'queued',
      needs: [expect.objectContaining({ accountId: selected.accountId })] });
    expect(drain).toHaveBeenCalledOnce();
  });

  it('retains the account after a restart interrupts selection and rejects the old late result', async () => {
    requireWait(); activeConnection(); const selected = activeConnection('connection-2');
    let finishTools!: (value: unknown) => void;
    searchCapabilities.mockImplementationOnce(() => new Promise(resolve => { finishTools = resolve; }));
    const selecting = recovery.act(conversationId, action('select_account', { needKey: need.key, accountId: selected.accountId }));
    const rejected = expect(selecting).rejects.toThrow('WAIT_CHANGED');
    await vi.waitFor(() => expect(getActiveConnectionWait(conversationId)?.checking?.phase).toBe('tools'));
    expect(getActiveConnectionWait(conversationId)?.needs[0].accountId).toBe(selected.accountId);
    recoverSessionInputState(); reconcileConnectionWaits(true);
    finishTools({ toolSchemas: { GMAIL_FETCH_EMAILS: { inputSchema: { type: 'object' } } } });
    await rejected;
    expect(drain).not.toHaveBeenCalled();
    await recovery.poll();
    expect(recovery.snapshot(conversationId).wait?.phase).toBe('queued');
    expect(getActiveConnectionWait(conversationId)?.needs[0].accountId).toBe(selected.accountId);
    expect(drain).toHaveBeenCalledOnce();
  });

  it('acknowledges a completed selection while its queued continuation is being checked', async () => {
    requireWait(); activeConnection(); const selected = activeConnection('connection-2');
    const command = action('select_account', { needKey: need.key, accountId: selected.accountId });
    await recovery.act(conversationId, command);
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'preflight')!;
    syncConnections.mockImplementationOnce(() => new Promise(() => {}));
    const checking = recovery.preflight(input);
    expect((await recovery.act(conversationId, command)).snapshot.wait?.phase).toBe('queued');
    expect(drain).toHaveBeenCalledOnce();
    await recovery.act(conversationId, action('cancel'));
    expect(await checking).toBe(false);
  });

  it('stops background checks when a preserved account choice needs delayed scope review', async () => {
    const wait = requireWait(); activeConnection(); const selected = activeConnection('connection-2');
    updateConnectionWait({ ...wait, createdAt: Date.now() - 86_400_000 }, wait.version);
    const response = await recovery.act(conversationId, action('select_account', { needKey: need.key, accountId: selected.accountId }));
    expect(response.snapshot.wait?.phase).toBe('review_scope');
    expect(getActiveConnectionWait(conversationId)?.intent).toBeUndefined();
    const checked = syncConnections.mock.calls.length;
    await recovery.poll();
    expect(syncConnections).toHaveBeenCalledTimes(checked);
    expect(drain).not.toHaveBeenCalled();
    expect((await recovery.act(conversationId, action('confirm_scope'))).snapshot.wait?.phase).toBe('queued');
    expect(drain).toHaveBeenCalledOnce();
  });

  it('recovers a claimed continuation after restart through the real coordinator exactly once', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'lost-preflight')!;
    const execute = vi.fn(async () => ({ status: 'ok', summary: 'Done' }));
    const coordinator = new SessionInputCoordinator({ sessionExists: async () => true, execute,
      beforeExecute: input => recovery.preflight(input), emit: vi.fn(), prepareAttachments: async () => [],
      prepareContexts: async () => [], steer: async () => false });
    coordinator.recover();
    await vi.waitFor(() => expect(getSessionInputById(conversationId, input.id)?.status).toBe('completed'));
    expect(execute).toHaveBeenCalledOnce();
    expect(getActiveConnectionWait(conversationId)).toBeUndefined();
    coordinator.recover();
    expect(execute).toHaveBeenCalledOnce();
  });

  it('repairs a broken queued input and gives retry a new continuation key', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    const queued = getActiveConnectionWait(conversationId)!;
    setSessionInputStatus(queued.queuedInputId!, 'failed');
    reconcileConnectionWaits();
    expect(getActiveConnectionWait(conversationId)).toMatchObject({ status: 'open', recoveryError: 'restart_interrupted' });
    await recovery.act(conversationId, action('check'));
    const retried = getActiveConnectionWait(conversationId)!;
    expect(retried.queuedInputId).not.toBe(queued.queuedInputId);
    expect(getSessionInputById(conversationId, retried.queuedInputId!)?.status).toBe('queued');
  });

  it('never replays a continuation that crossed the execution boundary', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'executing')!;
    expect(await recovery.preflight(input)).toBe(true);
    expect(consumeConnectionResume(input)).toBe(true);
    recoverSessionInputState();
    expect(reconcileConnectionWaits(true)).toEqual([]);
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('interrupted');
    expect(getActiveConnectionWait(conversationId)).toBeUndefined();
  });

  it('keeps an expired continuation visible for scope confirmation instead of hiding a ready wait', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    const queued = getActiveConnectionWait(conversationId)!;
    updateConnectionWait({ ...queued, intent: { objectiveRevision: queued.objectiveRevision, validUntil: Date.now() - 1 } }, queued.version);
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'expired-intent')!;
    expect(await recovery.preflight(input)).toBe(false);
    expect(recovery.snapshot(conversationId).wait?.phase).toBe('review_scope');
  });

  it('clears stale open verification feedback on restart', () => {
    const wait = requireWait();
    updateConnectionWait({ ...wait, checking: { phase: 'tools', startedAt: Date.now() } }, wait.version);
    recoverSessionInputState();
    reconcileConnectionWaits(true);
    expect(recovery.snapshot(conversationId).wait).toMatchObject({ recoveryError: 'restart_interrupted' });
    expect(getActiveConnectionWait(conversationId)?.checking).toBeUndefined();
  });

  it('does not substitute the sole connected account for an explicitly requested account', () => {
    const wait = requireWait(); activeConnection();
    updateConnectionWait({ ...wait, needs: [{ ...need, accountId: 'work-account' }] }, wait.version);
    expect(recovery.snapshot(conversationId).wait?.needs[0]).toMatchObject({ phase: 'connect', accountId: 'work-account', accounts: [] });
  });

  it('selects one account and cancels its queued continuation through authenticated Gateway HTTP', async () => {
    requireWait(); activeConnection(); activeConnection('connection-2');
    const auth = { mode: 'token' as const, token: 'connection-fixture-token' };
    config.gateway.auth = auth;
    buckets.resetAllForTests();
    const service = { currentConfig: config, getResolvedAuth: () => auth, getEffectiveListenPort: () => 18790,
      isGatewayReady: () => true, getHealth: () => ({ status: 'healthy' }), connectionRecovery: recovery } as unknown as GatewayService;
    const app = createHonoApp({ service });
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP address');
      const path = `http://127.0.0.1:${address.port}/api/sessions/${conversationId}/connection-wait`;
      expect((await fetch(path)).status).toBe(401);
      const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
      const snapshot = (await (await fetch(path, { headers })).json()).payload;
      expect(snapshot.wait.needs[0].phase).toBe('choose_account');
      const accountId = snapshot.wait.needs[0].accounts[1].id;
      const select = action('select_account', { needKey: need.key, accountId });
      const response = await fetch(`${path}/actions`, { method: 'POST', headers, body: JSON.stringify(select) });
      expect(response.status).toBe(200);
      expect((await response.json()).payload.snapshot.wait).toMatchObject({ phase: 'queued', needs: [expect.objectContaining({ accountId })] });
      expect((await fetch(`${path}/actions`, { method: 'POST', headers, body: JSON.stringify(select) })).status).toBe(200);
      expect(drain).toHaveBeenCalledOnce();
      expect(getSqliteDatabase().prepare('SELECT COUNT(*) AS count FROM session_clarification_waits').get()).toMatchObject({ count: 0 });
      const cancel = action('cancel', { expectedObjectiveRevision: getActiveConnectionWait(conversationId)!.objectiveRevision });
      const queued = getActiveConnectionWait(conversationId)!;
      const phase = updateConnectionWait({ ...queued, checking: { phase: 'connection', startedAt: Date.now() } }, queued.version);
      updateConnectionWait({ ...phase, checking: { phase: 'tools', startedAt: Date.now() } }, phase.version);
      expect((await fetch(`${path}/actions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cancel) })).status).toBe(401);
      expect(getActiveConnectionWait(conversationId)?.status).toBe('queued');
      const cancelled = await fetch(`${path}/actions`, { method: 'POST', headers, body: JSON.stringify(cancel) });
      expect(cancelled.status).toBe(200);
      expect((await cancelled.json()).payload.snapshot.wait).toBeNull();
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('rejects a candidate whose account permission changed before selection', async () => {
    requireWait(); activeConnection(); const other = activeConnection('connection-2');
    expect(recovery.snapshot(conversationId).wait?.needs[0].accounts).toHaveLength(2);
    updateConnectorAccount(other.accountId!, { allowedAgentIds: ['other-agent'] });
    await expect(recovery.act(conversationId, action('select_account', { needKey: need.key, accountId: other.accountId }))).rejects.toThrow('Account is unavailable');
    expect(drain).not.toHaveBeenCalled();
    expect(getActiveConnectionWait(conversationId)?.needs[0].accountId).toBeUndefined();
  });

  it('shows Slack workspace and user identity in account choices', () => {
    const slack = resolveConnectionCandidate('slack', config);
    requireSessionConnection({ conversationId, principalId: 'local-owner', agentId: 'main', summary: 'Read Slack', needs: [slack] });
    for (const [id, workspace] of [['work', 'Acme'], ['community', 'Community']]) {
      upsertConnectorConnection({ id, connectorId: 'slack', provider: 'composio', principalId: 'local-owner',
        providerConnectionId: id, identity: { workspace, workspaceId: id, userId: 'mic', username: '@mic' },
        status: 'active', isDefault: false, metadata: {} });
    }
    expect(recovery.snapshot(conversationId).wait?.needs[0]).toMatchObject({ phase: 'choose_account', accounts: expect.arrayContaining([
      expect.objectContaining({ label: 'Acme · @mic' }), expect.objectContaining({ label: 'Community · @mic' }),
    ]) });
  });

  it('discovers actions for the selected account and uses the existing write confirmation', async () => {
    const slackId = 'slack';
    const installation = upsertConnectorInstallation({ id: `${slackId}-local-owner`, connectorId: slackId, principalId: 'local-owner',
      enabled: true, allowedAgentIds: [], maxScope: 'write', confirmationPolicy: 'writes', selectedAccountIds: null });
    const account = upsertConnectorConnection({ id: 'slack-new-action', connectorId: slackId, provider: 'composio', principalId: 'local-owner',
      providerConnectionId: 'slack-provider-account', identity: {}, status: 'active', isDefault: false,
      metadata: { providerPrincipalId: 'slack-provider-principal', authConfigId: 'slack-auth-config' } });
    const inputSchema = { type: 'object', properties: {} };
    const search = vi.fn().mockResolvedValue({
      toolkitConnectionStatuses: [{ toolkit: 'slack', hostedAccount: { allowedToolSlugs: ['SLACK_OPEN_DM', 'SLACK_MATERIALIZE_THREAD', 'SLACK_DELETE_MESSAGE'] } }],
      toolSchemas: {
        SLACK_OPEN_DM: { inputSchema },
        SLACK_MATERIALIZE_THREAD: { inputSchema, tags: ['createHint'] },
        SLACK_DELETE_MESSAGE: { inputSchema, tags: ['readOnlyHint'] },
        SLACK_LIST_CHANNELS: { inputSchema },
        GITHUB_LIST_WORKFLOWS: { inputSchema },
      },
    });
    const createSession = vi.fn(async () => ({ search }));
    const execute = vi.fn();
    const provider = new ComposioToolProvider({ getConfig: () => config,
      getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId }),
      adapter: { syncConnections, createSession, executeWithPolicy: execute } as unknown as ComposioSessionsAdapter });
    const discovery = { connectorId: slackId, accountId: account.accountId! };
    await expect(provider.search('open a private conversation', { ...discovery, accountId: 'unrelated' })).resolves.toEqual([]);
    expect(createSession).not.toHaveBeenCalled();
    const hits = await provider.search('open a private conversation', discovery);
    expect(hits.map(hit => hit.title)).toEqual(['SLACK_OPEN_DM', 'SLACK_MATERIALIZE_THREAD']);
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
      providerPrincipalId: 'slack-provider-principal',
      authConfigs: { slack: 'slack-auth-config' },
      connectedAccounts: { slack: ['slack-provider-account'] },
    }));
    for (const hit of hits) {
      await expect(provider.describe(hit.toolRef, discovery)).resolves.toMatchObject({ readOnly: false });
      const result = await provider.execute(hit.toolRef, {}, undefined, { toolCallId: hit.title });
      expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('\"confirmation_required\"') }]);
      expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('\"scope\": \"write\"') }]);
    }
    expect(execute).not.toHaveBeenCalled();
    upsertConnectorInstallation({ ...installation, maxScope: 'read' });
    expect(await provider.search('open a private conversation', discovery)).toEqual([]);
  });

  it('does not advertise schema-less Slack tools and preserves usable contracts across searches', async () => {
    upsertConnectorInstallation({ id: 'slack-local-owner', connectorId: 'slack', principalId: 'local-owner',
      enabled: true, allowedAgentIds: [], maxScope: 'read', confirmationPolicy: 'writes', selectedAccountIds: null });
    const search = vi.fn().mockResolvedValue({ toolSchemas: {
      SLACK_SEARCH_ALL: { description: 'Search messages' },
      SLACK_TEST_AUTH: { inputSchema: { type: 'object', properties: {} } },
    } });
    const provider = new ComposioToolProvider({ getConfig: () => config, getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId }),
      adapter: { createSession: async () => ({ search }) } as unknown as ComposioSessionsAdapter });
    expect((await provider.search('slack')).map(hit => hit.title)).toEqual(['SLACK_TEST_AUTH']);
    const ref = 'composio:slack-local-owner:SLACK_TEST_AUTH';
    expect(await provider.describe(ref)).toBeTruthy();
    search.mockResolvedValue({ toolSchemas: { SLACK_TEST_AUTH: {} } });
    expect(await provider.search('slack')).toEqual([]);
    expect(await provider.describe(ref)).toBeTruthy();
  });

  it('isolates toolkit discovery failures so Twitter cannot block YouTube', async () => {
    upsertConnectorInstallation({ id: 'gmail-local-owner', connectorId: 'gmail', principalId: 'local-owner',
      enabled: false, allowedAgentIds: [], maxScope: 'read', confirmationPolicy: 'writes', selectedAccountIds: null });
    config.connectors!.instances = {};
    attachStoreComposioToConfig(config, [
      makeStoreComposioDefinition('twitter', 'twitter', { displayName: 'X (Twitter)' }),
      makeStoreComposioDefinition('youtube', 'youtube', { displayName: 'YouTube' }),
    ]);
    for (const toolkit of ['twitter', 'youtube']) {
      upsertConnectorInstallation({ id: `${toolkit}-local-owner`, connectorId: toolkit, principalId: 'local-owner',
        enabled: true, allowedAgentIds: [], maxScope: 'read', confirmationPolicy: 'writes', selectedAccountIds: null });
    }
    const createSession = vi.fn(async (context: { toolkits?: string[] }) => {
      const toolkit = context.toolkits?.[0];
      if (toolkit === 'twitter') {
        throw Object.assign(new Error('Twitter requires an explicit auth config.'), { status: 400 });
      }
      return {
        search: vi.fn(async () => ({
          toolSchemas: {
            YOUTUBE_SEARCH_YOU_TUBE: {
              description: 'Search YouTube',
              inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
            },
          },
        })),
      };
    });
    const provider = new ComposioToolProvider({
      getConfig: () => config,
      getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId }),
      adapter: { createSession } as unknown as ComposioSessionsAdapter,
    });

    await expect(provider.search('youtube')).resolves.toEqual([
      expect.objectContaining({ namespace: 'youtube', title: 'YOUTUBE_SEARCH_YOU_TUBE' }),
    ]);
    expect(createSession.mock.calls.map(([context]) => context.toolkits)).toEqual([
      ['twitter'],
      ['youtube'],
    ]);
  });

  it('does not request OAuth again for the selected account during a continuation', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'run-resume')!;
    expect(consumeConnectionResume(input)).toBe(true);
    const tool = createExternalToolGatewayTools([], () => ({ conversationId, channel: 'webchat', chatId: conversationId }))
      .find(tool => tool.name === 'xopc_require_connection')!;
    const result = await tool.execute('request-again', {
      requirements: [{ candidateRef: 'gmail' }], purpose: 'Missing email tools',
      checkpoint: { completedSteps: [], pendingSteps: ['Read mail'] },
    });
    expect(JSON.stringify(result)).toContain('already_connected');
    expect(getActiveConnectionWait(conversationId)).toBeUndefined();
  });

  it('finishes local setup after selecting an existing Gmail account without another OAuth flow', async () => {
    vi.stubEnv('XOPC_COMPOSIO_API_KEY', 'test-composio-api-key');
    requireWait(); activeConnection('connection-1'); activeConnection('connection-2');
    expect(recovery.snapshot(conversationId).wait?.needs[0].phase).toBe('choose_account');
    const selected = await recovery.act(conversationId, action('select_account', { needKey: need.key, accountId: 'account:connection-2' }));
    expect(selected.snapshot.wait?.phase).toBe('queued');
    expect(selected.snapshot.wait?.needs[0].connectionId).toBe('connection-2');
    expect(Object.keys(config.connectors.instances)).toContain('gmail');
    expect(authorize).not.toHaveBeenCalled();
    expect(drain).toHaveBeenCalledOnce();
  });

  it('treats renewed authorizations for the same account as one choice and preserves an explicit binding', async () => {
    const original = activeConnection();
    upsertConnectorConnection({ ...original, id: 'renewed', providerConnectionId: 'renewed-provider', accountId: original.accountId });
    requireWait();
    expect(recovery.snapshot(conversationId).wait?.needs[0].accounts).toHaveLength(1);
    expect(recovery.snapshot(conversationId).wait?.phase).toBe('ready');
    const wait = getActiveConnectionWait(conversationId)!;
    updateConnectionWait({ ...wait, needs: [{ ...need, connectionId: original.id, accountId: original.accountId }] }, wait.version);
    expect(recovery.snapshot(conversationId).wait?.needs[0].connectionId).toBe(original.id);
    expect(recovery.snapshot(conversationId).wait?.needs[0].accounts).toHaveLength(1);
  });

  it('continues with a single existing account without another OAuth flow', async () => {
    vi.stubEnv('XOPC_COMPOSIO_API_KEY', 'test-composio-api-key');
    requireWait(); activeConnection();
    expect(recovery.snapshot(conversationId).wait?.phase).toBe('ready');
    expect((await recovery.act(conversationId, action('check'))).snapshot.wait?.phase).toBe('queued');
    expect(authorize).not.toHaveBeenCalled();
    expect(Object.keys(config.connectors.instances)).toContain('gmail');
  });

  it('clears an unrelated pending authorization when the user selects an existing account', async () => {
    requireWait();
    await recovery.act(conversationId, action('connect', { needKey: need.key }));
    activeConnection('existing');
    const selected = await recovery.act(conversationId, action('select_account', { needKey: need.key, accountId: 'account:existing' }));
    expect(selected.snapshot.wait?.phase).toBe('queued');
    expect(getActiveConnectionWait(conversationId)?.needs[0].attempt).toBeUndefined();
    expect(getActiveConnectionWait(conversationId)?.needs[0].connectionId).toBe('existing');
    expect(authorize).toHaveBeenCalledTimes(1);
  });

  it('merges repeated requirements into one wait without storing authorization URLs', () => {
    const first = requireWait();
    expect(requireWait().id).toBe(first.id);
    expect(requireWait().version).toBe(first.version);
    expect(first.summary).toContain('last week');
    expect(JSON.stringify(first)).not.toContain('https:');
  });
  it.each([false, true])('verifies an exact Store installation and queues the objective (restarted: %s)', async restarted => {
    const definition: ConnectorDefinition = {
      id: 'store-demo',
      version: '1.2.3',
      displayName: 'Store Demo',
      description: 'Store recovery test.',
      category: 'docs',
      kind: 'mcp',
      source: 'store',
      capabilities: ['tools', 'runtime.mcp.streamableHttp'],
      auth: { mode: 'none' },
      setup: {},
      runtime: {
        type: 'mcp',
        serverId: 'store_demo',
        serverTemplate: { url: 'https://mcp.example.com/mcp', type: 'http' },
      },
      provenance: {
        packageName: '@xopc-connectors/store-demo',
        sha256: 'a'.repeat(64),
      },
    };
    const storeNeed = {
      key: 'store:@xopc-connectors/store-demo@1.2.3',
      target: {
        type: 'store-connector' as const,
        packageName: definition.provenance!.packageName,
        connectorId: definition.id,
        version: definition.version,
        sha256: definition.provenance!.sha256,
        reviewHash: 'b'.repeat(64),
        description: definition.description,
      },
      label: definition.displayName,
      capabilities: definition.capabilities,
    };
    requireSessionConnection({ conversationId, principalId: 'local-owner', agentId: 'main', summary: 'Use Store Demo', needs: [storeNeed] });
    expect(recovery.snapshot(conversationId).wait?.needs[0]).toMatchObject({ phase: 'install', authorizationMode: 'desktop' });
    if (restarted) {
      const wait = getActiveConnectionWait(conversationId)!;
      updateConnectionWait({ ...wait, checking: { phase: 'connection', startedAt: Date.now() } }, wait.version);
      recoverSessionInputState(); reconcileConnectionWaits(true);
    }

    const instance = await installConnectorDefinition(config, definition, {});
    const command = action('install_complete', {
      needKey: storeNeed.key,
      instanceId: instance.instanceId,
    });
    const result = await withAuthenticatedGateway(async (base, headers) => {
      const response = await fetch(`${base}/actions`, { method: 'POST', headers, body: JSON.stringify(command) });
      expect(response.status).toBe(200);
      return (await response.json()).payload;
    });

    expect(result.snapshot.wait?.phase).toBe('queued');
    expect(result.snapshot.wait?.needs[0].connectionId).toBe(instance.instanceId);
    expect(drain).toHaveBeenCalledOnce();
    expect(getActiveConnectionWait(conversationId)?.recoveryError).toBeUndefined();
  });
  it('persists an exclusive provider choice and rejects a forged selection or premature continuation', async () => {
    getSqliteDatabase().prepare('UPDATE session_inputs SET content = ? WHERE id = ?').run('Check my unread emails', 'origin');
    const tool = createExternalToolGatewayTools([], () => ({ conversationId, channel: 'webchat', chatId: conversationId }), () => config)
      .find(tool => tool.name === 'xopc_require_connection')!;
    await tool.execute('request', { requirements: [{candidateRef:'outlook'}, {candidateRef:'gmail'}],
      purpose: 'Check Gmail and Outlook', checkpoint: {completedSteps:[],pendingSteps:['Read emails']} });
    const wait = getActiveConnectionWait(conversationId)!;
    expect(wait.needs).toHaveLength(1);
    const needKey = wait.needs[0]!.key;
    expect(wait.needs[0]!.sourceChoices).toHaveLength(2);
    await expect(recovery.act(conversationId, action('check'))).rejects.toThrow('Choose an app');
    await expect(recovery.act(conversationId, action('replace_source', {needKey,candidateRef:'slack'}))).rejects.toThrow('Unsupported');
    const result = await recovery.act(conversationId, action('replace_source', {needKey,candidateRef:'gmail'}));
    expect(result.snapshot.wait?.needs).toMatchObject([{target:{connectorId:'gmail'},phase:'connect'}]);
    expect(result.snapshot.wait?.needs[0]?.sourceChoices).toBeUndefined();
    expect(drain).not.toHaveBeenCalled();
  });

  it('never treats a Store OAuth package alone as an authorized account', async () => {
    const provenance = {packageName:'gmail',sha256:'c'.repeat(64)};
    attachStoreComposioToConfig(config, [makeStoreComposioDefinition('gmail','gmail',{provenance})]);
    const storeNeed = { ...need, target: {type:'store-connector' as const, ...provenance, connectorId:'gmail',
      version:'1.0.0',reviewHash:'b'.repeat(64),description:'Mail'} };
    requireSessionConnection({conversationId, principalId:'local-owner',agentId:'main',summary:'Read Gmail',needs:[storeNeed]});
    expect(recovery.snapshot(conversationId).wait?.needs[0]?.phase).toBe('connect');
    const result = await recovery.act(conversationId, action('install_complete', {needKey:need.key, instanceId:'gmail'}));
    expect(result.snapshot.wait?.phase).toBe('needs_connection');
    await recovery.poll();
    expect(drain).not.toHaveBeenCalled();
    activeConnection();
    await recovery.act(conversationId, action('check'));
    expect(searchCapabilities).toHaveBeenCalled();
    expect(drain).toHaveBeenCalledOnce();
  });

  it('preserves the wait through a gateway restart', () => {
    const wait = requireWait();
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    recoverSessionInputState();
    expect(getActiveConnectionWait(conversationId)?.id).toBe(wait.id);
    expect(getSessionInputState(conversationId).activeRunId).toBeUndefined();
  });
  it('creates OAuth URLs only on click and deduplicates a retried click', async () => {
    requireWait();
    expect(authorize).not.toHaveBeenCalled();
    const command = action('connect', { needKey: need.key });
    const response = await recovery.act(conversationId, command);
    expect(response.authorizationUrl).toBe('https://example.test/oauth');
    await recovery.act(conversationId, command);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(getActiveConnectionWait(conversationId))).not.toContain('https:');
  });
  it('continues once after a verified authorization from the current click', async () => {
    requireWait();
    await recovery.act(conversationId, action('connect', { needKey: need.key }));
    activeConnection();
    const checked = await recovery.act(conversationId, action('check'));
    const wait = getActiveConnectionWait(conversationId)!;
    expect(checked.snapshot.wait?.phase).toBe('queued');
    expect(wait.queuedInputId).toBeTruthy();
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'run-resume')!;
    expect(await recovery.preflight(input)).toBe(true);
    expect(consumeConnectionResume(input)).toBe(true);
    expect(consumeConnectionResume(input)).toBe(false);
    expect(getActiveConnectionWait(conversationId)).toBeUndefined();
  });
  it('keeps an authorized account connected when the required tool contracts are missing', async () => {
    requireWait(); activeConnection();
    searchCapabilities.mockResolvedValue({ toolSchemas: { GMAIL_GET_PROFILE: { inputSchema: { type: 'object' } }, GMAIL_FETCH_EMAILS: {} } });
    const response = await recovery.act(conversationId, action('check'));
    expect(response.snapshot.wait?.needs[0]).toMatchObject({ phase: 'blocked', unavailable: false, capabilityError: expect.stringContaining('required tools are unavailable') });
    expect(getActiveConnectionWait(conversationId)?.intent).toBeUndefined();
    expect(drain).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    await recovery.poll();
    expect(searchCapabilities).toHaveBeenCalledTimes(1);
    searchCapabilities.mockResolvedValue({ toolSchemas: { GMAIL_FETCH_EMAILS: { inputSchema: { type: 'object' } } } });
    expect((await recovery.act(conversationId, action('check'))).snapshot.wait?.phase).toBe('queued');
    expect(drain).toHaveBeenCalledOnce();
  });

  it('preserves authorization on a tool-check network error', async () => {
    requireWait(); activeConnection();
    searchCapabilities.mockRejectedValue(new Error('network unavailable'));
    const response = await recovery.act(conversationId, action('check'));
    expect(response.snapshot.wait?.needs[0]).toMatchObject({ phase: 'blocked', unavailable: false, capabilityError: expect.stringContaining('could not be checked') });
    expect(authorize).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
  });

  it('rechecks capability availability before consuming a queued continuation', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'run-resume')!;
    searchCapabilities.mockResolvedValue({ toolSchemas: {} });
    expect(await recovery.preflight(input)).toBe(false);
    expect(getActiveConnectionWait(conversationId)?.needs[0]?.capabilityError).toBeTruthy();
    expect(getActiveConnectionWait(conversationId)?.status).toBe('open');
  });

  it('auto-resumes when the account was already connected in settings', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    expect(getActiveConnectionWait(conversationId)?.status).toBe('queued');
    expect(drain).toHaveBeenCalledOnce();
  });
  it('requires explicit account selection when several accounts are connected', async () => {
    requireWait(); activeConnection(); activeConnection('connection-2');
    expect(recovery.snapshot(conversationId).wait?.needs[0].phase).toBe('choose_account');
    await recovery.act(conversationId, action('check'));
    expect(drain).not.toHaveBeenCalled();
    const selected = await recovery.act(conversationId, action('select_account', { needKey: need.key, accountId: 'account:connection-2' }));
    expect(selected.snapshot.wait?.phase).toBe('queued');
    expect(getActiveConnectionWait(conversationId)?.needs[0].connectionId).toBe('connection-2');
  });
  it('requires review of a delayed objective before resuming', async () => {
    const wait = requireWait(); activeConnection();
    updateConnectionWait({ ...wait, createdAt: Date.now() - 86_400_000 }, wait.version);
    await recovery.act(conversationId, action('check'));
    expect(recovery.snapshot(conversationId).wait?.phase).toBe('review_scope');
    expect(drain).not.toHaveBeenCalled();
    await recovery.act(conversationId, action('confirm_scope'));
    expect(drain).toHaveBeenCalledOnce();
  });
  it('cancels a queued continuation when its objective is explicitly invalidated', async () => {
    const wait = requireWait(); activeConnection();
    const queued = queueConnectionResolution(wait, 'continued');
    invalidateConnectionResumeIntent(conversationId);
    expect(getSessionInputById(conversationId, queued.queuedInputId!)?.status).toBe('cancelled');
    expect(getActiveConnectionWait(conversationId)?.intent).toBeUndefined();
    expect(getActiveConnectionWait(conversationId)?.reviewRequired).toBe(true);
  });

  it('defers connection continuation while a new ordinary message is waiting without discarding intent', () => {
    const original = requireWait();
    const wait = updateConnectionWait({ ...original, intent: { objectiveRevision: original.objectiveRevision,
      validUntil: Date.now() + 60_000 } }, original.version);
    insertSessionInput({ id: 'new-message', conversationId, clientMessageId: 'new-message', requestedDelivery: 'next',
      effectiveDelivery: 'next', status: 'queued', content: 'An unrelated question', origin });
    expect(queueConnectionResolution(wait, 'continued')).toEqual(wait);
    expect(getConnectionWait(wait.id)?.intent).toEqual(wait.intent);
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    claimNextSessionInput(conversationId, 'new-message-run');
    finishSessionInputRun(conversationId, 'new-message-run', 'completed');
    expect(queueConnectionResolution(wait, 'continued').status).toBe('queued');
  });

  it('keeps a deferred ready goal visible and cancellable while another message is being handled', async () => {
    const wait = requireWait(); activeConnection();
    insertSessionInput({ id: 'unrelated', conversationId, clientMessageId: 'unrelated', requestedDelivery: 'next',
      effectiveDelivery: 'next', status: 'queued', content: 'Other work', origin });
    await recovery.act(conversationId, action('check'));
    expect(getConnectionWait(wait.id)?.status).toBe('open');
    expect(recovery.snapshot(conversationId).wait).toMatchObject({ phase: 'queued', queueBlocked: true });
    await recovery.act(conversationId, action('cancel'));
    expect(getConnectionWait(wait.id)?.resolution).toBe('cancelled');
  });

  it('shows an interrupted message barrier without repeatedly probing or scheduling until it is discarded', async () => {
    const original = requireWait(); activeConnection();
    const wait = updateConnectionWait({ ...original, intent: { objectiveRevision: original.objectiveRevision,
      validUntil: Date.now() + 60_000 } }, original.version);
    insertSessionInput({ id: 'blocked-correction', conversationId, clientMessageId: 'blocked-correction', requestedDelivery: 'next',
      effectiveDelivery: 'next', status: 'queued', content: 'Only today', origin,
      payload: { waitId: wait.id, objectiveRevision: wait.objectiveRevision, connectionBarrier: true } });
    setSessionInputStatus('blocked-correction', 'interrupted');
    await recovery.poll(); await recovery.poll();
    expect(syncConnections).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
    expect(recovery.snapshot(conversationId).wait).toMatchObject({ blockedInputId: 'blocked-correction', queueBlocked: true });
    setSessionInputStatus('blocked-correction', 'cancelled');
    await recovery.poll();
    expect(getConnectionWait(wait.id)?.status).toBe('queued');
    expect(drain).toHaveBeenCalledOnce();
  });

  it('does not expire the objective ahead of a pending continue control during preflight', async () => {
    requireWait(); activeConnection();
    await recovery.act(conversationId, action('check'));
    const queued = getActiveConnectionWait(conversationId)!;
    const expired = updateConnectionWait({ ...queued, intent: { objectiveRevision: queued.objectiveRevision,
      validUntil: Date.now() - 1 } }, queued.version);
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'resume-run')!;
    insertSessionInput({ id: 'continue-message', conversationId, clientMessageId: 'continue-message', requestedDelivery: 'next',
      effectiveDelivery: 'next', status: 'queued', content: '继续', origin,
      payload: { waitId: queued.id, objectiveRevision: queued.objectiveRevision, connectionAction: 'continue' } });
    expect(await recovery.preflight(input)).toBe(true);
    expect(getConnectionWait(queued.id)?.objectiveRevision).toBe(queued.objectiveRevision);
    expect(consumeConnectionResume(input)).toBe(false);
    await recovery.continueObjective(expired, 'continue-message');
    expect(getConnectionWait(queued.id)?.intent!.validUntil).toBeGreaterThan(Date.now());
    expect(getConnectionWait(queued.id)?.queuedInputId).toBe(queued.queuedInputId);
  });

  it('fences a probe when continuation confirms the same goal during checking, then queues once', async () => {
    const wait = requireWait(); activeConnection();
    let release!: (value: unknown[]) => void;
    syncConnections.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const checking = recovery.act(conversationId, action('check'));
    await vi.waitFor(() => expect(getConnectionWait(wait.id)?.checking?.phase).toBe('connection'));
    await recovery.continueObjective(wait, 'continue-during-check');
    release(listConnectorConnections({ principalId: 'local-owner' }));
    await expect(checking).rejects.toThrow('WAIT_CHANGED');
    expect(getConnectionWait(wait.id)?.objectiveRevision).toBe(wait.objectiveRevision);
    expect(getConnectionWait(wait.id)?.intent).toBeDefined();
    await recovery.poll();
    expect(getConnectionWait(wait.id)?.status).toBe('queued');
    expect(drain).toHaveBeenCalledOnce();
  });
  it('rejects an old action after reset even if the authorization completes', async () => {
    requireWait();
    const command = action('connect', { needKey: need.key });
    resetSessionRecord(conversationId, dir); activeConnection();
    await expect(recovery.act(conversationId, command)).rejects.toThrow('SESSION_CHANGED');
    expect(authorize).not.toHaveBeenCalled();
    expect(recovery.snapshot(conversationId).wait).toBeNull();
  });
  it('does not resurrect a cancelled wait from a late authorization result', async () => {
    const wait = requireWait();
    let complete!: (value: unknown) => void;
    authorize.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    const promise = recovery.act(conversationId, action('connect', { needKey: need.key }));
    await vi.waitFor(() => expect(authorize).toHaveBeenCalledOnce());
    cancelConnectionObjective(conversationId);
    complete({ connectionId: 'late', status: 'ACTIVE', connectUrl: 'https://example.test/oauth' });
    await expect(promise).rejects.toThrow('WAIT_CHANGED');
    expect(getConnectionWait(wait.id)?.resolution).toBe('cancelled');
    expect(drain).not.toHaveBeenCalled();
  });
  it('keeps network failures distinct from revoked authorization', async () => {
    requireWait(); const connection = activeConnection();
    syncConnections.mockRejectedValueOnce(new Error('Network unavailable'));
    await expect(recovery.act(conversationId, action('check'))).rejects.toThrow('Network unavailable');
    expect(listConnectorConnections({ principalId: 'local-owner' })[0].status).toBe(connection.status);
    expect(getActiveConnectionWait(conversationId)?.status).toBe('open');
  });
  it('rechecks revocation in the worker and preserves the objective', async () => {
    requireWait(); const connection = activeConnection();
    await recovery.act(conversationId, action('check'));
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'run-resume')!;
    upsertConnectorConnection({ ...connection, status: 'revoked' });
    expect(await recovery.preflight(input)).toBe(false);
    expect(getActiveConnectionWait(conversationId)?.status).toBe('open');
  });
  it('preserves completed and pending steps and the absolute time range', async () => {
    const checkpoint = {
      completedSteps: ['Feedback desk returned ticket FIXTURE-742'],
      pendingSteps: ['Read the selected work mailbox and merge results'],
      timeRange: {
        from: '2026-11-02T00:00:00+08:00',
        to: '2026-11-09T00:00:00+08:00',
        timezone: 'Asia/Shanghai',
        expression: 'last week',
      },
    };
    requireSessionConnection({
      conversationId, principalId: 'local-owner', agentId: 'main',
      summary: 'Summarize feedback tickets and work email', needs: [need], checkpoint,
    });
    activeConnection();
    await recovery.act(conversationId, action('check'));
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'run-r13')!;
    expect(input.kind).toBe('connection_resume');
    expect(input.content).toContain(JSON.stringify(checkpoint.timeRange));
    expect(input.content).toContain(checkpoint.completedSteps[0]);
    expect(input.content).toContain(checkpoint.pendingSteps[0]);
    expect(consumeConnectionResume(input)).toBe(true);
    expect(consumeConnectionResume(input)).toBe(false);
  });

  it('persists skip suppression in the internal continuation', () => {
    const wait = requireWait(); queueConnectionResolution(wait, 'skipped');
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'run-skip')!;
    expect(consumeConnectionResume(input)).toBe(true);
    expect(requireSessionConnection({ conversationId, principalId: 'local-owner', agentId: 'main', summary: 'Read Gmail', needs: [need] }).status).toBe('skipped');
  });
  it('does not turn an installation policy denial into an OAuth retry', async () => {
    requireWait();
    upsertConnectorInstallation({ id: 'gmail-local-owner', connectorId: 'gmail', principalId: 'local-owner', enabled: false,
      allowedAgentIds: [], maxScope: 'read', confirmationPolicy: 'writes', selectedAccountIds: null });
    await expect(recovery.act(conversationId, action('connect', { needKey: need.key }))).rejects.toThrow('policy');
    expect(authorize).not.toHaveBeenCalled();
  });
  it('checks authorization and queues continuation without a connected browser', async () => {
    requireWait();
    await recovery.act(conversationId, action('connect', { needKey: need.key }));
    activeConnection();
    await recovery.poll();
    expect(getActiveConnectionWait(conversationId)?.status).toBe('queued');
    expect(drain).toHaveBeenCalledOnce();
  });
  it('can retry after worker preflight fails, using a fresh queue identity', async () => {
    requireWait(); const connection = activeConnection();
    await recovery.act(conversationId, action('check'));
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const first = claimNextSessionInput(conversationId, 'run-first')!;
    upsertConnectorConnection({ ...connection, status: 'revoked' });
    expect(await recovery.preflight(first)).toBe(false);
    finishSessionInputRun(conversationId, 'run-first', 'cancelled');
    activeConnection();
    await recovery.act(conversationId, action('check'));
    const second = claimNextSessionInput(conversationId, 'run-second')!;
    expect(second.id).not.toBe(first.id);
    expect(await recovery.preflight(second)).toBe(true);
  });
  it('keeps a domain TaskRun waiting until the typed continuation is claimed', () => {
    const task = new TaskRepository().create({ title: 'Mail review', objective: 'Read email' });
    const runs = new TaskRunRepository();
    const run = runs.create({ taskId: task.id, executorKind: 'agent', executorRef: { agentId: 'main' },
      trigger: {}, correlationId: 'task-domain', idempotencyKey: 'task-domain', contractVersion: 1, conversationId });
    getSqliteDatabase().prepare('UPDATE session_inputs SET task_run_id = ? WHERE id = ?').run(run.id, 'origin');
    const wait = requireWait();
    expect(runs.get(run.id)?.status).toBe('waiting');
    expect(runs.claimNext({ owner: 'other-worker', leaseMs: 1000 })).toBeUndefined();
    queueConnectionResolution(wait, 'skipped');
    finishSessionInputRun(conversationId, 'run-original', 'suspended');
    const input = claimNextSessionInput(conversationId, 'gateway-resume')!;
    expect(input.taskRunId).toBe(run.id);
    expect(input.runId).not.toBe(run.id);
    expect(runs.claimNext({ owner: 'other-worker', leaseMs: 1000 })).toBeUndefined();
    expect(consumeConnectionResume(input)).toBe(true);
    expect(runs.get(run.id)?.status).toBe('running');
  });
  it('never exposes the removed connect tool or an OAuth URL during discovery', async () => {
    const provider = new ComposioToolProvider({ getConfig: () => config,
      getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId }),
      adapter: { createSession: async () => ({ search: async () => ({ toolSchemas: { GMAIL_FETCH_EMAILS: { inputSchema: { type: 'object' } } } }) }) } as unknown as ComposioSessionsAdapter });
    const hits = await provider.search('Gmail');
    expect(hits).toHaveLength(1);
    expect(hits[0].title).toBe('GMAIL_FETCH_EMAILS');
    expect(JSON.stringify(hits)).not.toContain('$connect');
    expect(await provider.describe('composio:gmail-local-owner:$connect')).toBeUndefined();
  });
  it('keeps two account selectors distinct while merging repeated needs', () => {
    requireSessionConnection({ conversationId, principalId: 'local-owner', agentId: 'main', summary: 'Compare two inboxes',
      needs: [{ ...need, key: 'gmail:work', accountSelector: 'Work' }, { ...need, key: 'gmail:personal', accountSelector: 'Personal' }] });
    activeConnection();
    const view = recovery.snapshot(conversationId).wait!;
    expect(view.needs).toHaveLength(2);
    expect(view.needs.every(item => item.phase === 'choose_account')).toBe(true);
  });
  it('requires a deliberate source change and leaves unrelated apps unable to satisfy Gmail', async () => {
    requireWait();
    await recovery.act(conversationId, action('replace_source', { needKey: need.key, candidateRef: 'outlook' }));
    expect(getActiveConnectionWait(conversationId)?.needs[0].target).toEqual({ type: 'connector', connectorId: 'outlook' });
    expect(getActiveConnectionWait(conversationId)?.summary).toContain('as confirmed by the user');
    expect(drain).not.toHaveBeenCalled();
  });

  it('exposes same-domain alternatives for calendar waits and preserves generic tool capability on switch', async () => {
    const calendarNeed = resolveConnectionCandidate('google-calendar', config);
    requireSessionConnection({ conversationId, principalId: 'local-owner', agentId: 'main', summary: 'Check today schedule', needs: [calendarNeed] });
    const snapshot = recovery.snapshot(conversationId);
    expect(snapshot.wait?.needs[0].alternatives).toEqual([{ candidateRef: 'outlook', label: 'Outlook' }]);
    await recovery.act(conversationId, action('replace_source', { needKey: calendarNeed.key, candidateRef: 'outlook' }));
    const switched = getActiveConnectionWait(conversationId)?.needs[0];
    expect(switched?.target).toEqual({ type: 'connector', connectorId: 'outlook' });
    expect(switched?.capabilities).toEqual(['tools']);
  });

  it('starts Gmail OAuth on the first explicit connect action', async () => {
    vi.stubEnv('XOPC_STATE_DIR', dir);
    vi.stubEnv('COMPOSIO_API_KEY', 'test-only-key');
    requireWait();
    await recovery.act(conversationId, action('connect', { needKey: need.key }));
    expect(config.connectors!.instances.gmail).toBeDefined();
    expect(authorize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ principalId: 'local-owner', toolkit: 'gmail' }));
  });
  it('does not mistake insufficient action permissions for missing OAuth', () => {
    requireSessionConnection({ conversationId, principalId: 'local-owner', agentId: 'main', summary: 'Send email', needs: [{ ...need, capabilities: ['GMAIL_SEND_EMAIL'] }] });
    activeConnection();
    const view = recovery.snapshot(conversationId).wait!;
    expect(view.needs[0].phase).toBe('blocked');
    expect(view.needs[0].reason).toContain('permissions');
  });

  it('reopens an active authorization attempt without starting a duplicate OAuth session or persisting URLs in SQLite', async () => {
    requireWait();
    const started = await recovery.act(conversationId, action('connect', { needKey: need.key }));
    expect(started.authorizationUrl).toBe('https://example.test/oauth');
    expect(started.snapshot.wait?.needs[0].phase).toBe('authorizing');
    expect(JSON.stringify(getActiveConnectionWait(conversationId))).not.toContain('https:');

    const reopened = await recovery.act(conversationId, action('reopen', { needKey: need.key }));
    expect(reopened.authorizationUrl).toBe('https://example.test/oauth');
    expect(authorize).toHaveBeenCalledTimes(1);
  });

});
