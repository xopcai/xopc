import { createHmac } from 'node:crypto';
import { describe, expect, it, vi, afterEach } from 'vitest';

import { ConfigSchema, type Config } from '@xopcai/xopc/config/schema.js';
import { MessageBus, type InboundMessage } from '@xopcai/xopc/infra/bus/index.js';
import { setChannelRealtimeEventPublisher } from '@xopcai/xopc/channels/channel-event-bridge.js';
import { dispatchChannelWebhook } from '@xopcai/xopc/channels/channel-webhook-bridge.js';

import { buildSlackAppManifest, SLACK_FULL_BOT_SCOPES, SLACK_FULL_BOT_EVENTS } from '../manifest.js';
import { parseSlackTarget, parseSlackTimestampBound } from '../state/targets.js';
import { resolveSlackAccount, slackTransportChanged } from '../state/accounts.js';
import { SlackRuntimeCaches } from '../state/caches.js';
import { slackJsonCall } from '../transport/client.js';
import {
  dispatchSlackWebhookRequest,
  parseSlackWebhookPayload,
  registerSlackWebhookHandler,
  verifySlackRequestSignature,
} from '../transport/http-webhook.js';
import { evaluateSlackInboundAccess } from '../inbound/access-control.js';
import { evaluateSlackMentionGate } from '../inbound/mention-gate.js';
import { extractSlackMessageTextWithTables } from '../inbound/history-seeder.js';
import {
  handleSlackSystemEvent,
  subscribeSlackObservedEvents,
  type SlackObservedEvent,
} from '../inbound/system-events.js';
import {
  buildSlackChartBlock,
  buildSlackTableBlock,
  compileSlackRichBatches,
  stripNativeDataBlocks,
} from '../outbound/blocks.js';
import { renderSlackMrkdwnChunks } from '../outbound/format.js';
import { buildSlackSlashOptionMenuBlocks } from '../inbound/slash-commands.js';
import {
  createSlackExecApprovalHandler,
  handleSlackExecApprovalAction,
  SLACK_APPROVAL_ACTION_PREFIX,
} from '../approvals/exec-approvals.js';
import { createSlackQueryTools } from '../tools/query-tools.js';
import { createSlackWriteTools } from '../tools/write-tools.js';
import { createSlackDoctorAdapter } from '../status/doctor.js';
import { SlackChannelPlugin } from '../plugin.js';

function makeSlackConfig(slackOverrides: Record<string, unknown> = {}): Config {
  const base = ConfigSchema.parse({});
  return {
    ...base,
    channels: {
      ...base.channels,
      slack: {
        enabled: true,
        botToken: 'xoxb-test-bot',
        appToken: 'xapp-1-AAPP1-test-app',
        ...slackOverrides,
      },
    },
  };
}

function signSlackRequest(secret: string, timestamp: string, rawBody: string): string {
  return `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`, 'utf8').digest('hex')}`;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setChannelRealtimeEventPublisher(undefined);
});

describe('Slack full-featured channel capabilities', () => {
  it('generates full-featured manifests for Socket Mode and HTTP Request URLs', () => {
    const socketManifest = buildSlackAppManifest({ mode: 'socket' });
    expect(socketManifest.settings.socket_mode_enabled).toBe(true);
    expect(socketManifest.settings.interactivity.is_enabled).toBe(true);
    expect(socketManifest.features.agent_view.suggested_prompts.length).toBeGreaterThan(0);
    expect(socketManifest.oauth_config.scopes.bot).toEqual([...SLACK_FULL_BOT_SCOPES]);
    expect(socketManifest.settings.event_subscriptions.bot_events).toEqual([...SLACK_FULL_BOT_EVENTS]);

    const httpManifest = buildSlackAppManifest({
      mode: 'http',
      requestUrl: 'https://gw.example.com/slack/events',
      nativeCommands: true,
      orgDeployEnabled: true,
    });
    expect(httpManifest.settings.socket_mode_enabled).toBe(false);
    expect(httpManifest.settings.org_deploy_enabled).toBe(true);
    expect((httpManifest.settings.event_subscriptions as Record<string, unknown>).request_url).toBe(
      'https://gw.example.com/slack/events',
    );
    expect(httpManifest.features.slash_commands.length).toBeGreaterThan(5);
  });

  it('parses workspace, legacy, and Enterprise Grid targets and timestamp bounds', () => {
    expect(parseSlackTarget('channel:C012345')).toMatchObject({ kind: 'channel', id: 'C012345', normalized: 'channel:C012345' });
    expect(parseSlackTarget('group:C012345')).toMatchObject({ kind: 'channel', id: 'C012345', normalized: 'channel:C012345' });
    expect(parseSlackTarget('<@U99999|alice>')).toMatchObject({ kind: 'user', id: 'U99999', normalized: 'user:U99999' });
    expect(parseSlackTarget('team:T111:channel:C222')).toMatchObject({
      kind: 'channel',
      id: 'C222',
      teamId: 'T111',
      normalized: 'team:T111:channel:C222',
    });
    expect(parseSlackTimestampBound('1700000000.123456')).toBe('1700000000.123456');
    expect(parseSlackTimestampBound('"2026-01-01T00:00:00Z"')).toBe('1767225600.000000');
    expect(() => parseSlackTimestampBound('""')).toThrow();
  });

  it('distinguishes live policy hot-reload from transport reconnect changes', () => {
    const cfg1 = makeSlackConfig({ groupPolicy: 'allowlist', ackReaction: 'eyes' });
    const cfg2 = makeSlackConfig({ groupPolicy: 'open', ackReaction: 'rocket' });
    const cfg3 = makeSlackConfig({ botToken: 'xoxb-rotated-token' });

    const a1 = resolveSlackAccount(cfg1);
    const a2 = resolveSlackAccount(cfg2);
    const a3 = resolveSlackAccount(cfg3);

    expect(slackTransportChanged(a1, a2)).toBe(false);
    expect(slackTransportChanged(a1, a3)).toBe(true);
  });

  it('retries HTTP 429 responses honoring Retry-After without replaying other errors', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return new Response('', { status: 429, headers: { 'retry-after': '0.01' } });
        }
        return Response.json({ ok: true, ts: '1700000000.1' }, { headers: { 'x-oauth-scopes': 'chat:write,files:read' } });
      }),
    );

    let scopes: string[] = [];
    const res = await slackJsonCall('chat.postMessage', 'xoxb-test', { channel: 'C1', text: 'hi' }, {
      onScopes: (s) => {
        scopes = s;
      },
    });
    expect(calls).toBe(2);
    expect(res.ts).toBe('1700000000.1');
    expect(scopes).toEqual(['chat:write', 'files:read']);
  });

  it('verifies HTTP webhook HMAC signatures, replay windows, and routes payloads via bridge', async () => {
    const secret = 'signing-secret-xyz';
    const nowSec = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ type: 'url_verification', challenge: 'abc-123' });
    const sig = signSlackRequest(secret, String(nowSec), body);

    expect(verifySlackRequestSignature({ signingSecret: secret, rawBody: body, timestamp: String(nowSec), signature: sig, nowSec })).toBe(true);
    expect(verifySlackRequestSignature({ signingSecret: secret, rawBody: body, timestamp: String(nowSec - 600), signature: sig, nowSec })).toBe(false);
    expect(verifySlackRequestSignature({ signingSecret: secret, rawBody: body, timestamp: String(nowSec), signature: 'v0=bad', nowSec })).toBe(false);

    expect(parseSlackWebhookPayload(body, 'application/json')).toEqual({ kind: 'url_verification', challenge: 'abc-123' });
    const formPayload = `payload=${encodeURIComponent(JSON.stringify({ type: 'block_actions', actions: [] }))}`;
    expect(parseSlackWebhookPayload(formPayload, 'application/x-www-form-urlencoded')).toMatchObject({ kind: 'interactive' });

    const unregister = registerSlackWebhookHandler({
      path: '/slack/events',
      accountId: 'default',
      handler: async (req) => {
        const parsed = parseSlackWebhookPayload(req.rawBody, req.contentType);
        return parsed.kind === 'url_verification' ? { status: 200, body: { challenge: parsed.challenge } } : { status: 200, text: '' };
      },
    });
    try {
      const viaBridge = await dispatchChannelWebhook({
        method: 'POST',
        path: '/slack/events',
        rawBody: body,
        headers: {
          'content-type': 'application/json',
          'x-slack-signature': sig,
          'x-slack-request-timestamp': String(nowSec),
        },
        query: {},
      });
      expect(viaBridge).toEqual({ status: 200, body: { challenge: 'abc-123' } });
      const direct = await dispatchSlackWebhookRequest({
        path: '/slack/unknown',
        rawBody: body,
        contentType: 'application/json',
        signature: sig,
        timestamp: String(nowSec),
      });
      expect(direct).toBeNull();
    } finally {
      unregister();
    }
  });

  it('supports implicit thread follow-ups, bot loop protection, per-channel rules, and ambient mode', () => {
    const caches = new SlackRuntimeCaches();
    const cfg = makeSlackConfig({
      groupPolicy: 'allowlist',
      channels: {
        CENG: { enabled: true, requireMention: true, allowBots: true, botLoopProtection: { enabled: true, maxTurns: 2, windowMs: 60_000 } },
        CAMBIENT: { enabled: true, ambient: true },
      },
    });
    const account = resolveSlackAccount(cfg);

    // Channel unmentioned top-level message is gated
    const gated = evaluateSlackMentionGate({
      account,
      channelRule: account.channels.CENG,
      channelType: 'channel',
      channelId: 'CENG',
      eventType: 'message',
      text: 'just talking here',
      botUserId: 'UBOT',
      isBotSender: false,
      caches,
    });
    expect(gated.admitted).toBe(false);

    // Once bot participates in thread, unmentioned follow-up is admitted implicitly
    caches.markThreadParticipated('default:_:CENG:1700000001.00');
    const followUp = evaluateSlackMentionGate({
      account,
      channelRule: account.channels.CENG,
      channelType: 'channel',
      channelId: 'CENG',
      eventType: 'message',
      text: 'can you also check staging?',
      threadTs: '1700000001.00',
      botUserId: 'UBOT',
      isBotSender: false,
      caches,
    });
    expect(followUp.admitted).toBe(true);
    expect(followUp.wasImplicitMention).toBe(true);

    // Ambient channel is flagged ambientOnly
    const ambientAccess = evaluateSlackInboundAccess({
      cfg,
      account,
      channelId: 'CAMBIENT',
      channelType: 'channel',
      senderId: 'UALICE',
      isBotSender: false,
      caches,
    });
    expect(ambientAccess.allowed).toBe(true);
    expect(ambientAccess.ambientOnly).toBe(true);

    // Bot loop protection blocks the 3rd bot turn in the window
    expect(evaluateSlackInboundAccess({ cfg, account, channelId: 'CENG', channelType: 'channel', senderId: 'BOT2', isBotSender: true, caches }).allowed).toBe(true);
    expect(evaluateSlackInboundAccess({ cfg, account, channelId: 'CENG', channelType: 'channel', senderId: 'BOT2', isBotSender: true, caches }).allowed).toBe(true);
    expect(evaluateSlackInboundAccess({ cfg, account, channelId: 'CENG', channelType: 'channel', senderId: 'BOT2', isBotSender: true, caches }).reason).toBe('bot-loop-budget-exceeded');
  });

  it('extracts pasted Slack table blocks as TSV and broadcasts observed system events to Realtime', async () => {
    const text = extractSlackMessageTextWithTables({
      text: 'Quarterly numbers:',
      blocks: [
        {
          type: 'table',
          rows: [
            [{ text: 'Region' }, { text: 'ARR' }],
            [{ text: 'APAC' }, { text: '120k' }],
          ],
        },
      ],
    });
    expect(text).toContain('Region\tARR');
    expect(text).toContain('APAC\t120k');

    const observed: SlackObservedEvent[] = [];
    const realtimeEvents: Array<Record<string, unknown>> = [];
    const unsub = subscribeSlackObservedEvents((ev) => observed.push(ev));
    setChannelRealtimeEventPublisher((eventName, ev) => {
      if (eventName === 'slack.event') realtimeEvents.push(ev);
    });

    try {
      const cfg = makeSlackConfig();
      const account = resolveSlackAccount(cfg);
      const handled = await handleSlackSystemEvent({
        event: { type: 'reaction_added', reaction: 'thumbsup', user: 'UALICE', item: { channel: 'CENG' } },
        account,
        token: 'xoxb-test',
        botUserId: 'UBOT',
        teamId: 'T1',
        caches: new SlackRuntimeCaches(),
      });
      expect(handled).toBe(true);
      expect(observed).toHaveLength(1);
      expect(observed[0]?.type).toBe('reaction_added');
      expect(realtimeEvents).toHaveLength(1);
    } finally {
      unsub();
    }
  });

  it('compiles native Block Kit charts/tables, splits >2 charts, builds adaptive slash menus, and chunks fences safely', () => {
    const chart1 = buildSlackChartBlock({
      chartType: 'bar',
      title: 'Revenue',
      categories: ['Q1', 'Q2'],
      series: [{ name: 'ARR', values: [100, 150] }],
    });
    expect(chart1.block?.type).toBe('data_visualization');

    const table = buildSlackTableBlock({
      caption: 'Pipeline',
      headers: ['Account', 'ARR'],
      rows: [['Acme', 125000]],
      rowHeaderColumnIndex: 0,
    });
    expect(table.block?.type).toBe('data_table');

    const batches = compileSlackRichBatches({
      text: 'Summary',
      charts: [
        { chartType: 'bar', title: 'C1', categories: ['A'], series: [{ name: 'S', values: [1] }] },
        { chartType: 'bar', title: 'C2', categories: ['A'], series: [{ name: 'S', values: [2] }] },
        { chartType: 'bar', title: 'C3', categories: ['A'], series: [{ name: 'S', values: [3] }] },
      ],
    });
    expect(batches).toHaveLength(2);
    expect(stripNativeDataBlocks(batches[0]!.blocks).every((b) => (b as Record<string, unknown>).type !== 'data_visualization')).toBe(true);

    const overflowMenu = buildSlackSlashOptionMenuBlocks({
      title: 'Thinking level',
      actionPrefix: 'think',
      options: [
        { label: 'Low', value: 'low' },
        { label: 'Medium', value: 'medium' },
        { label: 'High', value: 'high' },
      ],
    });
    expect((overflowMenu[0] as Record<string, unknown>).accessory).toMatchObject({ type: 'overflow' });

    const longCode = '```\n' + 'const x = 1;\n'.repeat(120) + '```';
    const chunks = renderSlackMrkdwnChunks(longCode, { limit: 600, chunkMode: 'newline', alreadyMrkdwn: true });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.startsWith('```')).toBe(true);
      expect(c.endsWith('```')).toBe(true);
    }
  });

  it('handles native Slack Exec Approval cards with approver authorization and card updates', async () => {
    const apiCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input));
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        apiCalls.push({ path: url.pathname, body });
        if (url.pathname === '/api/chat.postMessage') {
          return Response.json({ ok: true, ts: '1700000100.01' });
        }
        return Response.json({ ok: true });
      }),
    );

    const cfg = makeSlackConfig({
      execApprovals: { enabled: true, approvers: ['UADMIN'], target: 'channel', timeoutMs: 10_000 },
    });
    const handler = createSlackExecApprovalHandler();
    expect(handler.isEnabled(cfg, { channel: 'slack' })).toBe(true);

    const decisionPromise = handler.requestApproval(cfg, {
      conversationId: 'conv-1',
      channel: 'slack',
      chatId: 'channel:CENG',
      toolName: 'exec_command',
      summary: 'rm -rf ./build',
    });

    await expect.poll(() => apiCalls.some((c) => c.path === '/api/chat.postMessage')).toBe(true);
    const posted = apiCalls.find((c) => c.path === '/api/chat.postMessage')!;
    const actionsBlock = (posted.body.blocks as Array<Record<string, unknown>>).find((b) => b.type === 'actions')!;
    const approveBtn = (actionsBlock.elements as Array<Record<string, unknown>>)[0]!;
    const actionId = String(approveBtn.action_id);
    expect(actionId.startsWith(SLACK_APPROVAL_ACTION_PREFIX)).toBe(true);

    // Unauthorized user is rejected
    const deniedActor = await handleSlackExecApprovalAction({ actionId, actorUserId: 'UOTHER' });
    expect(deniedActor.handled).toBe(true);
    expect(deniedActor.ephemeralMessage).toContain('not authorized');

    // Authorized approver approves and updates the card
    const approvedActor = await handleSlackExecApprovalAction({ actionId, actorUserId: 'UADMIN' });
    expect(approvedActor.handled).toBe(true);
    expect(await decisionPromise).toBe(true);
    expect(apiCalls.some((c) => c.path === '/api/chat.update')).toBe(true);
  });

  it('executes Slack query and write AgentTools with action gating and profile hydration', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = new URL(String(input));
        calls.push(url.pathname);
        switch (url.pathname) {
          case '/api/conversations.list':
            return Response.json({
              ok: true,
              channels: [
                { id: 'C1', name: 'general', is_member: true, topic: { value: 'News' }, purpose: { value: '' } },
                { id: 'CBLOCKED', name: 'secret', is_member: true },
              ],
            });
          case '/api/conversations.history':
            return Response.json({
              ok: true,
              messages: [{ ts: '1700000010.01', user: 'UALICE', text: 'Hello <@UBOB>!' }],
            });
          case '/api/users.info':
            return Response.json({
              ok: true,
              user: { id: 'UALICE', name: 'alice', profile: { display_name_normalized: 'Alice Chen' } },
            });
          case '/api/chat.postMessage':
            return Response.json({ ok: true, ts: '1700000020.01' });
          case '/api/reactions.add':
            return Response.json({ ok: true });
          case '/api/conversations.open':
            return Response.json({ ok: true, channel: { id: 'DNEW1' } });
          default:
            return Response.json({ ok: true });
        }
      }),
    );

    const cfg = makeSlackConfig({
      channels: { CBLOCKED: { enabled: false } },
      actions: { channels: false },
    });
    const caches = new SlackRuntimeCaches();
    const deps = {
      getConfig: () => cfg,
      getIdentity: () => ({ teamId: 'T1', userId: 'UBOT', botId: 'B1', isEnterpriseInstall: false, scopes: [] }),
      caches,
    };

    const queryTools = new Map(createSlackQueryTools(deps).map((t) => [t.name, t]));
    const writeTools = new Map(createSlackWriteTools(deps).map((t) => [t.name, t]));

    // 1. List channels filters out disabled CBLOCKED
    const listRes = await queryTools.get('slack_list_channels')!.execute('1', {});
    expect((listRes.details as { channels: Array<{ id: string }> }).channels.map((c) => c.id)).toEqual(['C1']);

    // 2. Read messages hydrates author & mention userProfiles
    const readRes = await queryTools.get('slack_read_messages')!.execute('2', { channelId: 'C1' });
    expect((readRes.details as { messages: Array<{ user_profile?: { display_name?: string } }> }).messages[0]?.user_profile?.display_name).toBe('Alice Chen');

    // 3. Search without userToken returns clean guidance instead of crashing
    const searchRes = await queryTools.get('slack_search_messages')!.execute('3', { query: 'deploy' });
    expect((searchRes.details as { error?: string }).error).toBe('user_token_required');

    // 4. Send message + react + open DM
    const sendRes = await writeTools.get('slack_send_message')!.execute('4', {
      target: 'channel:C1',
      text: 'Status update',
      tables: [{ headers: ['Service', 'Latency'], rows: [['API', 42]] }],
    });
    expect((sendRes.details as { ok: boolean }).ok).toBe(true);

    const reactRes = await writeTools.get('slack_manage_message')!.execute('5', {
      action: 'react',
      channelId: 'C1',
      timestamp: '1700000020.01',
      emoji: 'white_check_mark',
    });
    expect((reactRes.details as { ok: boolean }).ok).toBe(true);

    const openRes = await writeTools.get('slack_manage_conversation')!.execute('6', {
      action: 'open',
      userIds: ['UALICE'],
    });
    expect((openRes.details as { channelId: string }).channelId).toBe('DNEW1');

    // 5. Creating a channel is blocked by default actions.channels=false gate
    await expect(
      writeTools.get('slack_manage_conversation')!.execute('7', { action: 'create', name: 'new-room' }),
    ).rejects.toThrow('disabled');
  });

  it('reports missing OAuth scopes in Doctor checks and handles HTTP mode end-to-end', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/auth.test') {
          return Response.json(
            { ok: true, team_id: 'T1', team: 'Acme', user_id: 'UBOT', bot_id: 'B1' },
            { headers: { 'x-oauth-scopes': 'app_mentions:read,chat:write,im:history' } },
          );
        }
        if (url.pathname === '/api/apps.connections.open') {
          return Response.json({ ok: true, url: 'wss://wss.slack.com/link/?ticket=1' });
        }
        return Response.json({ ok: true });
      }),
    );

    const cfg = makeSlackConfig();
    const doctor = createSlackDoctorAdapter();
    const checks = await doctor.check({ cfg });
    expect(checks.some((c) => c.id === 'slack.default.probe' && c.status === 'pass')).toBe(true);
    const scopeCheck = checks.find((c) => c.id === 'slack.default.scopes');
    expect(scopeCheck?.status).toBe('warn');
    expect(scopeCheck?.message).toContain('files:read');

    // Verify HTTP Request URL mode startup + signed webhook event admission
    const httpCfg = makeSlackConfig({
      mode: 'http',
      signingSecret: 'http-secret-1',
      webhookPath: '/slack/test-events',
      dmPolicy: 'open',
    });
    const bus = new MessageBus();
    const admitted: InboundMessage[] = [];
    bus.on('inbound', (m) => admitted.push(m));
    const resolveRouteSpy = vi.fn(() => ({ conversationId: 'conv-http-1', agentId: 'main' }) as never);
    const plugin = new SlackChannelPlugin();
    const privateAdmission = vi.fn(({ text }: { text: string }) => text.includes('<@UOWNER>'));
    await plugin.init({
      bus,
      config: { ...httpCfg, session: { ...httpCfg.session, dmScope: 'main' } } as Config,
      channelConfig: httpCfg.channels.slack as Record<string, unknown>,
      host: {
        resolveRoute: resolveRouteSpy,
        acceptPrivateSlackMessage: privateAdmission,
        issuePairingChallenge: vi.fn() as never,
        registerPairingChannelResolver: vi.fn() as never,
        warn: vi.fn(),
      },
    });
    await plugin.start();
    try {
      expect(plugin.channelIsRunning()).toBe(true);
      const rawBody = JSON.stringify({
        type: 'event_callback',
        event_id: 'Ev-http-1',
        api_app_id: 'AAPP1',
        team_id: 'T1',
        authorizations: [{ is_bot: true, team_id: 'T1', user_id: 'UBOT' }],
        event: {
          type: 'message',
          channel_type: 'im',
          channel: 'DHTTP1',
          user: 'UALICE',
          text: 'Hello via HTTP webhook',
          ts: '1700000999.01',
        },
      });
      const ts = String(Math.floor(Date.now() / 1000));
      const res = await dispatchChannelWebhook({
        method: 'POST',
        path: '/slack/test-events',
        rawBody,
        headers: {
          'content-type': 'application/json',
          'x-slack-signature': signSlackRequest('http-secret-1', ts, rawBody),
          'x-slack-request-timestamp': ts,
        },
        query: {},
      });
      expect(res?.status).toBe(200);
      await expect.poll(() => admitted.length).toBe(1);
      const privateRequest = rawBody
        .replace('Ev-http-1', 'Ev-http-2')
        .replace('Hello via HTTP webhook', '<@UOWNER> review')
        .replace('1700000999.01', '1700000999.02');
      const deliver = () =>
        dispatchChannelWebhook({
          method: 'POST',
          path: '/slack/test-events',
          rawBody: privateRequest,
          headers: {
            'content-type': 'application/json',
            'x-slack-signature': signSlackRequest('http-secret-1', ts, privateRequest),
            'x-slack-request-timestamp': ts,
          },
          query: {},
        });
      privateAdmission.mockImplementationOnce(() => {
        throw new Error('storage unavailable');
      });
      expect((await deliver())?.status).toBe(503);
      expect((await deliver())?.status).toBe(200);
      expect(privateAdmission).toHaveBeenCalledWith(expect.objectContaining({ team: 'T1', text: '<@UOWNER> review' }));
      expect(admitted).toHaveLength(1);
      expect(admitted[0]?.content).toBe('Hello via HTTP webhook');
      expect(resolveRouteSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: 'slack',
          peerKind: 'direct',
          config: expect.objectContaining({
            session: expect.objectContaining({ dmScope: 'per-account-channel-peer' }),
          }),
        }),
      );
    } finally {
      await plugin.stop();
      bus.shutdown();
    }
  });
});
