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
import { createStandardPairingAdapter } from '@xopcai/xopc/channels/pairing/pairing-store-adapter.js';
import { createEnterpriseSetup } from '@xopcai/xopc/channels/enterprise/setup.js';
import { loadEnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';

import { WeComConfigSchema } from './schema/config-schema.js';
import {
  DEFAULT_WECOM_ACCOUNT_ID,
  getWeComConfig,
  listWeComAccountIds,
  resolveWeComAccount,
  resolveWeComPairingPaths,
  setWeComPairingConfig,
  wecomTransportChanged,
  type ResolvedWeComAccount,
} from './state/accounts.js';
import { WeComRuntimeCaches } from './state/caches.js';
import {
  beginWeComRegistration,
  verifyWeComCredentials,
  WeComWsClient,
} from './transport/ws-client.js';
import { createWeComInboundPipeline } from './inbound/pipeline.js';
import { createWeComStreamingAdapter } from './streaming/streaming-adapter.js';

interface AccountRuntime {
  accountId: string;
  controller: AbortController;
  client: WeComWsClient;
  task?: Promise<void>;
  online: boolean;
  connecting: boolean;
  connectionIssue?: ChannelConnectionIssue;
  lastError?: string;
}

function stripSecrets(obj: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...obj };
  delete copy.secret;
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

export class WeComChannelPlugin implements ChannelPlugin<ResolvedWeComAccount> {
  readonly id = 'wecom' as const;
  readonly reload: ChannelPluginReloadMeta = { configPrefixes: ['channels.wecom'] };

  readonly meta = {
    id: 'wecom',
    label: 'WeCom',
    selectionLabel: 'WeCom',
    docsPath: '/channels/wecom',
    blurb: 'Full-featured WeCom AI Bot over WebSocket with native streaming, rich media, and agent tools',
    order: 50,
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
    outbound: { textChunkLimit: 2000 },
  };

  readonly configSchema = {
    schema: {},
    validate: (raw: unknown) => {
      const r = WeComConfigSchema.safeParse(raw);
      return r.success ? { ok: true as const } : { ok: false as const, errors: [r.error.message] };
    },
  };

  readonly configSurface = {
    buildConfigSurface(cfg: Config) {
      const raw = cfg.channels?.wecom;
      return raw && typeof raw === 'object' && !Array.isArray(raw)
        ? stripSecrets(raw as Record<string, unknown>)
        : {};
    },
  };

  readonly pairing = createStandardPairingAdapter('wecom');
  readonly caches = new WeComRuntimeCaches();

  readonly runtimeActions = createEnterpriseSetup({
    channel: 'wecom',
    credentialFields: ['botId', 'secret'],
    credentialLabels: ['Bot ID', 'Secret'],
    begin: beginWeComRegistration,
    verify: verifyWeComCredentials,
  });

  private cfg: Config = {} as Config;
  private bus!: MessageBus;
  private host!: NonNullable<ChannelPluginInitOptions['host']>;
  private runtimes = new Map<string, AccountRuntime>();
  private inbound?: ReturnType<typeof createWeComInboundPipeline>;

  config = {
    listAccountIds: (cfg: Config) => listWeComAccountIds(cfg),
    resolveAccount: (cfg: Config, accountId?: string | null) => resolveWeComAccount(cfg, accountId),
    isEnabled: (account: ResolvedWeComAccount) => account.enabled,
    isConfigured: (account: ResolvedWeComAccount) => account.configured,
    defaultAccountId: () => DEFAULT_WECOM_ACCOUNT_ID,
    describeAccount: (account: ResolvedWeComAccount) => {
      const rt = this.runtimes.get(account.accountId);
      return {
        accountId: account.accountId,
        channelId: 'wecom',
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

  getClient(accountId = DEFAULT_WECOM_ACCOUNT_ID): WeComWsClient | undefined {
    return this.runtimes.get(accountId)?.client;
  }

  async init(options: ChannelPluginInitOptions): Promise<void> {
    if (!options.host) throw new Error('Channel host services are unavailable');
    this.host = options.host;
    this.cfg = options.config;
    this.bus = options.bus;
    setWeComPairingConfig(options.config);

    options.host.registerPairingChannelResolver('wecom', {
      resolvePaths: (accountId) => {
        const res = resolveWeComPairingPaths(this.cfg, accountId || DEFAULT_WECOM_ACCOUNT_ID);
        return { pairingPath: res.pairingPath, allowPath: res.allowPath };
      },
      resolveAccountIds: (config) => listWeComAccountIds(config),
    });

    this.inbound = createWeComInboundPipeline({
      getConfig: () => this.cfg,
      bus: this.bus,
      host: this.host,
      caches: this.caches,
      getClient: (accountId) => this.getClient(accountId),
    });
  }

  async start(options?: ChannelPluginStartOptions): Promise<void> {
    const ids = options?.accountId ? [options.accountId] : listWeComAccountIds(this.cfg);
    for (const accountId of ids) {
      await this.startAccount(accountId);
    }
  }

  private async startAccount(accountId: string): Promise<void> {
    if (this.runtimes.has(accountId)) return;
    const account = resolveWeComAccount(this.cfg, accountId);
    if (!account.enabled || !account.configured || !account.botId || !account.secret) return;

    const client = new WeComWsClient(account.botId, account.secret);
    const scope = JSON.stringify([accountId, account.botId]);
    const controller = new AbortController();
    let restored = false;
    const restoreInbox = () => {
      if (restored) return;
      this.bus.restoreDurableInbound('wecom', scope);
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

    const task = client
      .run(
        controller.signal,
        async (cb) => {
          if (!controller.signal.aborted && this.inbound) {
            await this.inbound.handleCallback(accountId, scope, cb, restoreInbox);
          }
        },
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
          this.host.warn(message ?? 'WeCom connection failed; retrying');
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
        this.host.warn('WeCom transport stopped unexpectedly');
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
  }

  async onConfigUpdated(newConfig: Config): Promise<void> {
    const prevCfg = this.cfg;
    this.cfg = newConfig;
    setWeComPairingConfig(newConfig);

    const prevIds = new Set(listWeComAccountIds(prevCfg));
    const nextIds = new Set(listWeComAccountIds(newConfig));

    for (const id of prevIds) {
      if (!nextIds.has(id)) {
        await this.stopAccount(id);
      }
    }

    for (const id of nextIds) {
      const prev = resolveWeComAccount(prevCfg, id);
      const next = resolveWeComAccount(newConfig, id);
      if (wecomTransportChanged(prev, next)) {
        await this.stopAccount(id);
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
        return rt.accountId === DEFAULT_WECOM_ACCOUNT_ID
          ? { issue: rt.connectionIssue }
          : { issue: rt.connectionIssue, accountId: rt.accountId };
      }
    }
    return undefined;
  }

  outbound: ChannelOutboundAdapter = {
    deliveryMode: 'direct',
    textChunkLimit: 2000,
    sendText: async (ctx) => {
      const accountId = ctx.accountId?.trim() || DEFAULT_WECOM_ACCOUNT_ID;
      const account = resolveWeComAccount(ctx.cfg ?? this.cfg, accountId);
      const client = this.getClient(accountId);
      if (!client) throw new Error('WeCom is disconnected');
      const parsed = parseTarget(ctx.to);
      if (!parsed) throw new Error(`Invalid WeCom recipient: ${ctx.to}`);
      const replyId =
        typeof ctx.outboundMetadata?.channelReplyId === 'string'
          ? ctx.outboundMetadata.channelReplyId
          : undefined;
      const messageId = await client.sendMarkdown(
        parsed.target,
        parsed.isGroup,
        ctx.text,
        replyId,
        account.textChunkLimit,
      );
      return { channel: 'wecom', chatId: ctx.to, messageId, success: true };
    },
    sendMedia: async (ctx) => {
      const accountId = ctx.accountId?.trim() || DEFAULT_WECOM_ACCOUNT_ID;
      const cfg = ctx.cfg ?? this.cfg;
      const account = resolveWeComAccount(cfg, accountId);
      const client = this.getClient(accountId);
      if (!client) throw new Error('WeCom is disconnected');
      const parsed = parseTarget(ctx.to);
      if (!parsed) throw new Error(`Invalid WeCom recipient: ${ctx.to}`);
      const mediaUrl = ctx.mediaUrl?.trim();
      if (!mediaUrl) throw new Error('WeCom mediaUrl is required');
      const media = await loadEnterpriseMedia(cfg, mediaUrl, {
        mediaType: ctx.mediaType,
        filenameHint:
          typeof ctx.outboundMetadata?.mediaFileName === 'string' ? ctx.outboundMetadata.mediaFileName : undefined,
        maxBytes: account.mediaMaxBytes,
      });
      const caption = ctx.text.trim() || undefined;
      const replyId =
        typeof ctx.outboundMetadata?.channelReplyId === 'string'
          ? ctx.outboundMetadata.channelReplyId
          : undefined;
      const messageId = await client.sendMedia(
        parsed.target,
        parsed.isGroup,
        media,
        caption,
        replyId,
        account.textChunkLimit,
      );
      return { channel: 'wecom', chatId: ctx.to, messageId, success: true };
    },
  };

  streaming: ChannelStreamingAdapter = createWeComStreamingAdapter({
    getConfig: () => this.cfg,
    getClient: (accountId) => this.getClient(accountId),
    caches: this.caches,
  });

  status: ChannelStatusAdapter<ResolvedWeComAccount> = {
    buildAccountSnapshot: ({ account }) => {
      const rt = this.runtimes.get(account.accountId);
      return {
        channelId: 'wecom',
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
      const root = getWeComConfig(cfg);
      const ids = listWeComAccountIds(cfg);
      if (ids.length === 0) {
        if (root.enabled !== true) {
          return [
            {
              id: 'wecom.config',
              label: 'WeCom configuration',
              status: 'skip',
              message: 'WeCom is not configured.',
              hints: [],
            },
          ];
        }
        return [
          {
            id: 'wecom.accounts',
            label: 'WeCom Accounts',
            status: 'warn',
            message: 'No WeCom accounts configured.',
            hints: ['Configure channels.wecom.botId and secret or run QR setup.'],
          },
        ];
      }
      const results: ChannelDoctorCheckResult[] = [];
      for (const id of ids) {
        const account = resolveWeComAccount(cfg, id);
        if (!account.enabled) {
          results.push({
            id: `wecom.account.${id}.enabled`,
            label: `WeCom (${id})`,
            status: 'skip',
            message: 'Account is disabled.',
            hints: [],
          });
          continue;
        }
        if (!account.configured || !account.botId || !account.secret) {
          results.push({
            id: `wecom.account.${id}.credentials`,
            label: `WeCom (${id}) Credentials`,
            status: 'fail',
            message: `WeCom account "${id}" is missing botId or secret.`,
            hints: ['Configure channels.wecom.botId and secret or run QR setup.'],
          });
          continue;
        }
        const rt = this.runtimes.get(id);
        if (rt && !rt.online && rt.connectionIssue) {
          results.push({
            id: `wecom.account.${id}.connection`,
            label: `WeCom (${id}) Connection`,
            status: 'fail',
            message: `WeCom account "${id}" connection issue: ${rt.connectionIssue}`,
            hints: ['Verify Bot ID and Secret in WeCom AI Bot settings.'],
          });
        } else {
          results.push({
            id: `wecom.account.${id}.status`,
            label: `WeCom (${id}) Configuration`,
            status: 'pass',
            message: `WeCom account "${id}" is configured.`,
            hints: [],
          });
        }
      }
      return results;
    },
  };
}

export const wecomPlugin = new WeComChannelPlugin();
