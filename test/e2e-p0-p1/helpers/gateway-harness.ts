import crypto from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, type ServerType } from '@hono/node-server';
import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import { AgentDefaultsSchema } from '../../../src/agent-config/schema.ts';
import { seedTestAgentCatalog, type TestAgentCatalogSeed } from '../../../src/agent-catalog/test-support.ts';
import { getEmbeddedExecutionSession } from '../../../src/agent/embedded/execution-context.ts';
import { AgentService } from '../../../src/agent/service.ts';
import type { ProcessDirectStreamEvent } from '../../../src/agent/service/process-direct-streaming.ts';
import { resolveModelsJsonPath } from '../../../src/config/paths.ts';
import { ConfigSchema, type Config } from '../../../src/config/schema.ts';
import { EndpointToolRuntime } from '../../../src/endpoint-tools/runtime.ts';
import type { ResolvedGatewayAuth } from '../../../src/gateway/auth.ts';
import type { ClarificationStreamEvent } from '../../../src/gateway/ephemeral-clarification-waiter.ts';
import { buckets } from '../../../src/gateway/rate-limit/index.ts';
import type { GatewayService } from '../../../src/gateway/service.ts';
import { GatewayAgentRunner } from '../../../src/gateway/service/agent-runner.ts';
import { SessionPreparationWorker } from '../../../src/gateway/service/session-preparation-worker.ts';
import { GatewaySessionsApi } from '../../../src/gateway/service/sessions-api.ts';
import { MessageBus } from '../../../src/infra/bus/index.ts';
import { ProjectService } from '../../../src/projects/project-service.ts';
import { resetModelRegistry } from '../../../src/providers/model-registry.ts';
import { RealtimeRuntime } from '../../../src/realtime/runtime.ts';
import { SecretRequests } from '../../../src/secrets/index.ts';
import { SessionIndex } from '../../../src/session/index.ts';
import {
  closeXopcDatabase,
  ensureSessionRecord,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../src/storage/sqlite/index.ts';
import { getSqliteDatabase } from '../../../src/storage/sqlite/transaction.ts';
import { getLogLevel, setLogLevel } from '../../../src/utils/logger/index.ts';
import { subscribeToLogs } from '../../../src/utils/logger/log-stream.ts';
import type { LogEntry, LogLevel } from '../../../src/utils/logger/types.ts';
import { seedTestDatabase } from '../../sqlite-fixture.ts';

export type ScriptedTurnParams = {
  readonly content: string;
  readonly conversationId: string;
  readonly runId?: string;
  readonly signal?: AbortSignal;
};

export type ScriptedTurnHandler = (
  params: ScriptedTurnParams,
) => AsyncIterable<ProcessDirectStreamEvent>;

export interface GatewayHarnessOptions {
  readonly token?: string;
  readonly mode?: 'scripted' | 'embedded';
  readonly defaultModel?: string;
  readonly modelsJson?: unknown;
  readonly agentCatalog?: TestAgentCatalogSeed;
  readonly configPatch?: Record<string, unknown>;
}

export interface LogCaptureHandle {
  readonly entries: readonly LogEntry[];
  stop(): LogEntry[];
}

export interface GatewayHarness {
  readonly port: number;
  readonly baseUrl: string;
  readonly wsUrl: string;
  readonly token: string;
  readonly stateDir: string;
  readonly workspaceDir: string;
  readonly db: ReturnType<typeof getSqliteDatabase>;
  readonly config: Config;
  readonly realtime: RealtimeRuntime;
  readonly secretRequests: SecretRequests;
  readonly sessionIndex: SessionIndex;
  readonly sessionsApi: GatewaySessionsApi;
  readonly runner: GatewayAgentRunner;
  readonly agentService: AgentService | null;
  setScriptedTurnHandler(handler: ScriptedTurnHandler): void;
  runScriptedTurn(params: {
    readonly conversationId?: string;
    readonly content: string;
    readonly runId?: string;
    readonly handler: ScriptedTurnHandler;
  }): Promise<{ readonly conversationId: string; readonly runId: string; readonly status: string }>;
  createSeededSession(options?: {
    readonly conversationId?: string;
    readonly agentId?: string;
    readonly name?: string;
  }): Promise<{ readonly conversationId: string; readonly transcriptId: string }>;
  captureLogs(level?: LogLevel): LogCaptureHandle;
  fetchRaw(path: string, init?: RequestInit): Promise<Response>;
  fetchJson<T>(path: string, init?: RequestInit): Promise<{ readonly status: number; readonly data: T }>;
  close(): Promise<void>;
}

const ENV_KEYS = ['XOPC_STATE_DIR', 'XOPC_CONFIG_PATH', 'XOPC_WORKSPACE', 'PI_CODING_AGENT_DIR'] as const;

type HonoAppLike = {
  readonly fetch: Parameters<typeof serve>[0]['fetch'];
};

type CreateHonoAppFn = (config: {
  readonly service: GatewayService;
  readonly listenHost?: string;
}) => HonoAppLike;

async function loadCreateHonoApp(): Promise<CreateHonoAppFn> {
  const honoAppAbsPath = join(dirname(fileURLToPath(import.meta.url)), '../../../src/gateway/hono/app.ts');
  if (process.env.VITEST) {
    const { vi } = await import('vitest');
    const mod = await vi.importActual<{ readonly createHonoApp: CreateHonoAppFn }>(honoAppAbsPath);
    return mod.createHonoApp;
  }
  const mod = (await import(/* @vite-ignore */ honoAppAbsPath)) as { readonly createHonoApp: CreateHonoAppFn };
  return mod.createHonoApp;
}

export async function createGatewayHarness(
  options: GatewayHarnessOptions = {},
): Promise<GatewayHarness> {
  const tempDir = mkdtempSync(join(tmpdir(), 'xopc-e2e-'));
  const workspaceDir = join(tempDir, 'workspace');
  mkdirSync(workspaceDir, { recursive: true });

  const prevEnv = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    prevEnv.set(key, process.env[key]);
  }
  process.env.XOPC_STATE_DIR = tempDir;
  process.env.XOPC_CONFIG_PATH = join(tempDir, 'xopc.json');
  process.env.XOPC_WORKSPACE = workspaceDir;
  process.env.PI_CODING_AGENT_DIR = join(tempDir, 'pi');

  const activeLogCleanups: Array<() => void> = [];
  let bus: MessageBus | undefined;
  let endpointTools: EndpointToolRuntime | undefined;
  let realtime: RealtimeRuntime | undefined;
  let secretRequests: SecretRequests | undefined;
  let realAgentService: AgentService | null = null;
  let runner: GatewayAgentRunner | undefined;
  let sessionPreparations: SessionPreparationWorker | undefined;
  let server: ServerType | undefined;
  let dbOpened = false;
  let closed = false;

  const cleanupResources = async (): Promise<void> => {
    if (closed) return;
    closed = true;

    for (const cleanup of activeLogCleanups.splice(0)) {
      cleanup();
    }
    await sessionPreparations?.stop().catch(() => {});
    secretRequests?.stopSweepTimer();
    runner?.disposeClarifications();
    if (realAgentService) {
      await realAgentService.stop().catch(() => {});
    }
    try {
      bus?.shutdown();
    } catch {
      // ignore bus shutdown errors during teardown
    }
    realtime?.close();
    endpointTools?.close?.();

    if (server) {
      const closeAll = (server as ServerType & { closeAllConnections?: () => void }).closeAllConnections;
      closeAll?.call(server);
      await new Promise<void>((resolve) => {
        server!.close(() => resolve());
      });
    }

    if (dbOpened) {
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
    }
    resetModelRegistry();
    buckets.resetAllForTests();

    for (const [key, value] of prevEnv) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = value;
      }
    }
    rmSync(tempDir, { recursive: true, force: true });
  };

  try {
    if (options.modelsJson !== undefined) {
      const modelsPath = resolveModelsJsonPath();
      mkdirSync(dirname(modelsPath), { recursive: true });
      writeFileSync(modelsPath, JSON.stringify(options.modelsJson, null, 2), 'utf8');
    }
    resetModelRegistry();

    buckets.resetAllForTests();
    resetXopcDatabaseSingletonForTest();
    const dbPath = join(tempDir, 'xopc.db');
    seedTestDatabase(dbPath);
    openXopcDatabase({ path: dbPath });
    dbOpened = true;
    const db = getSqliteDatabase();

    const defaultModel = options.defaultModel ?? 'synthetic-lab/lab';
    const catalogSeed: TestAgentCatalogSeed = {
      ...(options.agentCatalog ?? {
        agents: [{ id: 'main', enabled: true, workspace: workspaceDir, profile: { name: 'Main' } }],
      }),
      defaults:
        options.agentCatalog?.defaults
        ?? AgentDefaultsSchema.parse({ models: { chat: { primary: defaultModel } } }),
    };
    seedTestAgentCatalog(catalogSeed);

    const token = options.token ?? `e2e-owner-${crypto.randomUUID()}`;
    const rawConfig = {
      ...(options.configPatch ?? {}),
      gateway: {
        ...((options.configPatch?.gateway as Record<string, unknown> | undefined) ?? {}),
        auth: { mode: 'token' as const, token },
      },
    };
    const cfg = ConfigSchema.parse(rawConfig);
    const resolvedAuth: ResolvedGatewayAuth = { mode: 'token', token };

    const activeBus = new MessageBus();
    bus = activeBus;
    const sessionIndex = new SessionIndex({ config: cfg });
    await sessionIndex.initialize();
    endpointTools = new EndpointToolRuntime({ uploadRoot: join(tempDir, 'endpoint-uploads') });
    realtime = new RealtimeRuntime(endpointTools);
    const projects = new ProjectService();

    const scriptedAssistantText = new Map<string, string>();
    const scriptedTurnQueues = new Map<string, ScriptedTurnHandler[]>();
    let defaultScriptedHandler: ScriptedTurnHandler = async function* () {
      const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'OK' }] };
      yield { type: 'message_start', message } as unknown as ProcessDirectStreamEvent;
      yield {
        type: 'message_update',
        message,
        assistantMessageEvent: { type: 'text_delta', delta: 'OK' },
      } as unknown as ProcessDirectStreamEvent;
      yield { type: 'message_end', message } as unknown as ProcessDirectStreamEvent;
    };

  const scriptedAgentStub = {
    resolveUserTimezoneForSession: (): string => 'UTC',
    prepareInboundAttachments: async (): Promise<undefined> => undefined,
    sessionStore: {
      idleCompaction: { interrupt: (): void => {} },
    },
    beginInboundTurn: (): void => {},
    endInboundTurn: (): void => {},
    enqueueProvisionalSessionTitle: (): void => {},
    applyExternalSessionTitle: (): void => {},
    getLastAssistantPlainText: (conversationId: string): string =>
      scriptedAssistantText.get(conversationId) ?? '',
    takeTaskReviewStreamHint: (): undefined => undefined,
    evictSessionAgent: (): void => {},
    outboundCoordinator: {
      emitSessionTurnComplete: async (): Promise<void> => {},
    },
    sessionInspector: {
      agentConfig: async () => ({
        model: defaultModel,
        thinkingLevel: 'medium',
        configVersion: 1,
        fixedModel: true,
      }),
    },
    sessionConfig: {
      initializeModelSelection: async () => ({ ok: true as const }),
      patch: async () => ({ ok: true as const }),
    },
    getEffectiveWorkspacePathForSession: async (): Promise<string> => workspaceDir,
    turnDispatcher: {
      processDirectStreaming: async function* (
        content: string,
        conversationId: string,
        _origin: TurnOrigin,
        _attachments?: unknown,
        _thinking?: string,
        runOpts?: { readonly runId?: string; readonly signal?: AbortSignal },
      ): AsyncGenerator<ProcessDirectStreamEvent, void, unknown> {
        const queued = scriptedTurnQueues.get(conversationId);
        const handler = queued?.shift() ?? defaultScriptedHandler;
        let textAcc = '';
        for await (const ev of handler({
          content,
          conversationId,
          runId: runOpts?.runId,
          signal: runOpts?.signal,
        })) {
          const rec = ev as { type?: string; assistantMessageEvent?: { type?: string; delta?: string } };
          if (rec.type === 'message_update' && rec.assistantMessageEvent?.type === 'text_delta' && typeof rec.assistantMessageEvent.delta === 'string') {
            textAcc += rec.assistantMessageEvent.delta;
            scriptedAssistantText.set(conversationId, textAcc);
          }
          yield ev;
        }
      },
      steerWebchatSession: async (): Promise<boolean> => false,
      enqueueWebchatStreamEvent: (_conversationId: string, _event: ClarificationStreamEvent): void => {},
    },
  } as unknown as AgentService;

  const getActiveAgentService = (): AgentService => {
    if (realAgentService) return realAgentService;
    return scriptedAgentStub;
  };

    const activeRealtime = realtime!;
    const activeEndpointTools = endpointTools!;
    secretRequests = new SecretRequests({ rootDir: join(tempDir, 'secrets') });
    secretRequests.startSweepTimer();
    const activeSecretRequests = secretRequests;
    const emitGatewayEvent = (type: string, payload: unknown): void => {
      activeRealtime.broker.publish('gateway', type, payload);
    };

    runner = new GatewayAgentRunner({
      secretRequests: activeSecretRequests,
      bus: activeBus,
      sessionIndex,
      getAgentService: getActiveAgentService,
      getChannelManager: () => ({ send: async () => {} }) as unknown as import('../../../src/channels/manager.ts').ChannelManager,
      getConfig: () => cfg,
      resolveTurnContext: async () => null,
      emit: emitGatewayEvent,
      publishRealtime: (topic, event, data, audience) => {
        activeRealtime.broker.publish(topic, event, data, undefined, audience);
      },
      completeRealtimeTopic: (topic) => {
        activeRealtime.completeTopic(topic);
      },
    });
    const activeRunner = runner;

    if (options.mode === 'embedded') {
      realAgentService = new AgentService(activeBus, {
        workspace: workspaceDir,
        model: defaultModel,
        config: cfg,
        sessionStore: sessionIndex.getStore(),
        endpointTools: activeEndpointTools,
        isWorkspaceTrusted: () => true,
        gatewayClarify: {
          requestClarification: (ctx, request) => {
            const executionConversationId = getEmbeddedExecutionSession() ?? ctx.conversationId;
            return activeRunner.requestClarification({
              conversationId: executionConversationId,
              runId: ctx.runId,
              toolCallId: ctx.toolCallId,
              request,
              publishStreamFor: () => (event) => {
                realAgentService?.turnDispatcher.enqueueWebchatStreamEvent(executionConversationId, event);
              },
            });
          },
        },
        gatewaySecretRequest: {
          requestSecret: (ctx, request) => {
            const executionConversationId = getEmbeddedExecutionSession() ?? ctx.conversationId;
            return activeRunner.requestSecret({
              conversationId: executionConversationId,
              runId: ctx.runId,
              toolCallId: ctx.toolCallId,
              request,
              publishStreamFor: () => (event) => {
                realAgentService?.turnDispatcher.enqueueWebchatStreamEvent(executionConversationId, event);
              },
            });
          },
          savePastedSecret: (ctx, input) => {
            const executionConversationId = getEmbeddedExecutionSession() ?? ctx.conversationId;
            return activeRunner.savePastedSecret({
              conversationId: executionConversationId,
              toolCallId: ctx.toolCallId,
              value: input.value,
            });
          },
          consumeSecretRef: ({ ref, conversationId }) =>
            activeRunner.secretRequests.consume({ ref, conversationId }),
        },
      });
    }

    const sessionsApi = new GatewaySessionsApi({
      sessionIndex,
      getAgentService: getActiveAgentService,
      getActiveWebchatRunId: (conversationId) => activeRunner.getActiveRunId(conversationId),
      listActiveWebchatRuns: () => activeRunner.listActiveRuns(),
      listActiveExecutions: () => activeRunner.listActiveExecutions(),
    });

    sessionPreparations = new SessionPreparationWorker({
      projects,
      drainSessionInputs: (conversationId) => activeRunner.inputs.drain(conversationId),
      getSessionInputState: (conversationId) => activeRunner.getSessionInputState(conversationId),
      emit: emitGatewayEvent,
    });
    const activeSessionPreparations = sessionPreparations;

    let boundPort = 0;

    const gatewayServiceStub = {
      currentConfig: cfg,
      getResolvedAuth: () => resolvedAuth,
      getEffectiveListenPort: () => boundPort,
      isGatewayReady: () => true,
      getHealth: () => ({ status: 'ok', ready: true }),
      getExtensionLoader: () => null,
      localApps: undefined,
      voiceRealtime: undefined,
      realtime: activeRealtime,
      secretRequests: activeSecretRequests,
      endpointTools: activeEndpointTools,
      projects,
      sessions: sessionsApi,
      sessionIndexInstance: sessionIndex,
      sessionPreparations: activeSessionPreparations,
      getActiveWebchatRunId: (conversationId: string) => activeRunner.getActiveRunId(conversationId),
      emit: emitGatewayEvent,
      withSessionInputSubmission: <T>(conversationId: string, operation: () => Promise<T>) =>
        activeRunner.inputs.withSubmission(conversationId, operation),
      prepareSessionCommandInput: (input: Parameters<GatewayAgentRunner['inputs']['prepareInput']>[0]) =>
        activeRunner.inputs.prepareInput(input),
      drainSessionInputs: (conversationId: string) => activeRunner.inputs.drain(conversationId),
      dispatchAcceptedSessionInput: (conversationId: string, inputId: string) =>
        activeRunner.inputs.dispatchAcceptedInput(conversationId, inputId),
      getSessionInputState: (conversationId: string) => activeRunner.getSessionInputState(conversationId),
      updateSessionInput: (...args: Parameters<GatewayAgentRunner['updateSessionInput']>) =>
        activeRunner.updateSessionInput(...args),
      removeSessionInput: (...args: Parameters<GatewayAgentRunner['removeSessionInput']>) =>
        activeRunner.removeSessionInput(...args),
      abortAgentRun: (runId: string) => activeRunner.abortAgentRun(runId),
      getClarificationState: (conversationId: string, actor?: Parameters<GatewayAgentRunner['getClarificationState']>[1]) =>
        activeRunner.getClarificationState(conversationId, actor),
      resolveClarificationResponse: (input: Parameters<GatewayAgentRunner['resolveClarificationResponse']>[0]) =>
        activeRunner.resolveClarificationResponse(input),
      publishSecretRequestsUpdated: (requests: Parameters<GatewayAgentRunner['publishSecretRequestsUpdated']>[0]) =>
        activeRunner.publishSecretRequestsUpdated(requests),
      listSecretRequests: (conversationId: string, actor?: Parameters<GatewayAgentRunner['listSecretRequests']>[1]) =>
        activeRunner.listSecretRequests(conversationId, actor),
      resolveSecretRequestResponse: (input: Parameters<GatewayAgentRunner['resolveSecretRequestResponse']>[0]) =>
        activeRunner.resolveSecretRequestResponse(input),
      prepareSessionAppContext: async () => {
        throw new Error('prepareSessionAppContext not configured in E2E harness');
      },
      sendMessage: async () => ({ ok: true }),
    } as unknown as GatewayService;

    const createHonoApp = await loadCreateHonoApp();
    const app = createHonoApp({
      service: gatewayServiceStub,
      listenHost: '127.0.0.1',
    });

    server = serve({
      fetch: app.fetch,
      hostname: '127.0.0.1',
      port: 0,
    });

    server.on('upgrade', (req, socket, head) => {
      if (!activeRealtime.handleUpgrade(req, socket as import('node:net').Socket, head)) {
        socket.destroy();
      }
    });

    await once(server, 'listening');
    boundPort = (server.address() as AddressInfo).port;

    const baseUrl = `http://127.0.0.1:${boundPort}`;
    const wsUrl = `ws://127.0.0.1:${boundPort}/api/realtime/v1/ws`;

    return {
      port: boundPort,
      baseUrl,
      wsUrl,
      token,
      stateDir: tempDir,
      workspaceDir,
      db,
      config: cfg,
      realtime: activeRealtime,
      secretRequests: activeSecretRequests,
      sessionIndex,
      sessionsApi,
      runner: activeRunner,
      agentService: realAgentService,

      setScriptedTurnHandler(handler: ScriptedTurnHandler): void {
        defaultScriptedHandler = handler;
      },

      async runScriptedTurn(params): Promise<{ readonly conversationId: string; readonly runId: string; readonly status: string }> {
        const conversationId = params.conversationId ?? crypto.randomUUID();
        const existingMeta = await sessionIndex.getSessionMetadata(conversationId);
        if (!existingMeta) {
          ensureSessionRecord(conversationId, workspaceDir, { agentId: 'main' });
        }
        const runId = params.runId ?? `run-${crypto.randomUUID()}`;
        const queue = scriptedTurnQueues.get(conversationId) ?? [];
        queue.push(params.handler);
        scriptedTurnQueues.set(conversationId, queue);

        let status = 'success';
        const gen = activeRunner.runAgent(
          params.content,
          'webchat',
          conversationId,
          { type: 'channel', channel: 'webchat' },
          undefined,
          undefined,
          { runId },
        );
        while (true) {
          const next = await gen.next();
          if (next.done) {
            status = next.value.status;
            break;
          }
        }
        return { conversationId, runId, status };
      },

      async createSeededSession(opts = {}): Promise<{ readonly conversationId: string; readonly transcriptId: string }> {
        const conversationId = opts.conversationId ?? crypto.randomUUID();
        ensureSessionRecord(conversationId, workspaceDir, {
          agentId: opts.agentId ?? 'main',
          name: opts.name,
        });
        const meta = await sessionIndex.getSessionMetadata(conversationId);
        return {
          conversationId,
          transcriptId: meta?.transcriptId ?? conversationId,
        };
      },

      captureLogs(level: LogLevel = 'debug'): LogCaptureHandle {
        const prevLevel = getLogLevel();
        const entries: LogEntry[] = [];
        setLogLevel(level);
        const unsubscribe = subscribeToLogs((entry) => {
          entries.push(entry);
        });
        let stopped = false;
        const stop = (): LogEntry[] => {
          if (!stopped) {
            stopped = true;
            unsubscribe();
            setLogLevel(prevLevel);
          }
          return entries;
        };
        activeLogCleanups.push(stop);
        return { entries, stop };
      },

      async fetchRaw(path: string, init: RequestInit = {}): Promise<Response> {
        const headers = new Headers(init.headers);
        if (!headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        return fetch(`${baseUrl}${path.startsWith('/') ? path : `/${path}`}`, {
          ...init,
          headers,
        });
      },

      async fetchJson<T>(path: string, init: RequestInit = {}): Promise<{ readonly status: number; readonly data: T }> {
        const headers = new Headers(init.headers);
        if (!headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        if (init.body && !headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        const response = await fetch(`${baseUrl}${path.startsWith('/') ? path : `/${path}`}`, {
          ...init,
          headers,
        });
        const rawText = await response.text();
        let data: T;
        if (!rawText) {
          data = undefined as T;
        } else {
          try {
            data = JSON.parse(rawText) as T;
          } catch {
            data = { rawText } as T;
          }
        }
        return { status: response.status, data };
      },

      close: cleanupResources,
    };
  } catch (err) {
    await cleanupResources().catch(() => {});
    throw err;
  }
}

export const startE2EGateway = createGatewayHarness;
