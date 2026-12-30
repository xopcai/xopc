import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelConnectionIssue, ChannelConnectionProblem } from '@xopcai/xopc/channels/channel-domain.js';
import type { MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import type {
  ChannelCapabilities,
  ChannelDoctorAdapter,
  ChannelDoctorCheckResult,
  ChannelOutboundAdapter,
  ChannelPlugin,
  ChannelPluginDefaults,
  ChannelPluginInitOptions,
  ChannelPluginReloadMeta,
  ChannelPluginStartOptions,
  ChannelStatusAdapter,
  ChannelStreamingAdapter,
  ChatType,
} from '@xopcai/xopc/channels/plugin-types.js';
import type { ChannelDirectoryAdapter } from '@xopcai/xopc/channels/plugins/types.adapters.js';
import { createStandardPairingAdapter } from '@xopcai/xopc/channels/pairing/pairing-store-adapter.js';
import { createEnterpriseSetup, type EnterpriseRegistration } from '@xopcai/xopc/channels/enterprise/setup.js';
import { loadEnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';
import { postJson, record, runChannelSocket, string } from '@xopcai/xopc/channels/enterprise/socket.js';

import { DingTalkConfigSchema } from './schema/config-schema.js';
import {
  DEFAULT_DINGTALK_ACCOUNT_ID,
  dingtalkTransportChanged,
  getDingTalkConfig,
  listDingTalkAccountIds,
  resolveDingTalkAccount,
  resolveDingTalkPairingPaths,
  setDingTalkPairingConfig,
  type ResolvedDingTalkAccount,
} from './state/accounts.js';
import { DingTalkRuntimeCaches } from './state/caches.js';
import {
  DINGTALK_BOT_TOPIC,
  DINGTALK_REGISTRATION_BASE,
  DingTalkClient,
} from './transport/client.js';
import { createDingTalkInboundPipeline } from './inbound/pipeline.js';
import { createDingTalkStreamingAdapter } from './streaming/streaming-adapter.js';

interface AccountRuntime {
  accountId: string;
  controller: AbortController;
  client: DingTalkClient;
  task?: Promise<void>;
  online: boolean;
  connecting: boolean;
  connectionIssue?: ChannelConnectionIssue;
  lastError?: string;
}

async function registrationCall(action: string, body: object, signal: AbortSignal) {
  const response = record(await postJson(`${DINGTALK_REGISTRATION_BASE}/${action}`, body, signal));
  if (response.errcode !== 0) throw new Error('DingTalk registration request was rejected');
  return response;
}

export async function beginDingTalkRegistration(signal: AbortSignal): Promise<EnterpriseRegistration> {
  const init = await registrationCall('init', { source: 'DING_DWS_CLAW' }, signal);
  if (!string(init.nonce)) throw new Error('DingTalk did not issue a registration nonce');
  const result = await registrationCall('begin', { nonce: init.nonce }, signal);
  const code = string(result.device_code);
  const url = string(result.verification_uri_complete);
  const verification = new URL(url);
  if (!code || verification.protocol !== 'https:' || verification.username || verification.password) {
    throw new Error('DingTalk did not issue a valid verification URL');
  }
  return {
    qrPayload: url,
    ...(verification.origin === 'https://open-dev.dingtalk.com'
      ? { deviceVerification: { url, userCode: string(result.user_code) || undefined } }
      : {}),
    expiresInSec: Math.min(600, Math.max(1, Number(result.expires_in) || 300)),
    intervalMs: Math.min(15_000, Math.max(1000, (Number(result.interval) || 3) * 1000)),
    async poll(pollSignal) {
      const state = await registrationCall('poll', { device_code: code }, pollSignal);
      if (state.status === 'EXPIRED' || state.status === 'FAIL') return 'expired';
      if (state.status !== 'SUCCESS') return;
      const credentials = { id: string(state.client_id), secret: string(state.client_secret) };
      return credentials.id && credentials.secret ? credentials : 'expired';
    },
  };
}

function stripSecrets(obj: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...obj };
  delete copy.clientSecret;
  if (copy.accounts && typeof copy.accounts === 'object' && !Array.isArray(copy.accounts)) {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(copy.accounts as Record<string, unknown>)) {
      clean[k] = v && typeof v === 'object' && !Array.isArray(v) ? stripSecrets(v as Record<string, unknown>) : v;
    }
    copy.accounts = clean;
  }
  return copy;
}

function parseTarget(to: string): { target: string; isGroup: boolean } | undefined {
  if (to.startsWith('group:')) {
    const target = to.slice('group:'.length).trim();
    return target ? { target, isGroup: true } : undefined;
  }
  if (to.startsWith('user:')) {
    const target = to.slice('user:'.length).trim();
    return target ? { target, isGroup: false } : undefined;
  }
  const trimmed = to.trim();
  return trimmed ? { target: trimmed, isGroup: false } : undefined;
}

export class DingTalkChannelPlugin implements ChannelPlugin<ResolvedDingTalkAccount> {
  readonly id = 'dingtalk' as const;
  readonly reload: ChannelPluginReloadMeta = { configPrefixes: ['channels.dingtalk'] };

  readonly meta = {
    id: 'dingtalk',
    label: 'DingTalk',
    selectionLabel: 'DingTalk',
    docsPath: '/channels/dingtalk',
    blurb: 'Full-featured DingTalk Stream bot with rich media, AI Card streaming, and workspace tools',
    order: 40,
    deferConnectUntilAfterListen: true,
  } as const;

  readonly capabilities: ChannelCapabilities = {
    chatTypes: ['direct', 'group'] as ChatType[],
    reactions: false,
    threads: false,
    media: true,
    nativeCommands: false,
    blockStreaming: true,
  };

  readonly defaults: ChannelPluginDefaults = {
    queue: { debounceMs: 0 },
    outbound: { textChunkLimit: 3800 },
  };

  readonly configSchema = {
    schema: {},
    validate: (raw: unknown) => {
      const r = DingTalkConfigSchema.safeParse(raw);
      return r.success ? { ok: true as const } : { ok: false as const, errors: [r.error.message] };
    },
  };

  readonly configSurface = {
    buildConfigSurface(cfg: Config) {
      const raw = cfg.channels?.dingtalk;
      return raw && typeof raw === 'object' && !Array.isArray(raw)
        ? stripSecrets(raw as Record<string, unknown>)
        : {};
    },
  };

  readonly pairing = createStandardPairingAdapter('dingtalk');
  readonly caches = new DingTalkRuntimeCaches();

  readonly runtimeActions = createEnterpriseSetup({
    channel: 'dingtalk',
    credentialFields: ['clientId', 'clientSecret'],
    credentialLabels: ['Client ID', 'Client Secret'],
    begin: beginDingTalkRegistration,
    verify: async (credentials) => {
      const client = new DingTalkClient(credentials.id, credentials.secret);
      await client.openStreamEndpoint();
    },
  });

  private cfg: Config = {} as Config;
  private bus!: MessageBus;
  private host!: NonNullable<ChannelPluginInitOptions['host']>;
  private runtimes = new Map<string, AccountRuntime>();
  private clients = new Map<string, DingTalkClient>();
  private inbound?: ReturnType<typeof createDingTalkInboundPipeline>;

  config = {
    listAccountIds: (cfg: Config) => listDingTalkAccountIds(cfg),
    resolveAccount: (cfg: Config, accountId?: string | null) => resolveDingTalkAccount(cfg, accountId),
    isEnabled: (account: ResolvedDingTalkAccount) => account.enabled,
    isConfigured: (account: ResolvedDingTalkAccount) => account.configured,
    defaultAccountId: () => DEFAULT_DINGTALK_ACCOUNT_ID,
    describeAccount: (account: ResolvedDingTalkAccount) => {
      const rt = this.runtimes.get(account.accountId);
      return {
        accountId: account.accountId,
        channelId: 'dingtalk',
        enabled: account.enabled,
        configured: account.configured,
        status: rt?.online ? 'connected' : rt?.connecting ? 'connecting' : 'disconnected',
        error: rt?.lastError,
      };
    },
  };

  getConfig(): Config {
    return this.cfg;
  }

  getClient(accountId = DEFAULT_DINGTALK_ACCOUNT_ID): DingTalkClient | undefined {
    const rt = this.runtimes.get(accountId);
    if (rt) return rt.client;
    const cached = this.clients.get(accountId);
    if (cached) return cached;
    const account = resolveDingTalkAccount(this.cfg, accountId);
    if (account.clientId && account.clientSecret) {
      const client = new DingTalkClient(account.clientId, account.clientSecret);
      this.clients.set(accountId, client);
      return client;
    }
    return undefined;
  }

  async init(options: ChannelPluginInitOptions): Promise<void> {
    if (!options.host) throw new Error('Channel host services are unavailable');
    this.host = options.host;
    this.cfg = options.config;
    this.bus = options.bus;
    setDingTalkPairingConfig(options.config);

    options.host.registerPairingChannelResolver('dingtalk', {
      resolvePaths: (accountId) => {
        const res = resolveDingTalkPairingPaths(this.cfg, accountId || DEFAULT_DINGTALK_ACCOUNT_ID);
        return { pairingPath: res.pairingPath, allowPath: res.allowPath };
      },
      resolveAccountIds: (config) => listDingTalkAccountIds(config),
    });

    this.inbound = createDingTalkInboundPipeline({
      getConfig: () => this.cfg,
      bus: this.bus,
      host: this.host,
      caches: this.caches,
      getClient: (accountId) => this.getClient(accountId),
    });
  }

  async start(options?: ChannelPluginStartOptions): Promise<void> {
    const ids = options?.accountId ? [options.accountId] : listDingTalkAccountIds(this.cfg);
    for (const accountId of ids) {
      await this.startAccount(accountId);
    }
  }

  private async startAccount(accountId: string): Promise<void> {
    if (this.runtimes.has(accountId)) return;
    const account = resolveDingTalkAccount(this.cfg, accountId);
    if (!account.enabled || !account.configured || !account.clientId || !account.clientSecret) return;

    const client = new DingTalkClient(account.clientId, account.clientSecret);
    this.clients.set(accountId, client);
    const scope = JSON.stringify([accountId, account.clientId]);
    const controller = new AbortController();
    let restored = false;
    const restoreInbox = () => {
      if (restored) return;
      this.bus.restoreDurableInbound('dingtalk', scope);
      restored = true;
    };

    const rt: AccountRuntime = {
      accountId,
      controller,
      client,
      online: false,
      connecting: true,
    };
    this.runtimes.set(accountId, rt);
    restoreInbox();
    this.host.notifyStatusChanged?.();

    const task = runChannelSocket(
      controller.signal,
      async () => ({
        endpoint: await client.openStreamEndpoint(controller.signal),
        receive: async (frame, socket) => {
          const envelope = record(frame);
          const headers = record(envelope.headers);
          const callbackId = string(headers.messageId);
          if (!callbackId) return;

          if (envelope.type === 'SYSTEM' && (headers.topic === 'ping' || headers.topic === 'disconnect')) {
            socket.send(
              JSON.stringify({ code: 200, headers, message: 'OK', data: envelope.data }),
              () => {
                if (headers.topic === 'disconnect') socket.close();
              },
            );
            return;
          }

          if (envelope.type !== 'CALLBACK' || headers.topic !== DINGTALK_BOT_TOPIC) return;

          let payload: unknown;
          try {
            payload = typeof envelope.data === 'string' ? JSON.parse(envelope.data) : envelope.data;
          } catch {
            payload = undefined;
          }

          if (payload && !controller.signal.aborted && this.inbound) {
            await this.inbound.handleCallback(accountId, scope, payload, restoreInbox);
          }

          if (socket.readyState === socket.OPEN) {
            socket.send(
              JSON.stringify({
                code: 200,
                headers: { messageId: callbackId, contentType: 'application/json' },
                message: 'OK',
                data: JSON.stringify({ response: {} }),
              }),
            );
          }
        },
      }),
      (socket) => {
        if (this.runtimes.get(accountId) !== rt) return;
        if (socket) restoreInbox();
        const nextOnline = Boolean(socket);
        const changed = rt.online !== nextOnline || (nextOnline && rt.connecting);
        rt.online = nextOnline;
        if (nextOnline) {
          rt.connecting = false;
          rt.connectionIssue = undefined;
          rt.lastError = undefined;
        }
        if (changed) this.host.notifyStatusChanged?.();
      },
      (message, issue) => {
        if (this.runtimes.get(accountId) === rt && (!rt.online || issue)) {
          rt.connecting = false;
          rt.connectionIssue = issue ?? 'retrying';
          rt.lastError = message;
          this.host.notifyStatusChanged?.();
        }
        this.host.warn(message ?? 'DingTalk Stream connection failed; retrying');
      },
    )
      .then(() => {
        if (this.runtimes.get(accountId) !== rt) return;
        rt.online = false;
        rt.connecting = false;
        if (rt.connectionIssue === 'retrying') rt.connectionIssue = undefined;
        this.host.notifyStatusChanged?.();
      })
      .catch((err) => {
        if (this.runtimes.get(accountId) !== rt) return;
        rt.online = false;
        rt.connecting = false;
        rt.connectionIssue = undefined;
        rt.lastError = err instanceof Error ? err.message : String(err);
        this.host.notifyStatusChanged?.();
        this.host.warn('DingTalk transport stopped unexpectedly');
      });

    rt.task = task;
  }

  private async stopAccount(accountId: string): Promise<void> {
    const rt = this.runtimes.get(accountId);
    if (!rt) return;
    this.runtimes.delete(accountId);
    rt.online = false;
    rt.connecting = false;
    rt.connectionIssue = undefined;
    rt.controller.abort();
    await rt.task;
    this.host?.notifyStatusChanged?.();
  }

  async stop(): Promise<void> {
    await this.inbound?.flushAll();
    const ids = [...this.runtimes.keys()];
    for (const id of ids) {
      await this.stopAccount(id);
    }
    this.clients.clear();
  }

  async onConfigUpdated(newConfig: Config): Promise<void> {
    const prevCfg = this.cfg;
    this.cfg = newConfig;
    setDingTalkPairingConfig(newConfig);

    const prevIds = new Set(listDingTalkAccountIds(prevCfg));
    const nextIds = new Set(listDingTalkAccountIds(newConfig));

    for (const id of prevIds) {
      if (!nextIds.has(id)) {
        await this.stopAccount(id);
        this.clients.delete(id);
      }
    }

    for (const id of nextIds) {
      const prev = resolveDingTalkAccount(prevCfg, id);
      const next = resolveDingTalkAccount(newConfig, id);
      if (dingtalkTransportChanged(prev, next)) {
        await this.stopAccount(id);
        this.clients.delete(id);
        if (next.enabled && next.configured) {
          await this.startAccount(id);
        }
      } else if (next.enabled && next.configured && !this.runtimes.has(id)) {
        await this.startAccount(id);
      }
    }
  }

  async reloadConfig(newConfig: Config): Promise<void> {
    await this.onConfigUpdated(newConfig);
  }

  channelIsRunning(_cfg: Config): boolean {
    for (const rt of this.runtimes.values()) {
      if (rt.online) return true;
    }
    return false;
  }

  channelIsConnecting(_cfg: Config): boolean {
    for (const rt of this.runtimes.values()) {
      if (!rt.online && rt.connecting) return true;
    }
    return false;
  }

  channelConnectionProblem(_cfg: Config): ChannelConnectionProblem | undefined {
    for (const rt of this.runtimes.values()) {
      if (rt.connectionIssue) {
        return rt.accountId === DEFAULT_DINGTALK_ACCOUNT_ID
          ? { issue: rt.connectionIssue }
          : { issue: rt.connectionIssue, accountId: rt.accountId };
      }
    }
    return undefined;
  }

  outbound: ChannelOutboundAdapter = {
    deliveryMode: 'direct',
    textChunkLimit: 3800,
    sendText: async (ctx) => {
      const accountId = ctx.accountId?.trim() || DEFAULT_DINGTALK_ACCOUNT_ID;
      const account = resolveDingTalkAccount(ctx.cfg ?? this.cfg, accountId);
      const client = this.getClient(accountId);
      if (!client) throw new Error('DingTalk is disconnected');
      const parsed = parseTarget(ctx.to);
      if (!parsed) throw new Error(`Invalid DingTalk recipient: ${ctx.to}`);
      const messageId = await client.sendMarkdownMessages(
        parsed.target,
        parsed.isGroup,
        ctx.text,
        account.textChunkLimit,
      );
      return { channel: 'dingtalk', chatId: ctx.to, messageId, success: true };
    },
    sendMedia: async (ctx) => {
      const accountId = ctx.accountId?.trim() || DEFAULT_DINGTALK_ACCOUNT_ID;
      const client = this.getClient(accountId);
      if (!client) throw new Error('DingTalk is disconnected');
      const parsed = parseTarget(ctx.to);
      if (!parsed) throw new Error(`Invalid DingTalk recipient: ${ctx.to}`);
      const mediaUrl = ctx.mediaUrl?.trim();
      if (!mediaUrl) throw new Error('DingTalk mediaUrl is required');
      const cfg = ctx.cfg ?? this.cfg;
      const account = resolveDingTalkAccount(cfg, accountId);
      const media = await loadEnterpriseMedia(cfg, mediaUrl, {
        mediaType: ctx.mediaType,
        filenameHint:
          typeof ctx.outboundMetadata?.mediaFileName === 'string' ? ctx.outboundMetadata.mediaFileName : undefined,
        maxBytes: account.mediaMaxBytes,
      });
      const caption = ctx.text.trim() || undefined;
      const messageId = await client.sendMedia(parsed.target, parsed.isGroup, media, caption);
      return { channel: 'dingtalk', chatId: ctx.to, messageId, success: true };
    },
  };

  streaming: ChannelStreamingAdapter = createDingTalkStreamingAdapter({
    getConfig: () => this.cfg,
    getClient: (accountId) => this.getClient(accountId),
  });

  directory: ChannelDirectoryAdapter = {
    resolveDisplayName: async ({ id }) => {
      const cleaned = id.replace(/^user:/, '').trim();
      return this.caches.getUserName(cleaned);
    },
  };

  status: ChannelStatusAdapter<ResolvedDingTalkAccount> = {
    buildAccountSnapshot: ({ account }) => {
      const rt = this.runtimes.get(account.accountId);
      return {
        channelId: 'dingtalk',
        accountId: account.accountId,
        enabled: account.enabled,
        configured: account.configured,
        running: Boolean(rt?.online),
        connected: Boolean(rt?.online),
        ...(rt?.lastError ? { lastError: rt.lastError } : {}),
        ...(rt?.connectionIssue ? { connectionIssue: rt.connectionIssue } : {}),
      };
    },
  };

  doctor: ChannelDoctorAdapter = {
    check: async ({ cfg }): Promise<ChannelDoctorCheckResult[]> => {
      const root = getDingTalkConfig(cfg);
      const ids = listDingTalkAccountIds(cfg);
      if (ids.length === 0) {
        if (root.enabled !== true) {
          return [
            {
              id: 'dingtalk.config',
              label: 'DingTalk configuration',
              status: 'skip',
              message: 'DingTalk is not configured.',
              hints: [],
            },
          ];
        }
        return [
          {
            id: 'dingtalk.accounts',
            label: 'DingTalk Accounts',
            status: 'warn',
            message: 'No DingTalk accounts configured.',
            hints: ['Configure channels.dingtalk.clientId and clientSecret or run QR setup.'],
          },
        ];
      }
      const results: ChannelDoctorCheckResult[] = [];
      for (const id of ids) {
        const account = resolveDingTalkAccount(cfg, id);
        if (!account.enabled) {
          results.push({
            id: `dingtalk.account.${id}.enabled`,
            label: `DingTalk (${id})`,
            status: 'skip',
            message: 'Account is disabled.',
            hints: [],
          });
          continue;
        }
        if (!account.configured || !account.clientId || !account.clientSecret) {
          results.push({
            id: `dingtalk.account.${id}.credentials`,
            label: `DingTalk (${id}) Credentials`,
            status: 'fail',
            message: `DingTalk account "${id}" is missing clientId or clientSecret.`,
            hints: ['Configure channels.dingtalk.clientId and clientSecret or run QR setup.'],
          });
          continue;
        }
        try {
          const client = this.getClient(id) ?? new DingTalkClient(account.clientId, account.clientSecret);
          await client.getAccessToken();
          results.push({
            id: `dingtalk.account.${id}.oauth`,
            label: `DingTalk (${id}) OAuth`,
            status: 'pass',
            message: `DingTalk account "${id}" OAuth token verified.`,
            hints: [],
          });
        } catch (err) {
          results.push({
            id: `dingtalk.account.${id}.oauth`,
            label: `DingTalk (${id}) OAuth`,
            status: 'fail',
            message: `DingTalk account "${id}" OAuth token check failed: ${err instanceof Error ? err.message : String(err)}`,
            hints: ['Verify Client ID and Client Secret in DingTalk Open Platform.'],
          });
        }
        if (account.streaming.enabled && !account.streaming.cardTemplateId) {
          results.push({
            id: `dingtalk.account.${id}.streaming`,
            label: `DingTalk (${id}) AI Card Streaming`,
            status: 'warn',
            message: `DingTalk account "${id}" has streaming enabled without cardTemplateId.`,
            hints: ['Set channels.dingtalk.streaming.cardTemplateId to enable AI Card streaming.'],
          });
        }
      }
      return results;
    },
  };
}

export const dingtalkPlugin = new DingTalkChannelPlugin();
