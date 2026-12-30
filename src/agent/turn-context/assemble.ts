import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { isAssistantConversation } from '../../assistant/repository.js';
import { listAutomations } from '../../automations/storage/automation-repository.js';
import { listActiveChatSchedules } from '../../chat-schedules/repository.js';
import type { Config } from '../../config/schema.js';
import type { EndpointRegistry } from '../../endpoint-tools/registry.js';
import { summarizeEndpointCapabilities } from '../../endpoint-tools/tool-keywords.js';
import { getConversationRouting } from '../../routing/session-key.js';
import { getEndpointDeviceSettings } from '../../storage/sqlite/endpoint-device-settings-repository.js';
import { getActiveConnectionWait } from '../../storage/sqlite/connection-wait-repository.js';
import { findSessionInputByRunId } from '../../storage/sqlite/session-input-repository.js';
import {
  getSessionMetadata,
  isXopcDatabaseOpen,
  listCachedConnectorCatalogEntries,
  listConnectorConnections,
  listOpenClarifications,
} from '../../storage/sqlite/index.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { getUserTimezone } from '../../user-model/index.js';
import { resolveSafeTimezone } from './clock.js';
import { renderTurnContext } from './render.js';
import type {
  TurnContextActiveTask,
  TurnContextCapabilities,
  TurnContextDeviceApps,
  TurnContextMode,
  TurnContextSnapshot,
  TurnContextSource,
  TurnContextWaitingTask,
} from './types.js';

const MAX_WAITING_TASKS = 5;
const MAX_ACTIVE_TASKS = 8;

const RECONNECT_STATUSES = new Set(['expired', 'failed', 'revoked']);

export interface AssembleTurnContextParams {
  conversationId: string;
  runId?: string;
  userMessage?: AgentMessage;
  config?: Config;
  /** Explicitly loaded MCP server display names for this turn. */
  loadedMcpServers?: readonly string[];
  /** Live paired endpoint registry (for online devices & capabilities). */
  endpointRegistry?: EndpointRegistry;
  /** Override mode when the caller already knows the execution role. */
  modeOverride?: TurnContextMode;
  /** Override anchor time (primarily for testing or deterministic run starts). */
  nowMs?: number;
  /** Override timezone (primarily for testing). */
  timezoneOverride?: string;
  /** Optional explicit group-chat flag when not inferable from routing. */
  isGroup?: boolean;
}

function readTrustedDeviceSourceFromMetadata(userMessage?: AgentMessage): { deviceName?: string; deviceId?: string } | undefined {
  const metadata = (userMessage as { metadata?: Record<string, unknown> } | undefined)?.metadata;
  if (!metadata || typeof metadata !== 'object') return undefined;
  const sourceContexts = metadata.sourceContexts;
  if (!Array.isArray(sourceContexts)) return undefined;
  for (const item of sourceContexts) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as { kind?: unknown; sourceId?: unknown; title?: unknown };
    if (entry.kind === 'device_context' && typeof entry.sourceId === 'string') {
      return {
        deviceId: entry.sourceId,
        ...(typeof entry.title === 'string' && entry.title.trim() ? { deviceName: entry.title.trim() } : {}),
      };
    }
  }
  return undefined;
}

function resolveTurnModeAndAnchor(params: AssembleTurnContextParams): {
  mode: TurnContextMode;
  isGroup: boolean;
  anchorNowMs: number;
  source?: TurnContextSource;
  includePersonalTasks: boolean;
} {
  const defaultNow = params.nowMs ?? Date.now();
  const dbOpen = isXopcDatabaseOpen();
  const routing = dbOpen ? getConversationRouting(params.conversationId) : undefined;
  const sessionMeta = dbOpen ? getSessionMetadata(params.conversationId) : undefined;
  const sessionInput = dbOpen && params.runId ? findSessionInputByRunId(params.conversationId, params.runId) : undefined;

  const isGroup = Boolean(
    params.isGroup
    || routing?.peerKind === 'group'
    || routing?.peerKind === 'channel',
  );

  const hiddenFromClient = Boolean(
    (params.userMessage as { metadata?: { hiddenFromClient?: unknown } } | undefined)?.metadata?.hiddenFromClient === true,
  );

  let activeTaskExecution: { taskId: string; runId?: string; startedAtMs?: number } | undefined;
  if (dbOpen) {
    try {
      const exec = new TaskConversationRepository().resolveActiveExecutionSession(params.conversationId);
      if (exec) {
        const run = exec.runId ? new TaskRunRepository().get(exec.runId) : undefined;
        activeTaskExecution = {
          taskId: exec.taskId,
          runId: exec.runId,
          startedAtMs: run?.startedAt,
        };
      }
    } catch {
      // Ignore if task tables are not initialized in minimal tests.
    }
  }

  const isExecution = Boolean(
    sessionMeta?.sessionType === 'subagent'
    || routing?.source === 'cron'
    || activeTaskExecution
    || sessionInput?.taskRunId,
  );

  const isSystemCallback = !isExecution && Boolean(
    routing?.source === 'system'
    || sessionInput?.origin?.type === 'system'
    || hiddenFromClient,
  );

  let mode: TurnContextMode;
  if (params.modeOverride) {
    mode = params.modeOverride;
  } else if (isExecution) {
    mode = 'execution';
  } else if (isSystemCallback) {
    mode = 'system_callback';
  } else if (isGroup) {
    mode = 'interaction_group';
  } else {
    mode = 'interaction_dm';
  }

  let anchorNowMs = defaultNow;
  if (mode === 'execution' && params.nowMs === undefined) {
    if (activeTaskExecution?.startedAtMs) {
      anchorNowMs = activeTaskExecution.startedAtMs;
    } else if (sessionInput?.taskRunId && dbOpen) {
      try {
        const run = new TaskRunRepository().get(sessionInput.taskRunId);
        if (run?.startedAt) {
          anchorNowMs = run.startedAt;
        }
      } catch {
        // Keep defaultNow.
      }
    }
  }

  // Assemble trusted message origin.
  const channel = routing?.source
    ?? (sessionInput?.origin?.type === 'channel' ? sessionInput.origin.channel : undefined)
    ?? (sessionInput?.origin?.type === 'endpoint' ? 'webchat' : undefined)
    ?? 'webchat';

  const deviceFromMetadata = readTrustedDeviceSourceFromMetadata(params.userMessage);
  let deviceName = deviceFromMetadata?.deviceName;
  let deviceId = deviceFromMetadata?.deviceId;

  if (!deviceId && sessionInput?.origin?.type === 'endpoint' && sessionInput.origin.endpointId) {
    deviceId = sessionInput.origin.endpointId;
  }
  if (deviceId && params.endpointRegistry) {
    const endpoint = params.endpointRegistry.get(deviceId);
    if (endpoint) {
      try {
        deviceName = getEndpointDeviceSettings(endpoint.principalId)?.nickname ?? endpoint.displayName;
      } catch {
        deviceName = endpoint.displayName;
      }
    }
  }

  const source: TurnContextSource | undefined = mode === 'system_callback'
    ? undefined
    : {
        channel,
        ...(deviceName ? { deviceName } : {}),
        ...(deviceId ? { deviceId } : {}),
      };

  let includePersonalTasks = false;
  if (mode === 'interaction_dm' && !isGroup && dbOpen) {
    try {
      const access = resolveUserContextSessionAccess(params.config, params.conversationId);
      includePersonalTasks = access.enabled || isAssistantConversation(params.conversationId);
    } catch {
      includePersonalTasks = false;
    }
  }

  return { mode, isGroup, anchorNowMs, source, includePersonalTasks };
}

function formatConnectorDisplayName(connectorId: string, catalogNames: ReadonlyMap<string, string>): string {
  const fromCatalog = catalogNames.get(connectorId);
  if (fromCatalog?.trim()) return fromCatalog.trim();
  return connectorId
    .replace(/^composio[:_-]/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function collectCapabilities(params: AssembleTurnContextParams, isGroup: boolean): TurnContextCapabilities | undefined {
  const builtinApps: string[] = [];
  const accountApps: string[] = [];
  const reconnectApps: string[] = [];
  const deviceApps: TurnContextDeviceApps[] = [];

  if (params.loadedMcpServers?.length) {
    for (const server of params.loadedMcpServers) {
      const trimmed = server.trim();
      if (trimmed) accountApps.push(trimmed);
    }
  }

  if (isXopcDatabaseOpen()) {
    try {
      const catalogNames = new Map<string, string>();
      for (const entry of listCachedConnectorCatalogEntries()) {
        if (entry.definition?.displayName) {
          catalogNames.set(entry.connectorId, entry.definition.displayName);
        }
      }

      if (!isGroup) {
        const connections = listConnectorConnections();
        for (const conn of connections) {
          const name = formatConnectorDisplayName(conn.connectorId, catalogNames);
          if (conn.status === 'active') {
            accountApps.push(name);
          } else if (RECONNECT_STATUSES.has(conn.status)) {
            reconnectApps.push(name);
          }
        }
      }

      const connectionWait = getActiveConnectionWait(params.conversationId);
      if (connectionWait) {
        for (const need of connectionWait.needs) {
          const fallbackId = need.target.type === 'connector' ? need.target.connectorId : need.key;
          const label = need.label.trim() || formatConnectorDisplayName(fallbackId, catalogNames);
          if (label) reconnectApps.push(label);
        }
      }
    } catch {
      // Ignore connector tables in minimal test databases.
    }
  }

  if (params.endpointRegistry && !isGroup) {
    try {
      const endpoints = params.endpointRegistry.list();
      for (const endpoint of endpoints) {
        if (endpoint.lifecycle !== 'online') continue;
        const caps = summarizeEndpointCapabilities(endpoint);
        if (caps.length === 0) continue;
        let displayName = endpoint.displayName;
        if (isXopcDatabaseOpen()) {
          try {
            displayName = getEndpointDeviceSettings(endpoint.principalId)?.nickname ?? endpoint.displayName;
          } catch {
            // Fall back to endpoint displayName.
          }
        }
        deviceApps.push({
          deviceName: displayName,
          deviceId: endpoint.endpointId,
          apps: caps,
        });
      }
    } catch {
      // Ignore endpoint registry read errors.
    }
  }

  const dedupedReconnect = [...new Set(reconnectApps)];
  const reconnectLower = new Set(dedupedReconnect.map((name) => name.toLowerCase()));
  const dedupedAccounts = [...new Set(accountApps)].filter(
    (name) => !reconnectLower.has(name.toLowerCase()),
  );

  if (
    builtinApps.length === 0
    && dedupedAccounts.length === 0
    && deviceApps.length === 0
    && dedupedReconnect.length === 0
  ) {
    return undefined;
  }

  return {
    builtinApps,
    accountApps: dedupedAccounts,
    deviceApps,
    reconnectApps: dedupedReconnect,
  };
}

function collectWaitingAndActiveTasks(conversationId: string): {
  waitingTasks: TurnContextWaitingTask[];
  activeTasks: TurnContextActiveTask[];
} {
  const waitingTasks: TurnContextWaitingTask[] = [];
  const activeTasks: TurnContextActiveTask[] = [];
  if (!isXopcDatabaseOpen()) return { waitingTasks, activeTasks };

  const waitingTaskIds = new Set<string>();

  try {
    const clarifications = listOpenClarifications(MAX_WAITING_TASKS);
    const taskRuns = new TaskRunRepository();
    const taskRepo = new TaskRepository();
    for (const wait of clarifications) {
      let title = wait.checkpoint?.objectiveSummary?.trim() || 'Pending request';
      let id = wait.id;
      let extraWaitSummary: string | undefined;

      if (wait.taskRunId) {
        const run = taskRuns.get(wait.taskRunId);
        if (run) {
          waitingTaskIds.add(run.taskId);
          id = run.taskId;
          const task = taskRepo.get(run.taskId);
          if (task?.title) title = task.title;
          const otherWaits = taskRuns
            .listActiveWaits(run.taskId)
            .filter((item) => item.condition.clarificationId !== wait.id);
          if (otherWaits.some((item) => item.kind === 'external_event')) {
            extraWaitSummary = 'It is also waiting for an external event.';
          }
        }
      }

      waitingTasks.push({
        id,
        title,
        askedAtMs: wait.createdAt,
        question: wait.question,
        ...(extraWaitSummary ? { extraWaitSummary } : {}),
      });
    }
  } catch {
    // Ignore clarification query failures in partial test databases.
  }

  try {
    const taskRepo = new TaskRepository();
    const taskRuns = new TaskRunRepository();
    const openTasks = taskRepo.list({ limit: 20 })
      .filter((task) => task.status !== 'completed' && task.status !== 'cancelled' && !waitingTaskIds.has(task.id));

    for (const task of openTasks) {
      if (activeTasks.length >= MAX_ACTIVE_TASKS) break;
      const latestRun = taskRuns.getLatestRoot(task.id);
      const waits = taskRuns.listActiveWaits(task.id);
      const isPaused = waits.some((wait) => wait.kind === 'paused');
      const isWaitingEvent = waits.some((wait) => wait.kind === 'external_event');
      const isRunning = latestRun?.status === 'running' || latestRun?.status === 'queued' || latestRun?.status === 'verifying';
      const isWaiting = latestRun?.status === 'waiting' || isWaitingEvent;

      let status: TurnContextActiveTask['status'] = 'idle';
      if (isPaused) status = 'paused';
      else if (isRunning) status = 'running';
      else if (isWaiting) status = 'waiting';

      let lastRunOutcome: TurnContextActiveTask['lastRunOutcome'];
      if (latestRun?.status === 'succeeded') lastRunOutcome = 'completed';
      else if (latestRun?.status === 'failed') lastRunOutcome = 'failed';
      else if (latestRun?.status === 'cancelled') lastRunOutcome = 'cancelled';

      // Only include tasks that are actively running, waiting, paused, or have a recent run.
      if (status === 'idle' && !lastRunOutcome) continue;

      activeTasks.push({
        id: task.id,
        title: task.title,
        status,
        ...(lastRunOutcome && status !== 'running' ? { lastRunOutcome } : {}),
        ...(isWaitingEvent ? { extraWaitSummary: 'Waiting for an event.' } : {}),
      });
    }
  } catch {
    // Ignore task query failures in partial test databases.
  }

  // Active chat schedules for this conversation (and owner active schedules).
  if (activeTasks.length < MAX_ACTIVE_TASKS) {
    try {
      const schedules = listActiveChatSchedules();
      for (const schedule of schedules) {
        if (activeTasks.length >= MAX_ACTIVE_TASKS) break;
        if (schedule.conversationId !== conversationId && !isAssistantConversation(schedule.conversationId)) continue;
        const status: TurnContextActiveTask['status'] = schedule.status === 'paused' ? 'paused' : 'idle';
        let lastRunOutcome: TurnContextActiveTask['lastRunOutcome'];
        if (schedule.lastRunStatus === 'succeeded' || schedule.lastRunStatus === 'noop') {
          lastRunOutcome = 'completed';
        } else if (schedule.lastRunStatus === 'failed') {
          lastRunOutcome = 'failed';
        }
        const rawTitle = (schedule.watchPrompt || schedule.prompt).split(/\r?\n/, 1)[0]?.trim() || 'Scheduled check';
        activeTasks.push({
          id: schedule.id,
          title: rawTitle.slice(0, 80),
          status,
          ...(lastRunOutcome ? { lastRunOutcome } : {}),
          ...(schedule.nextRunAtMs ? { nextScheduledAtMs: schedule.nextRunAtMs, scheduleLabel: 'Next check' } : {}),
        });
      }
    } catch {
      // Ignore chat schedule failures in partial test databases.
    }
  }

  // Enabled user automations (exclude internal system housekeeping automations).
  if (activeTasks.length < MAX_ACTIVE_TASKS) {
    try {
      const automations = listAutomations().filter(
        (item) => item.enabled && item.action.kind !== 'system',
      );
      for (const automation of automations) {
        if (activeTasks.length >= MAX_ACTIVE_TASKS) break;
        const isRunning = Boolean(automation.state.runningRunId);
        let lastRunOutcome: TurnContextActiveTask['lastRunOutcome'];
        if (automation.state.lastRunStatus === 'succeeded') lastRunOutcome = 'completed';
        else if (automation.state.lastRunStatus === 'failed' || automation.state.lastRunStatus === 'timeout') lastRunOutcome = 'failed';
        else if (automation.state.lastRunStatus === 'cancelled') lastRunOutcome = 'cancelled';

        activeTasks.push({
          id: automation.id,
          title: automation.name,
          status: isRunning ? 'running' : 'idle',
          ...(!isRunning && lastRunOutcome ? { lastRunOutcome } : {}),
          ...(automation.state.nextRunAtMs ? { nextScheduledAtMs: automation.state.nextRunAtMs, scheduleLabel: 'Next run' } : {}),
        });
      }
    } catch {
      // Ignore automation query failures in partial test databases.
    }
  }

  return { waitingTasks, activeTasks };
}

/**
 * Assemble a trusted, server-side factual `<turn_context>` snapshot for the current turn.
 */
export function assembleTurnContextSnapshot(params: AssembleTurnContextParams): TurnContextSnapshot {
  const { mode, isGroup, anchorNowMs, source, includePersonalTasks } = resolveTurnModeAndAnchor(params);

  let rawTimezone = params.timezoneOverride;
  if (!rawTimezone && isXopcDatabaseOpen()) {
    try {
      rawTimezone = getUserTimezone();
    } catch {
      rawTimezone = undefined;
    }
  }
  const timezone = resolveSafeTimezone(rawTimezone);

  if (mode === 'system_callback') {
    return {
      mode,
      nowMs: anchorNowMs,
      timezone,
      isGroup,
    };
  }

  const capabilities = collectCapabilities(params, isGroup);

  if (mode === 'execution' || mode === 'interaction_group') {
    return {
      mode,
      nowMs: anchorNowMs,
      timezone,
      isGroup,
      ...(source ? { source } : {}),
      ...(capabilities ? { capabilities } : {}),
    };
  }

  const { waitingTasks, activeTasks } = includePersonalTasks
    ? collectWaitingAndActiveTasks(params.conversationId)
    : { waitingTasks: [], activeTasks: [] };

  return {
    mode,
    nowMs: anchorNowMs,
    timezone,
    isGroup: false,
    ...(source ? { source } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(waitingTasks.length > 0 ? { waitingTasks } : {}),
    ...(activeTasks.length > 0 ? { activeTasks } : {}),
  };
}

/** Assemble and render the frozen `<turn_context>` block once per turn. */
export function buildTurnContextBlock(params: AssembleTurnContextParams): string {
  return renderTurnContext(assembleTurnContextSnapshot(params));
}
