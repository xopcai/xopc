import { z } from 'zod';
import type { ConnectionNeed, ConnectionNeedView } from '@xopcai/gateway-contract';

import { ConnectOAuth, browserLink } from '../auth/oauth/connect.js';
import type { Config } from '../config/schema.js';
import { discoverConnect } from '../platform/resolution.js';

export const managedSlackId = 'xopc-connect-slack';
export const channelTool = 'slack_list_channels';
const id = z.string().min(1).max(160);
const account = z.object({ teamId: id, userId: id, label: id });
const connection = z.object({
  connectorId: z.literal('slack'), backend: z.literal('xopc_connect'), connectionId: id,
  account, epoch: z.number().int().positive(), status: id,
  capabilities: z.object({ 'channels.list': z.object({ state: id }).optional() }),
});
const attempt = z.object({
  attemptId: id, status: id, expiresAt: z.string().datetime(), authorizationUrl: z.string().optional(),
  account: account.optional(), connectionId: id.optional(),
});
type Managed = NonNullable<ConnectionNeed['managed']>;
type Choice = NonNullable<Managed['accounts']>[number];

export function connectEnabled(config?: Config) {
  return process.env.XOPC_CONNECT_SLACK === '1' && config?.platform.mode === 'connected' && config.platform.discovery.capabilities.connectors === true;
}

export async function connectClient(config?: Config, signal?: AbortSignal) {
  if (!connectEnabled(config) || config?.platform.mode !== 'connected') throw new Error('Connect is disabled');
  const timeout = AbortSignal.timeout(15000);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const oauth = new ConnectOAuth(await discoverConnect(config.platform.discovery, bounded), config.platform.workspaceId, bounded);
  let token = await oauth.token();
  async function request<T>(path: string, schema: z.ZodType<T>, body?: object, key?: string, method = body ? 'POST' : 'GET', retry = true): Promise<T> {
    if (!token) throw new Error('Connect login required');
    const response = await fetch(oauth.endpoint.resource + path, {
      method, redirect: 'error', signal: bounded,
      headers: { Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json',
        ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(body),
    });
    if (response.status === 401 && retry) {
      const refreshed = await oauth.token(token.access_token);
      if (refreshed && refreshed.grant === token.grant) {
        token = refreshed;
        return request(path, schema, body, key, method, false);
      }
    }
    if (!response.ok) throw Object.assign(new Error('Connect request failed (' + response.status + ')'), { status: response.status });
    const parsed = schema.safeParse(response.status === 204 ? undefined : await response.json().catch(() => null));
    if (!parsed.success) throw new Error('Invalid Connect response');
    return parsed.data;
  }
  async function accounts(): Promise<Choice[]> {
    if (!token) return [];
    const result = await request('/connections', z.object({ items: z.array(z.unknown()) }));
    const slack = result.items.filter(item => (item as { connectorId?: string } | null)?.connectorId === 'slack');
    const parsed = z.array(connection).safeParse(slack);
    if (!parsed.success) throw new Error('Invalid Slack connection');
    return parsed.data.filter(item => item.status === 'active' && item.capabilities['channels.list']?.state === 'ready')
      .map(item => ({ ...item.account, id: item.connectionId, epoch: item.epoch }));
  }
  async function revision(connectionId: string) {
    const result = await request('/tools?connectionId=' + encodeURIComponent(connectionId),
      z.object({ items: z.array(z.object({ name: id, effect: id, delivery: id, approval: id, revision: id })) }));
    return result.items.find(tool => tool.name === channelTool && tool.effect === 'read'
      && tool.delivery === 'standard' && tool.approval === 'never')?.revision;
  }
  const state = { backendId: oauth.backendId, platformId: oauth.endpoint.platformId, grant: token?.grant };
  return { oauth, state, accounts, revision, request };
}

export async function managedNeed(config?: Config): Promise<ConnectionNeed> {
  const client = await connectClient(config);
  const accounts = await client.accounts();
  return { key: managedSlackId, target: { type: 'connector', connectorId: managedSlackId }, label: 'Slack',
    capabilities: ['channels.list'], managed: { ...client.state, accounts,
      stage: accounts.length ? 'choose' : client.state.grant ? 'slack' : 'device' } };
}

export function managedView(need: ConnectionNeed): ConnectionNeedView {
  const state = need.managed!;
  const expired = need.attempt && need.attempt.expiresAt <= Date.now();
  return { ...need, label: state.stage === 'device' ? 'XOPC Connect' : 'Slack', authorizationMode: 'browser',
    phase: expired ? 'reconnect' : state.stage === 'ready' ? 'ready'
      : state.stage === 'choose' || state.stage === 'confirm' ? 'choose_account'
      : need.attempt ? 'authorizing' : state.failure ? 'reconnect' : 'connect',
    accounts: (state.accounts ?? []).map(item => ({ id: item.id,
      label: [item.label, item.teamId, item.userId].join(' · ') })) };
}

export async function advanceManaged(config: Config, need: ConnectionNeed, action: {
  action: string; accountId?: string; idempotencyKey: string;
}, signal?: AbortSignal): Promise<{ need: ConnectionNeed; authorizationUrl?: string }> {
  const state = need.managed!;
  const client = await connectClient(config, signal);
  const { oauth, request } = client;
  if (state.backendId !== client.state.backendId) throw new Error('Connect platform changed. Cancel this request.');
  const reset = (failure?: Managed['failure']): ConnectionNeed => ({
    ...need, attempt: undefined, connectionId: undefined, accountId: undefined,
    managed: { ...client.state, stage: client.state.grant ? 'slack' : 'device', failure },
  });
  const current = need.attempt;
  const path = '/authorizations/' + encodeURIComponent(current?.id ?? '');
  if (action.action === 'cancel' || action.action === 'skip') {
    if (current && state.stage === 'device') oauth.cancel(current.id);
    else if (current && state.grant === client.state.grant) await request(path, z.undefined(), undefined, undefined, 'DELETE');
    return { need };
  }
  if (action.action === 'select_account' && (!['choose', 'confirm'].includes(state.stage) ||
    !state.accounts?.some(item => item.id === action.accountId))) throw new Error('Slack account is unavailable');
  if (state.grant !== client.state.grant) return { need: reset('changed') };
  if (action.action === 'connect') {
    if (current && current.expiresAt > Date.now() && state.stage !== 'confirm') throw new Error('Authorization already started');
    if (!client.state.grant) {
      const device = await oauth.start();
      return { need: { ...reset(), attempt: device.attempt }, authorizationUrl: device.url };
    }
    if (current && state.stage === 'confirm') await request(path, z.undefined(), undefined, undefined, 'DELETE');
    const started = await request('/authorizations', attempt, { connectorId: 'slack', capabilities: ['channels.list'] }, action.idempotencyKey);
    return { need: { ...reset(), attempt: { id: started.attemptId, expiresAt: Date.parse(started.expiresAt) } },
      authorizationUrl: browserLink(started.authorizationUrl!, oauth.endpoint.issuer, '/api/v1/connectors/slack/start') };
  }
  if (current && current.expiresAt <= Date.now()) return { need: reset('expired') };
  if (state.stage === 'device' && current) {
    if (action.action === 'reopen' && oauth.reopen(current.id)) return { need, authorizationUrl: oauth.reopen(current.id) };
    const result = await oauth.poll(current.id);
    if (result !== 'connected') return { need: result === 'pending' ? need : reset('expired') };
    const next = await managedNeed(config);
    if (next.managed?.grant !== current.id) throw new Error('Connect grant changed');
    return { need: { ...need, attempt: undefined, managed: next.managed } };
  }
  let selected = state.accounts?.find(item => item.id === (action.action === 'select_account' ? action.accountId : need.connectionId));
  let connectionId = selected?.id;
  if (current) {
    const confirming = action.action === 'select_account' && state.stage === 'confirm';
    if (confirming && !selected) throw new Error('Slack account changed');
    const response = confirming
      ? await request(path + '/confirm', attempt, { teamId: selected!.teamId, userId: selected!.userId })
      : await request(path, attempt);
    if (response.attemptId !== current.id) throw new Error('Slack authorization changed');
    if (response.status === 'pending' || response.status === 'exchanging') {
      return { need, authorizationUrl: action.action === 'reopen' && response.authorizationUrl
        ? browserLink(response.authorizationUrl, oauth.endpoint.issuer, '/api/v1/connectors/slack/start') : undefined };
    }
    if (response.status === 'awaiting_confirmation' && response.account) {
      return { need: { ...need, managed: { ...state, stage: 'confirm',
        accounts: [{ ...response.account, id: current.id }] } } };
    }
    if (response.status !== 'succeeded' || !response.connectionId) {
      return { need: reset(response.status === 'denied' || response.status === 'expired' ? response.status : 'failed') };
    }
    selected = state.accounts?.[0];
    connectionId = response.connectionId;
  }
  if (!selected || !connectionId) return { need };
  const fresh = (await client.accounts()).find(item => item.id === connectionId);
  if (!fresh || fresh.teamId !== selected.teamId || fresh.userId !== selected.userId ||
    (selected.epoch && selected.epoch !== fresh.epoch)) return { need: reset('changed') };
  const revision = await client.revision(connectionId);
  if (!revision || (state.revision && state.revision !== revision)) return { need: reset('changed') };
  return { need: { ...need, attempt: undefined, connectionId, accountId: connectionId,
    managed: { ...state, stage: 'ready', accounts: [fresh], epoch: fresh.epoch, revision } } };
}
