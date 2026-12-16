/**
 * Slack Channel Plugin — First-class modular ChannelPlugin (Socket Mode + HTTP Request URLs).
 */

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelConnectionIssue, ChannelConnectionProblem } from '@xopcai/xopc/channels/channel-domain.js';
import type { MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import type {
  ChannelCapabilities,
  ChannelCommandAdapter,
  ChannelDoctorAdapter,
  ChannelOutboundAdapter,
  ChannelPlugin,
  ChannelPluginDefaults,
  ChannelPluginInitOptions,
  ChannelPluginReloadMeta,
  ChannelPluginStartOptions,
  ChannelSecurityAdapter,
  ChannelStatusAdapter,
  ChannelStreamingAdapter,
  ChatType,
} from '@xopcai/xopc/channels/plugin-types.js';
import type {
  ChannelDirectoryAdapter,
  ChannelResolverAdapter,
  ChannelRuntimeActionAdapter,
} from '@xopcai/xopc/channels/plugins/types.adapters.js';
import { createStandardPairingAdapter } from '@xopcai/xopc/channels/pairing/pairing-store-adapter.js';
import { registerChannelExecApprovalHandler } from '@xopcai/xopc/channels/exec-approval-runtime.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import './state/pairing-config-resolver.js';

import { SLACK_NATIVE_SLASH_COMMANDS } from './manifest.js';
import { SlackConfigSchema } from './schema/config-schema.js';
import {
  DEFAULT_SLACK_ACCOUNT_ID,
  listSlackAccountIds,
  resolveSlackAccount,
  resolveSlackPairingKey,
  resolveSlackWriteToken,
  slackTransportChanged,
  type ResolvedSlackAccount,
} from './state/accounts.js';
import { SlackRuntimeCaches } from './state/caches.js';
import { resolveSlackPairingPaths, setSlackPairingConfig } from './state/pairing-config-resolver.js';
import {
  authenticateSlackToken,
  formatSlackIdentityKey,
  SlackConnectionRejectedError,
  type SlackAuthIdentity,
} from './transport/client.js';
import { runSlackSocketMonitor } from './transport/socket-monitor.js';
import {
  parseSlackWebhookPayload,
  registerSlackWebhookHandler,
  verifySlackRequestSignature,
} from './transport/http-webhook.js';
import { createSlackEventDispatcher } from './transport/event-dispatcher.js';
import { SlackPresenceMonitor } from './transport/presence-monitor.js';
import { createSlackInboundPipeline } from './inbound/message-pipeline.js';
import { createSlackOutboundAdapter, sendSlackRichMessage } from './outbound/outbound-adapter.js';
import { createSlackStreamingAdapter } from './streaming/streaming-adapter.js';
import {
  markSlackNativeStreamsStopped,
  stopAllSlackNativeStreamsForThread,
} from './streaming/native-stream.js';
import { createSlackExecApprovalHandler } from './approvals/exec-approvals.js';
import { createSlackDirectoryAdapter, createSlackResolverAdapter } from './directory/directory-adapter.js';
import { createSlackStatusAdapter, type SlackAccountRuntimeInfo } from './status/status-adapter.js';
import { createSlackDoctorAdapter } from './status/doctor.js';
import { slackConfigSurface } from './adapters/config-surface.js';
import { slackGatewaySetupActions } from './adapters/gateway-setup.js';
import { evaluateSlackInboundAccess } from './inbound/access-control.js';

const log = createLogger('SlackPlugin');

interface AccountRuntime {
  accountId: string;
  controller: AbortController;
  task?: Promise<void>;
  unregisterWebhook?: () => void;
  presence?: SlackPresenceMonitor;
  online: boolean;
  connecting: boolean;
  connectionIssue?: ChannelConnectionIssue;
  identity?: SlackAuthIdentity;
  appId?: string;
  lastError?: string;
}

export class SlackChannelPlugin implements ChannelPlugin<ResolvedSlackAccount> {
  readonly id = 'slack' as const;

  readonly reload: ChannelPluginReloadMeta = {
    configPrefixes: ['channels.slack'],
  };

  readonly meta = {
    id: 'slack',
    label: 'Slack',
    selectionLabel: 'Slack (Socket Mode / HTTP)',
    docsPath: '/channels/slack',
    blurb: 'Full-featured Slack workspace bot, streaming, search, and collaboration channel',
    order: 60,
    deferConnectUntilAfterListen: true,
  } as const;

  readonly capabilities: ChannelCapabilities = {
    chatTypes: ['direct', 'group', 'channel', 'thread'] as ChatType[],
    reactions: true,
    threads: true,
    media: true,
    polls: false,
    nativeCommands: true,
    blockStreaming: true,
    edit: true,
    reply: true,
  };

  readonly defaults: ChannelPluginDefaults = {
    queue: { debounceMs: 0 },
    outbound: { textChunkLimit: 4000 },
  };

  readonly configSchema = {
    schema: {},
    validate: (raw: unknown) => {
      const r = SlackConfigSchema.safeParse(raw);
      return r.success ? { ok: true as const } : { ok: false as const, errors: [r.error.message] };
    },
  };

  readonly configSurface = slackConfigSurface;
  readonly pairing = createStandardPairingAdapter('slack');
  readonly runtimeActions: ChannelRuntimeActionAdapter = slackGatewaySetupActions;
  readonly doctor: ChannelDoctorAdapter = createSlackDoctorAdapter();

  readonly caches = new SlackRuntimeCaches();

  private cfg: Config = {} as Config;
  private bus!: MessageBus;
  private host!: NonNullable<ChannelPluginInitOptions['host']>;
  private runtimes = new Map<string, AccountRuntime>();
  private execApprovalUnregister?: () => void;
  private inboundPipeline?: ReturnType<typeof createSlackInboundPipeline>;
  private dispatcher?: ReturnType<typeof createSlackEventDispatcher>;

  config = {
    listAccountIds: (cfg: Config) => listSlackAccountIds(cfg),
    resolveAccount: (cfg: Config, accountId?: string | null) => resolveSlackAccount(cfg, accountId),
    isEnabled: (account: ResolvedSlackAccount) => account.enabled,
    isConfigured: (account: ResolvedSlackAccount) => account.configured,
    defaultAccountId: () => DEFAULT_SLACK_ACCOUNT_ID,
    describeAccount: (account: ResolvedSlackAccount) => {
      const rt = this.runtimes.get(account.accountId);
      return {
        accountId: account.accountId,
        channelId: 'slack',
        enabled: account.enabled,
        configured: account.configured,
        status: rt?.online ? 'connected' : rt?.connecting ? 'connecting' : 'disconnected',
        error: rt?.lastError,
      };
    },
  };

  security: ChannelSecurityAdapter<ResolvedSlackAccount> = {
    resolveDmPolicy: ({ account }) => account.dmPolicy,
    resolveGroupPolicy: ({ account }) => account.groupPolicy,
    resolveAllowFrom: ({ account }) => account.allowFrom,
    checkAccess: (ctx, account, cfg) => {
      const res = evaluateSlackInboundAccess({
        cfg,
        account,
        channelId: ctx.chatId.replace(/^(?:user|group|channel):/, ''),
        channelType: ctx.isGroup ? 'channel' : 'im',
        senderId: ctx.senderId,
        senderName: ctx.senderName,
        isBotSender: false,
        threadTs: ctx.threadId,
        caches: this.caches,
      });
      return { allowed: res.allowed, reason: res.reason };
    },
  };

  outbound: ChannelOutboundAdapter = createSlackOutboundAdapter({
    getConfig: () => this.cfg,
    isAccountRunning: (accountId) => this.runtimes.get(accountId)?.online === true,
    getIdentity: (accountId) => this.runtimes.get(accountId)?.identity,
    caches: this.caches,
  });

  streaming: ChannelStreamingAdapter = createSlackStreamingAdapter({
    getConfig: () => this.cfg,
    getIdentity: (accountId) => this.runtimes.get(accountId)?.identity,
    caches: this.caches,
  });

  status: ChannelStatusAdapter<ResolvedSlackAccount> = createSlackStatusAdapter(
    (accountId): SlackAccountRuntimeInfo | undefined => {
      const rt = this.runtimes.get(accountId);
      if (!rt) return undefined;
      return {
        online: rt.online,
        connecting: rt.connecting,
        identity: rt.identity,
        lastError: rt.lastError,
      };
    },
  );

  directory: ChannelDirectoryAdapter = createSlackDirectoryAdapter({
    getIdentity: (accountId) => this.runtimes.get(accountId)?.identity,
    caches: this.caches,
  });

  resolver: ChannelResolverAdapter = createSlackResolverAdapter({
    caches: this.caches,
  });

  commands: ChannelCommandAdapter = {
    listCommands: () =>
      SLACK_NATIVE_SLASH_COMMANDS.map((cmd) => ({
        name: cmd.command.replace(/^\/+/, ''),
        description: cmd.description,
        acceptsArgs: 'usage_hint' in cmd,
      })),
  };

  getCurrentConfig(): Config {
    return this.cfg;
  }

  getAccountIdentity(accountId = DEFAULT_SLACK_ACCOUNT_ID): SlackAuthIdentity | undefined {
    return this.runtimes.get(accountId)?.identity;
  }

  async init(options: ChannelPluginInitOptions): Promise<void> {
    if (!options.host) throw new Error('Channel host services are unavailable');
    this.host = options.host;
    this.cfg = options.config;
    this.bus = options.bus;
    setSlackPairingConfig(this.cfg);
    this.host.registerPairingChannelResolver('slack', {
      resolvePaths: (accountId) => {
        const resolved = resolveSlackPairingPaths(this.cfg, accountId || DEFAULT_SLACK_ACCOUNT_ID);
        return { pairingPath: resolved.pairingPath, allowPath: resolved.allowPath };
      },
      resolveAccountIds: (config) => listSlackAccountIds(config),
    });
    this.caches.loadAgentViewMarkers(process.env.XOPC_STATE_DIR);

    this.inboundPipeline = createSlackInboundPipeline({
      getConfig: () => this.cfg,
      bus: this.bus,
      host: this.host,
      caches: this.caches,
      sendDirectText: async ({ accountId, channelId, text, threadTs }) => {
        const account = resolveSlackAccount(this.cfg, accountId);
        const token = resolveSlackWriteToken(account);
        if (!token) throw new Error('Slack write token unavailable');
        await sendSlackRichMessage({
          account,
          token,
          target: `channel:${channelId}`,
          text,
          threadTs,
          teamId: this.runtimes.get(accountId)?.identity?.teamId,
          caches: this.caches,
        });
      },
      onFailure: (msg) => this.host.warn(msg),
    });

    this.dispatcher = createSlackEventDispatcher({
      getConfig: () => this.cfg,
      bus: this.bus,
      host: this.host,
      caches: this.caches,
      processMessageEvent: (input) => this.inboundPipeline!.processMessageEvent(input),
      assistantCallbacks: {
        onStopSession: ({ channelId, threadTs, streamingMessageTs }) => {
          if (streamingMessageTs.length > 0) {
            markSlackNativeStreamsStopped(channelId, streamingMessageTs);
          } else {
            stopAllSlackNativeStreamsForThread(channelId, threadTs);
          }
        },
      },
      onStopChannelThread: (channelId, threadTs) => {
        stopAllSlackNativeStreamsForThread(channelId, threadTs);
      },
      onObserveHumanParticipant: ({ accountId, userId, teamId, channelId, threadTs }) => {
        this.runtimes.get(accountId)?.presence?.observeParticipant({
          userId,
          teamId,
          channelId,
          threadTs,
        });
      },
    });

    this.execApprovalUnregister?.();
    this.execApprovalUnregister = registerChannelExecApprovalHandler('slack', createSlackExecApprovalHandler());
  }

  async start(options?: ChannelPluginStartOptions): Promise<void> {
    const requested = options?.accountId?.trim();
    const accountIds = requested ? [requested] : listSlackAccountIds(this.cfg);

    for (const accountId of accountIds) {
      await this.startAccount(accountId);
    }
  }

  private async startAccount(accountId: string): Promise<void> {
    if (this.runtimes.has(accountId)) return;
    const account = resolveSlackAccount(this.cfg, accountId);
    if (!account.enabled || !account.configured) return;

    const controller = new AbortController();
    const rt: AccountRuntime = {
      accountId,
      controller,
      online: false,
      connecting: true,
    };
    this.runtimes.set(accountId, rt);
    this.host?.notifyStatusChanged?.();

    const startPresence = () => {
      rt.presence?.stop();
      rt.presence = new SlackPresenceMonitor(
        () => resolveSlackAccount(this.cfg, accountId),
        () => {
          const a = resolveSlackAccount(this.cfg, accountId);
          return a.botToken ?? a.userToken;
        },
        this.caches,
      );
      rt.presence.start();
    };

    if (account.mode === 'http') {
      const authToken = account.postAs === 'user' ? account.userToken : account.botToken;
      const signingSecret = account.signingSecret;
      if (!authToken || !signingSecret) {
        rt.connecting = false;
        rt.connectionIssue = 'credentials_rejected';
        rt.lastError = 'Missing Slack token or signingSecret for HTTP mode';
        this.host?.notifyStatusChanged?.();
        return;
      }

      try {
        const identity = await authenticateSlackToken(authToken, {
          postAs: account.postAs,
          signal: controller.signal,
          proxyUrl: account.proxy,
        });
        if (account.credentialIdentity && account.credentialIdentity !== formatSlackIdentityKey(identity)) {
          throw new SlackConnectionRejectedError(
            'connection_rejected',
            'Slack workspace or bot identity changed; reconfigure the channel',
          );
        }
        rt.identity = identity;
        rt.unregisterWebhook = registerSlackWebhookHandler({
          path: account.webhookPath,
          accountId,
          handler: async (req) => {
            const current = resolveSlackAccount(this.cfg, accountId);
            const secret = current.signingSecret ?? '';
            if (
              !verifySlackRequestSignature({
                signingSecret: secret,
                rawBody: req.rawBody,
                timestamp: req.timestamp,
                signature: req.signature,
              })
            ) {
              return { status: 401, body: { ok: false, error: 'invalid_signature' } };
            }
            const parsed = parseSlackWebhookPayload(req.rawBody, req.contentType);
            if (parsed.kind === 'url_verification') {
              return { status: 200, body: { challenge: parsed.challenge } };
            }
            if (parsed.kind === 'unknown') {
              return { status: 400, body: { ok: false, error: 'unsupported_payload' } };
            }
            if (parsed.kind === 'events_api' && !rt.appId && typeof parsed.payload.api_app_id === 'string') {
              rt.appId = parsed.payload.api_app_id;
            }
            try {
              if (
                this.dispatcher?.admitPrivate({
                  accountId,
                  kind: parsed.kind,
                  payload: parsed.payload,
                  identity,
                  appId: rt.appId,
                })
              )
                return { status: 200, text: '' };
            } catch {
              return { status: 503, body: { ok: false, error: 'event_admission_failed' } };
            }
            void this.dispatcher
              ?.dispatch({
                accountId,
                kind: parsed.kind,
                payload: parsed.payload,
                identity,
                appId: rt.appId,
              })
              .catch((err) => {
                log.error({ accountId, kind: parsed.kind, err }, 'Slack HTTP webhook dispatch failed');
              });
            return { status: 200, text: '' };
          },
        });
        rt.online = true;
        rt.connecting = false;
        rt.connectionIssue = undefined;
        rt.lastError = undefined;
        startPresence();
        this.host?.notifyStatusChanged?.();
      } catch (err) {
        rt.online = false;
        rt.connecting = false;
        rt.lastError = err instanceof Error ? err.message : String(err);
        rt.connectionIssue = err instanceof SlackConnectionRejectedError ? err.issue : 'connection_rejected';
        this.host?.warn(`Slack HTTP account "${accountId}" failed to start: ${rt.lastError}`);
        this.host?.notifyStatusChanged?.();
      }
      return;
    }

    // Default: Socket Mode
    const task = runSlackSocketMonitor({
      getAccount: () => resolveSlackAccount(this.cfg, accountId),
      signal: controller.signal,
      callbacks: {
        onIdentity: (identity, appId) => {
          if (this.runtimes.get(accountId) !== rt) return;
          rt.identity = identity;
          rt.appId = appId;
        },
        onOnline: (online) => {
          if (this.runtimes.get(accountId) !== rt) return;
          const changed = rt.online !== online || (online && rt.connecting);
          rt.online = online;
          if (online) {
            rt.connecting = false;
            rt.connectionIssue = undefined;
            rt.lastError = undefined;
            const acct = resolveSlackAccount(this.cfg, accountId);
            this.inboundPipeline?.ensureDurableRestored(
              JSON.stringify([accountId, resolveSlackPairingKey(acct)]),
            );
            startPresence();
          } else {
            rt.presence?.stop();
          }
          if (changed) this.host?.notifyStatusChanged?.();
        },
        onFailure: (message, issue) => {
          if (this.runtimes.get(accountId) !== rt) return;
          rt.connecting = false;
          rt.lastError = message;
          rt.connectionIssue = issue ?? 'retrying';
          this.host?.notifyStatusChanged?.();
          this.host?.warn(message);
        },
        admitPrivate: (envelope) =>
          this.dispatcher?.admitPrivate({
            accountId,
            kind: envelope.type,
            payload: envelope.payload,
            identity: envelope.identity,
            appId: envelope.appId,
          }) ?? false,
        onEnvelope: async (envelope) => {
          if (controller.signal.aborted) return;
          await this.dispatcher?.dispatch({
            accountId,
            kind: envelope.type,
            payload: envelope.payload,
            identity: envelope.identity,
            appId: envelope.appId,
          });
        },
      },
    })
      .then(() => {
        if (this.runtimes.get(accountId) !== rt) return;
        rt.online = false;
        rt.connecting = false;
        rt.presence?.stop();
        if (rt.connectionIssue === 'retrying') rt.connectionIssue = undefined;
        this.host?.notifyStatusChanged?.();
      })
      .catch((err) => {
        if (this.runtimes.get(accountId) !== rt) return;
        rt.online = false;
        rt.connecting = false;
        rt.presence?.stop();
        rt.lastError = err instanceof Error ? err.message : String(err);
        this.host?.notifyStatusChanged?.();
        this.host?.warn(`Slack transport stopped unexpectedly: ${rt.lastError}`);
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
    rt.presence?.stop();
    rt.unregisterWebhook?.();
    rt.controller.abort();
    await rt.task?.catch(() => undefined);
    this.host?.notifyStatusChanged?.();
  }

  async stop(accountId?: string): Promise<void> {
    if (accountId?.trim()) {
      await this.stopAccount(accountId.trim());
      return;
    }
    const ids = [...this.runtimes.keys()];
    await Promise.all(ids.map((id) => this.stopAccount(id)));
    this.caches.clear();
  }

  channelIsRunning(): boolean {
    for (const rt of this.runtimes.values()) {
      if (rt.online) return true;
    }
    return false;
  }

  channelIsConnecting(): boolean {
    for (const rt of this.runtimes.values()) {
      if (rt.connecting && !rt.online) return true;
    }
    return false;
  }

  channelConnectionProblem(): ChannelConnectionProblem | undefined {
    for (const rt of this.runtimes.values()) {
      if (rt.connectionIssue) {
        return {
          issue: rt.connectionIssue,
          ...(rt.accountId !== DEFAULT_SLACK_ACCOUNT_ID ? { accountId: rt.accountId } : {}),
        };
      }
    }
    return undefined;
  }

  async onConfigUpdated(nextCfg: Config): Promise<void> {
    const prevCfg = this.cfg;
    const prevIds = new Set(listSlackAccountIds(prevCfg));
    const nextIds = new Set(listSlackAccountIds(nextCfg));
    this.cfg = nextCfg;
    setSlackPairingConfig(nextCfg);

    // Stop removed accounts
    for (const oldId of prevIds) {
      if (!nextIds.has(oldId)) {
        await this.stopAccount(oldId);
      }
    }

    // Restart only accounts whose transport/credentials/enablement changed; policy changes apply live!
    for (const id of nextIds) {
      const prevAccount = resolveSlackAccount(prevCfg, id);
      const nextAccount = resolveSlackAccount(nextCfg, id);
      if (!prevIds.has(id) || slackTransportChanged(prevAccount, nextAccount)) {
        await this.stopAccount(id);
        await this.startAccount(id);
      } else if (nextAccount.enabled && nextAccount.configured && !this.runtimes.has(id)) {
        await this.startAccount(id);
      }
    }
  }
}

export const slackPlugin = new SlackChannelPlugin();
