import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelConnectionIssue, ChannelConnectionProblem } from '@xopcai/xopc/channels/channel-domain.js';
import type { MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import type {
  ChannelCapabilities,
  ChannelDoctorAdapter,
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
import type {
  ChannelDirectoryAdapter,
  ChannelRuntimeActionAdapter,
} from '@xopcai/xopc/channels/plugins/types.adapters.js';
import { createStandardPairingAdapter } from '@xopcai/xopc/channels/pairing/pairing-store-adapter.js';
import { registerChannelExecApprovalHandler } from '@xopcai/xopc/channels/exec-approval-runtime.js';
import { loadEnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';
import { ChannelConnectionRejectedError, record, string } from '@xopcai/xopc/channels/enterprise/socket.js';

import { runDiscordGateway, snowflake } from './gateway.js';
import { DiscordConfigSchema } from './schema/config-schema.js';
import {
  DEFAULT_DISCORD_ACCOUNT_ID,
  discordTransportChanged,
  listDiscordAccountIds,
  resolveDiscordAccount,
  resolveDiscordPairingKey,
  resolveDiscordPairingPaths,
  setDiscordPairingConfig,
  type ResolvedDiscordAccount,
} from './state/accounts.js';
import { DiscordRuntimeCaches } from './state/caches.js';
import {
  DISCORD_SNOWFLAKE_RE,
  discordRestCall,
  sendDiscordMediaMessage,
  sendDiscordTextMessage,
  sendDiscordTyping,
  verifyDiscordBot,
  verifyDiscordSetup,
  type DiscordBotIdentity,
} from './transport/rest-client.js';
import { createDiscordInboundPipeline } from './inbound/pipeline.js';
import { createDiscordStreamingAdapter } from './streaming/streaming-adapter.js';
import { createDiscordExecApprovalHandler } from './approvals/exec-approvals.js';

interface AccountRuntime {
  accountId: string;
  controller: AbortController;
  task?: Promise<void>;
  online: boolean;
  connecting: boolean;
  connectionIssue?: ChannelConnectionIssue;
  identity?: DiscordBotIdentity;
  lastError?: string;
  botCheck?: Promise<DiscordBotIdentity>;
}

function buildDiscordSetupLink(locale: string | undefined, identity?: string) {
  const zh = locale?.toLowerCase().startsWith('zh') ?? false;
  const applicationId = identity?.split(':')[1];
  if (applicationId && snowflake.test(applicationId)) {
    const url = new URL('https://discord.com/oauth2/authorize');
    // View Channel, Send Messages, Attach Files, Read Message History, Add Reactions, Send Messages in Threads.
    const permissions = (1n << 10n) | (1n << 11n) | (1n << 15n) | (1n << 16n) | (1n << 6n) | (1n << 38n);
    url.search = new URLSearchParams({
      client_id: applicationId,
      scope: 'bot',
      permissions: String(permissions),
    }).toString();
    return {
      url: url.href,
      label: zh ? '邀请机器人加入服务器' : 'Invite bot to a server',
      message: zh
        ? 'Bot Token 已验证并保存。私聊机器人即可配对。'
        : 'Bot Token verified and saved. Send the bot a DM to pair.',
    };
  }
  return {
    url: 'https://discord.com/developers/applications',
    label: zh ? '打开 Discord 开发者后台' : 'Open Discord Developer Portal',
    message: zh ? '创建应用后，在 Bot 页面获取 Bot Token。' : 'Create an application and copy its token from the Bot page.',
  };
}

function stripSecrets(obj: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...obj };
  delete copy.botToken;
  delete copy.credentialIdentity;
  if (copy.accounts && typeof copy.accounts === 'object' && !Array.isArray(copy.accounts)) {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(copy.accounts as Record<string, unknown>)) {
      clean[k] = v && typeof v === 'object' && !Array.isArray(v) ? stripSecrets(v as Record<string, unknown>) : v;
    }
    copy.accounts = clean;
  }
  return copy;
}

export class DiscordChannelPlugin implements ChannelPlugin<ResolvedDiscordAccount> {
  readonly id = 'discord' as const;
  readonly reload: ChannelPluginReloadMeta = { configPrefixes: ['channels.discord'] };

  readonly meta = {
    id: 'discord',
    label: 'Discord',
    selectionLabel: 'Discord Bot',
    docsPath: '/channels/discord',
    blurb: 'Full-featured Discord Gateway, streaming, components, and server tools',
    order: 70,
    deferConnectUntilAfterListen: true,
  } as const;

  readonly capabilities: ChannelCapabilities = {
    chatTypes: ['direct', 'group', 'channel', 'thread'] as ChatType[],
    reactions: true,
    threads: true,
    media: true,
    polls: true,
    nativeCommands: true,
    blockStreaming: true,
    edit: true,
    reply: true,
  };

  readonly defaults: ChannelPluginDefaults = {
    queue: { debounceMs: 0 },
    outbound: { textChunkLimit: 1900 },
  };

  readonly configSchema = {
    schema: {},
    validate: (raw: unknown) => {
      const r = DiscordConfigSchema.safeParse(raw);
      return r.success ? { ok: true as const } : { ok: false as const, errors: [r.error.message] };
    },
  };

  readonly configSurface = {
    buildConfigSurface(cfg: Config) {
      const raw = cfg.channels?.discord;
      return raw && typeof raw === 'object' && !Array.isArray(raw)
        ? stripSecrets(raw as Record<string, unknown>)
        : {};
    },
  };

  readonly pairing = createStandardPairingAdapter('discord');
  readonly caches = new DiscordRuntimeCaches();

  private cfg: Config = {} as Config;
  private bus!: MessageBus;
  private host!: NonNullable<ChannelPluginInitOptions['host']>;
  private runtimes = new Map<string, AccountRuntime>();
  private inbound?: ReturnType<typeof createDiscordInboundPipeline>;
  private execApprovalUnregister?: () => void;

  config = {
    listAccountIds: (cfg: Config) => listDiscordAccountIds(cfg),
    resolveAccount: (cfg: Config, accountId?: string | null) => resolveDiscordAccount(cfg, accountId),
    isEnabled: (account: ResolvedDiscordAccount) => account.enabled,
    isConfigured: (account: ResolvedDiscordAccount) => account.configured,
    defaultAccountId: () => DEFAULT_DISCORD_ACCOUNT_ID,
    describeAccount: (account: ResolvedDiscordAccount) => {
      const rt = this.runtimes.get(account.accountId);
      return {
        accountId: account.accountId,
        channelId: 'discord',
        enabled: account.enabled,
        configured: account.configured,
        status: rt?.online ? 'connected' : rt?.connecting ? 'connecting' : 'disconnected',
        error: rt?.lastError,
      };
    },
  };

  runtimeActions: ChannelRuntimeActionAdapter = {
    async runAction({ actionId, cfg, input, locale, accountId }) {
      const zh = locale?.toLowerCase().startsWith('zh') ?? false;
      const targetId = accountId?.trim() || DEFAULT_DISCORD_ACCOUNT_ID;
      const raw = record(input);

      if (actionId !== 'setup.manual') {
        return { ok: false, message: 'Unsupported channel action.' };
      }

      const botToken = string(raw.botToken);
      if (!botToken) {
        const link = buildDiscordSetupLink(locale);
        return {
          ok: true,
          payload: {
            type: 'form',
            submitAction: 'setup.manual',
            setupLink: { url: link.url, label: link.label },
            message: link.message,
            schema: {
              type: 'object',
              required: ['botToken'],
              properties: {
                botToken: { type: 'string', title: 'Bot Token', format: 'password' },
              },
            },
          },
        };
      }

      let identityKey: string;
      try {
        const verified = await verifyDiscordSetup(botToken);
        identityKey = `${verified.botId}:${verified.applicationId}`;
      } catch {
        return {
          ok: false,
          message: zh
            ? '凭据校验失败，请确认机器人配置后重试。'
            : 'Credential validation failed. Check the bot settings and retry.',
        };
      }

      const current = record(cfg.channels?.discord);
      const connectedLink = buildDiscordSetupLink(locale, identityKey);
      let nextDiscord: Record<string, unknown>;
      if (targetId === DEFAULT_DISCORD_ACCOUNT_ID) {
        const sameBot = !current.botToken || current.botToken === botToken || current.credentialIdentity === identityKey;
        nextDiscord = {
          ...(sameBot ? current : {}),
          enabled: true,
          botToken,
          credentialIdentity: identityKey,
        };
      } else {
        const accts = record(current.accounts);
        const existing = record(accts[targetId]);
        const sameBot = !existing.botToken || existing.botToken === botToken || existing.credentialIdentity === identityKey;
        nextDiscord = {
          ...current,
          enabled: true,
          accounts: {
            ...accts,
            [targetId]: {
              ...(sameBot ? existing : {}),
              enabled: true,
              botToken,
              credentialIdentity: identityKey,
            },
          },
        };
      }

      return {
        ok: true,
        nextConfig: { ...cfg, channels: { ...cfg.channels, discord: nextDiscord } },
        payload: {
          type: 'ok',
          configChanged: true,
          setupLink: { url: connectedLink.url, label: connectedLink.label },
          message: connectedLink.message,
        },
      };
    },
  };

  streaming: ChannelStreamingAdapter = createDiscordStreamingAdapter(() => this.cfg);

  outbound: ChannelOutboundAdapter = {
    deliveryMode: 'direct',
    textChunkLimit: 1900,
    sendText: async (ctx) => {
      if (ctx.mediaUrl) throw new Error('Discord sendText does not accept mediaUrl; use sendMedia');
      const accountId = ctx.accountId?.trim() || DEFAULT_DISCORD_ACCOUNT_ID;
      const cfg = ctx.cfg ?? this.cfg;
      const account = resolveDiscordAccount(cfg, accountId);
      const rt = this.runtimes.get(accountId);
      if (!rt || !account.botToken) throw new Error('Discord is disconnected');

      const sep = ctx.to.indexOf(':');
      const kind = ctx.to.slice(0, sep);
      const target = ctx.to.slice(sep + 1);
      if (!target || (kind !== 'user' && kind !== 'group' && kind !== 'channel')) {
        throw new Error('Invalid Discord target');
      }
      const replyId =
        string(ctx.outboundMetadata?.channelReplyId) ||
        string(ctx.threadId) ||
        (typeof ctx.replyToId === 'string' ? ctx.replyToId : '') ||
        undefined;

      // Ensure bot verified (REST delivery stays available even during Gateway reconnect)
      await this.ensureBotVerified(rt, account);

      const messageId = await sendDiscordTextMessage({
        token: account.botToken,
        channelId: target,
        text: ctx.text,
        replyToId: replyId && DISCORD_SNOWFLAKE_RE.test(replyId) ? replyId : undefined,
        textChunkLimit: account.textChunkLimit,
      });
      this.caches.participatedChannels.set(`${accountId}:${target}`, Date.now());
      return { success: true, messageId, chatId: ctx.to };
    },
    sendMedia: async (ctx) => {
      const accountId = ctx.accountId?.trim() || DEFAULT_DISCORD_ACCOUNT_ID;
      const cfg = ctx.cfg ?? this.cfg;
      const account = resolveDiscordAccount(cfg, accountId);
      const rt = this.runtimes.get(accountId);
      if (!rt || !account.botToken) throw new Error('Discord is disconnected');
      const mediaUrl = ctx.mediaUrl?.trim();
      if (!mediaUrl) throw new Error('Discord sendMedia requires mediaUrl');

      const sep = ctx.to.indexOf(':');
      const target = sep >= 0 ? ctx.to.slice(sep + 1) : ctx.to;
      const replyId =
        string(ctx.outboundMetadata?.channelReplyId) ||
        (typeof ctx.replyToId === 'string' ? ctx.replyToId : '') ||
        undefined;

      await this.ensureBotVerified(rt, account);
      const media = await loadEnterpriseMedia(cfg, mediaUrl, {
        mediaType: ctx.mediaType,
        filenameHint: typeof ctx.outboundMetadata?.mediaFileName === 'string' ? ctx.outboundMetadata.mediaFileName : undefined,
        localRoots: ctx.mediaLocalRoots,
        maxBytes: account.mediaMaxBytes,
      });
      const messageId = await sendDiscordMediaMessage({
        token: account.botToken,
        channelId: target,
        media,
        caption: ctx.text?.trim() || undefined,
        replyToId: replyId && DISCORD_SNOWFLAKE_RE.test(replyId) ? replyId : undefined,
        textChunkLimit: account.textChunkLimit,
      });
      return { success: true, messageId, chatId: ctx.to };
    },
    sendPayload: async (ctx) => {
      const raw = (ctx.payload && typeof ctx.payload === 'object' ? ctx.payload : {}) as { type?: string };
      if (raw.type === 'typing_on') {
        const account = resolveDiscordAccount(ctx.cfg ?? this.cfg, ctx.accountId ?? DEFAULT_DISCORD_ACCOUNT_ID);
        const sep = ctx.to.indexOf(':');
        const target = sep >= 0 ? ctx.to.slice(sep + 1) : ctx.to;
        if (account.botToken && account.typingIndicator && DISCORD_SNOWFLAKE_RE.test(target)) {
          await sendDiscordTyping(account.botToken, target);
        }
        return { success: true, messageId: '', chatId: ctx.to };
      }
      if (raw.type === 'typing_off') {
        return { success: true, messageId: '', chatId: ctx.to };
      }
      if (ctx.mediaUrl?.trim()) {
        return this.outbound.sendMedia!(ctx);
      }
      return this.outbound.sendText!(ctx);
    },
  };

  status: ChannelStatusAdapter<ResolvedDiscordAccount> = {
    async probeAccount({ account, timeoutMs }) {
      if (!account.botToken) return { ok: false, error: 'Missing Discord botToken' };
      try {
        const identity = await verifyDiscordSetup(account.botToken, AbortSignal.timeout(timeoutMs));
        return { ok: true, ...identity };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    buildChannelSummary: ({ account }) => {
      const rt = this.runtimes.get(account.accountId);
      return {
        channel: 'discord',
        accountId: account.accountId,
        enabled: account.enabled,
        configured: account.configured,
        status: rt?.online ? 'connected' : rt?.connecting ? 'connecting' : 'disconnected',
        botId: rt?.identity?.botId,
        username: rt?.identity?.username,
        tokenSource: account.tokenSource,
      };
    },
  };

  doctor: ChannelDoctorAdapter = {
    async check({ cfg }) {
      const ids = listDiscordAccountIds(cfg);
      if (ids.length === 0) {
        return [{ id: 'discord.config', label: 'Discord configuration', status: 'skip', message: 'Discord is not configured.', hints: [] }];
      }
      const results = [];
      for (const accountId of ids) {
        const account = resolveDiscordAccount(cfg, accountId);
        if (!account.enabled) {
          results.push({ id: `discord.${accountId}.enabled`, label: `Discord (${accountId})`, status: 'skip' as const, message: 'Account disabled.', hints: [] });
          continue;
        }
        if (!account.botToken) {
          results.push({ id: `discord.${accountId}.token`, label: `Discord (${accountId}) token`, status: 'fail' as const, message: 'Missing botToken.', hints: ['Set channels.discord.botToken or DISCORD_BOT_TOKEN.'] });
          continue;
        }
        try {
          const id = await verifyDiscordSetup(account.botToken, AbortSignal.timeout(10_000));
          results.push({
            id: `discord.${accountId}.probe`,
            label: `Discord (${accountId}) connectivity`,
            status: 'pass' as const,
            message: `Authenticated as Discord bot ${id.username ?? id.botId} (app ${id.applicationId}).`,
            hints: [],
          });
        } catch (err) {
          results.push({
            id: `discord.${accountId}.probe`,
            label: `Discord (${accountId}) connectivity`,
            status: 'fail' as const,
            message: err instanceof Error ? err.message : String(err),
            hints: ['Verify the Bot Token in Discord Developer Portal and ensure Message Content Intent is enabled when reading unmentioned channel messages.'],
          });
        }
      }
      return results;
    },
  };

  directory: ChannelDirectoryAdapter = {
    resolveDisplayName: async ({ cfg, id }) => {
      const clean = id.replace(/^(?:user|group|channel):/, '');
      const cached = this.caches.userDisplayNames.get(clean) ?? this.caches.channelNames.get(clean);
      if (cached) return cached;
      const account = resolveDiscordAccount(cfg, DEFAULT_DISCORD_ACCOUNT_ID);
      if (!account.botToken || !DISCORD_SNOWFLAKE_RE.test(clean)) return undefined;
      try {
        if (id.startsWith('user:')) {
          const u = await discordRestCall<Record<string, unknown>>({ token: account.botToken, method: 'GET', path: `/users/${clean}` });
          return string(u.global_name) || string(u.username) || undefined;
        }
        const ch = await discordRestCall<Record<string, unknown>>({ token: account.botToken, method: 'GET', path: `/channels/${clean}` });
        return string(ch.name) ? `#${string(ch.name)}` : undefined;
      } catch {
        return undefined;
      }
    },
  };

  getCurrentConfig(): Config {
    return this.cfg;
  }

  private ensureBotVerified(rt: AccountRuntime, account: ResolvedDiscordAccount): Promise<DiscordBotIdentity> {
    if (rt.identity) return Promise.resolve(rt.identity);
    rt.botCheck ??= verifyDiscordBot(account.botToken!, account.credentialIdentity, rt.controller.signal)
      .then((id) => {
        rt.identity = id;
        return id;
      })
      .catch((err) => {
        rt.botCheck = undefined;
        throw err;
      });
    return rt.botCheck;
  }

  async init(options: ChannelPluginInitOptions): Promise<void> {
    if (!options.host) throw new Error('Channel host services are unavailable');
    this.host = options.host;
    this.cfg = options.config;
    this.bus = options.bus;
    setDiscordPairingConfig(this.cfg);
    this.host.registerPairingChannelResolver('discord', {
      resolvePaths: (accountId) => {
        const res = resolveDiscordPairingPaths(this.cfg, accountId || DEFAULT_DISCORD_ACCOUNT_ID);
        return { pairingPath: res.pairingPath, allowPath: res.allowPath };
      },
      resolveAccountIds: (config) => listDiscordAccountIds(config),
    });

    this.inbound = createDiscordInboundPipeline({
      getConfig: () => this.cfg,
      bus: this.bus,
      host: this.host,
      caches: this.caches,
    });
    this.execApprovalUnregister?.();
    this.execApprovalUnregister = registerChannelExecApprovalHandler('discord', createDiscordExecApprovalHandler());
  }

  async start(options?: ChannelPluginStartOptions): Promise<void> {
    const requested = options?.accountId?.trim();
    const ids = requested ? [requested] : listDiscordAccountIds(this.cfg);
    for (const id of ids) {
      await this.startAccount(id);
    }
  }

  private async startAccount(accountId: string): Promise<void> {
    if (this.runtimes.has(accountId)) return;
    const account = resolveDiscordAccount(this.cfg, accountId);
    if (!account.enabled || !account.configured || !account.botToken) return;

    const controller = new AbortController();
    const rt: AccountRuntime = { accountId, controller, online: false, connecting: true };
    this.runtimes.set(accountId, rt);
    this.host?.notifyStatusChanged?.();

    const task = runDiscordGateway({
      token: account.botToken,
      intents: account.intents,
      signal: controller.signal,
      authenticate: async (sig) => {
        const [identity, gw] = await Promise.all([
          this.ensureBotVerified(rt, account),
          discordRestCall<Record<string, unknown>>({
            token: account.botToken!,
            method: 'GET',
            path: '/gateway/bot',
            signal: sig,
          }),
        ]);
        return { botId: identity.botId, gateway: record(gw).url };
      },
      online: (socket) => {
        if (this.runtimes.get(accountId) !== rt) return;
        const nextOnline = Boolean(socket);
        if (nextOnline) {
          const current = resolveDiscordAccount(this.cfg, accountId);
          this.inbound?.ensureDurableRestored(JSON.stringify([accountId, resolveDiscordPairingKey(current)]));
          rt.connecting = false;
          rt.connectionIssue = undefined;
          rt.lastError = undefined;
        }
        const changed = rt.online !== nextOnline || (nextOnline && rt.connecting);
        rt.online = nextOnline;
        if (changed) this.host?.notifyStatusChanged?.();
      },
      onFailure: (message, issue) => {
        if (this.runtimes.get(accountId) !== rt) return;
        rt.connecting = false;
        rt.lastError = message;
        rt.connectionIssue = issue ?? 'retrying';
        this.host?.notifyStatusChanged?.();
        this.host?.warn(message ?? 'Discord connection failed; retrying');
      },
      receive: async (raw, botId) => {
        await this.inbound?.processMessageCreate(accountId, raw, botId);
      },
      onDispatchEvent: async (eventType, data, botId) => {
        await this.inbound?.processGatewayEvent(accountId, eventType, data, botId);
      },
    })
      .then(() => {
        if (this.runtimes.get(accountId) !== rt) return;
        rt.online = false;
        rt.connecting = false;
        if (rt.connectionIssue === 'retrying') rt.connectionIssue = undefined;
        this.host?.notifyStatusChanged?.();
      })
      .catch((err) => {
        if (this.runtimes.get(accountId) !== rt) return;
        rt.online = false;
        rt.connecting = false;
        if (err instanceof ChannelConnectionRejectedError) {
          rt.connectionIssue = err.issue;
        }
        rt.lastError = err instanceof Error ? err.message : String(err);
        this.host?.notifyStatusChanged?.();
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
    await rt.task?.catch(() => undefined);
    this.host?.notifyStatusChanged?.();
  }

  async stop(accountId?: string): Promise<void> {
    if (accountId?.trim()) {
      await this.stopAccount(accountId.trim());
      return;
    }
    await Promise.all([...this.runtimes.keys()].map((id) => this.stopAccount(id)));
    this.caches.clear();
  }

  channelIsRunning(): boolean {
    for (const rt of this.runtimes.values()) if (rt.online) return true;
    return false;
  }

  channelIsConnecting(): boolean {
    for (const rt of this.runtimes.values()) if (rt.connecting && !rt.online) return true;
    return false;
  }

  channelConnectionProblem(): ChannelConnectionProblem | undefined {
    for (const rt of this.runtimes.values()) {
      if (rt.connectionIssue) {
        return {
          issue: rt.connectionIssue,
          ...(rt.accountId !== DEFAULT_DISCORD_ACCOUNT_ID ? { accountId: rt.accountId } : {}),
        };
      }
    }
    return undefined;
  }

  async onConfigUpdated(nextCfg: Config): Promise<void> {
    const prevCfg = this.cfg;
    const prevIds = new Set(listDiscordAccountIds(prevCfg));
    const nextIds = new Set(listDiscordAccountIds(nextCfg));
    this.cfg = nextCfg;
    setDiscordPairingConfig(nextCfg);

    for (const id of prevIds) {
      if (!nextIds.has(id)) await this.stopAccount(id);
    }
    for (const id of nextIds) {
      const prevAccount = resolveDiscordAccount(prevCfg, id);
      const nextAccount = resolveDiscordAccount(nextCfg, id);
      if (!prevIds.has(id) || discordTransportChanged(prevAccount, nextAccount)) {
        await this.stopAccount(id);
        await this.startAccount(id);
      } else if (nextAccount.enabled && nextAccount.configured && !this.runtimes.has(id)) {
        await this.startAccount(id);
      }
    }
  }
}

export const discordPlugin = new DiscordChannelPlugin();
