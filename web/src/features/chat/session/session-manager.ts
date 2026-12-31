import { beginJourney } from '@/lib/performance/diagnostics';
import {
  buildSessionForkAtTurnPath,
  buildSessionHandoffPath,
  buildSessionHistoryPath,
  chooseModelThinking,
  modelPreferenceForAgent,
  parseSessionForkAtTurnResponse,
  parseSessionHandoffResponse,
  parseSessionMessagePage,
  parseSessionResetResponse,
  sessionPreparationViewSchema,
  type LocalSessionOptions,
  type SessionCreation,
  type SessionForkAtTurnResponse,
  type SessionHandoffRequest,
  type SessionHandoffResponse,
  type SessionInitialAgentConfig,
  type SessionResetResponse,
} from '@xopcai/gateway-contract';

import type { Message } from '@/features/chat/messages/messages.types';
import type { SessionInfo } from '@/features/chat/chat.types';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { sessionWireToUiMessages } from '@/features/chat/messages/agent-messages';
import { readNewSessionPreferences, rememberAgentModel } from '@/features/chat/session/new-session-preferences';
import { fetchSessionActiveRun } from '@/features/chat/session/resolve-resume-run-id';
import type { Project } from '@/features/projects/api';
import { listSessions, patchSessionAgent, patchSessionProject } from '@/features/sessions/session-api';
import { resetChatReadAloud } from '@/features/voice/read-aloud-store';
import { apiFetch } from '@/lib/fetch';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { apiFetchWithStartupRetry } from '@/lib/gateway-startup-retry';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import { estimateTextLength } from './history-residency';
import { readLocalSessionDraft, saveLocalSessionDraft, draftAgentConfig, rememberSessionTranscript, readPendingSessionCommand, confirmSessionCommand, type LocalSessionDraft } from './local-session-drafts';
import { fetchAgentRuntimeModelsCached, fetchConfiguredModelsCached } from '../api/registry-api';
import { fetchGatewayAgentEffectiveConfig } from '@/features/settings/agents-admin-api';

/** `GET /api/sessions?channel=…` filters on {@link SessionMetadata.sourceChannel}. */
export const WEB_UI_SESSION_SOURCE_CHANNELS = 'webchat';

export class SessionModelRequiredError extends Error {
  constructor() {
    super(messages(useLocaleStore.getState().language).chat.modelRequiredForResources);
    this.name = 'SessionModelRequiredError';
  }
}

export type SessionAgentConfig = {
  localDraft?: boolean;
  thinkingLevel: string;
  configVersion?: number;
  fixedModel?: boolean;
  model: string;
  serviceTier?: string;
  activityDetail: {
    default: 'off' | 'on' | 'stream';
    override: 'off' | 'on' | 'stream' | null;
    effective: 'off' | 'on' | 'stream';
    source: 'session' | 'default';
  };
  effectiveWorkspacePath: string;
  workingDirectoryLocked: boolean;
  workspaceSource: 'execution_environment' | 'project' | 'session_override' | 'agent_default_root' | 'agent_workspace';
  userContextMode: 'enabled' | 'off' | 'temporary';
  interactionMode?: 'default' | 'plan';
};

function parseSessionAgentConfigResponse(raw: unknown): SessionAgentConfig {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid session agent config response');
  }
  const response = raw as { ok?: unknown; payload?: unknown };
  if (response.ok !== true || !response.payload || typeof response.payload !== 'object') {
    throw new Error('Invalid session agent config response');
  }
  const payload = response.payload as Record<string, unknown>;
  const workspaceSource = payload.workspaceSource;
  const rawActivity = payload.activityDetail;
  const activity = rawActivity && typeof rawActivity === 'object'
    ? rawActivity as Record<string, unknown>
    : null;
  const isLevel = (value: unknown): value is 'off' | 'on' | 'stream' =>
    value === 'off' || value === 'on' || value === 'stream';
  if (
    typeof payload.thinkingLevel !== 'string' ||
    typeof payload.model !== 'string' ||
    !activity ||
    !isLevel(activity.default) ||
    (activity.override !== null && !isLevel(activity.override)) ||
    !isLevel(activity.effective) ||
    (activity.source !== 'session' && activity.source !== 'default') ||
    typeof payload.effectiveWorkspacePath !== 'string' ||
    typeof payload.workingDirectoryLocked !== 'boolean' ||
    (payload.userContextMode !== 'enabled' && payload.userContextMode !== 'off' && payload.userContextMode !== 'temporary') ||
    (workspaceSource !== 'execution_environment' &&
      workspaceSource !== 'project' &&
      workspaceSource !== 'session_override' &&
      workspaceSource !== 'agent_default_root' &&
      workspaceSource !== 'agent_workspace')
  ) {
    throw new Error('Invalid session agent config response');
  }
  return {
    thinkingLevel: payload.thinkingLevel,
    configVersion: typeof payload.configVersion === 'number' ? payload.configVersion : undefined,
    fixedModel: payload.fixedModel === true,
    model: payload.model,
    ...(typeof payload.serviceTier === 'string' && payload.serviceTier.trim()
      ? { serviceTier: payload.serviceTier.trim() }
      : {}),
    activityDetail: {
      default: activity.default,
      override: activity.override,
      effective: activity.effective,
      source: activity.source,
    },
    effectiveWorkspacePath: payload.effectiveWorkspacePath,
    workingDirectoryLocked: payload.workingDirectoryLocked,
    userContextMode: payload.userContextMode,
    interactionMode: payload.interactionMode === 'plan' ? 'plan' : 'default',
    workspaceSource,
  };
}

const _agentConfigInflight = new Map<string, Promise<SessionAgentConfig>>();
const _materializationInflight = new Map<string, Promise<void>>();
const PREPARATION_POLL_MS = 1_000;
const PREPARATION_TIMEOUT_MS = 60_000;

function captureScope(): () => void {
  const { baseUrl, conversationId } = useGatewayStore.getState();
  return () => {
    const active = useGatewayStore.getState();
    if (active.baseUrl !== baseUrl || active.conversationId !== conversationId) throw new Error('Active Gateway identity changed');
  };
}

type SessionLoadResult = {
  messages: Message[];
  hasMore: boolean;
  name?: string;
  nextBeforeCursor?: string;
};

const _sessionLoadInflight = new Map<
  string,
  { pending: Promise<SessionLoadResult>; messagesAtRequest?: Message[]; sessionLiveAtRequest?: boolean }
>();
const INITIAL_HISTORY_PAGE_LIMIT = 50;
const INITIAL_HISTORY_MAX_RAW_ROWS = 500;

export type SessionTimelineItem = {
  id: string;
  kind: 'turn' | 'tool' | 'file' | 'command' | 'context' | 'branch' | 'compaction';
  role?: 'user' | 'assistant' | 'system';
  title: string;
  preview?: string;
  timestamp?: number;
  depth: number;
  turn: number;
  displayIndex?: number;
  rowNumber?: number;
  status?: 'running' | 'done' | 'error';
  meta?: { toolName?: string; files?: string[] };
};

const _timelineInflight = new Map<string, Promise<SessionTimelineItem[]>>();

export type ToolCallDetail = {
  toolCallId: string;
  name: string;
  result?: string;
  details?: unknown;
  isError?: boolean;
};

const TOOL_CALL_DETAIL_CACHE_MAX = 200;
const TOOL_DETAIL_CHARACTER_BUDGET = 2_000_000;
const _toolCallDetailCache = new Map<string, { detail: ToolCallDetail; weight: number }>();
let cachedToolCharacters = 0;
const _toolCallDetailInflight = new Map<string, Promise<ToolCallDetail>>();

function toolCallDetailKey(conversationId: string, toolCallId: string): string {
  return `${conversationId}\0${toolCallId}`;
}

export function getCachedToolCallDetail(
  conversationId: string,
  toolCallId: string,
): ToolCallDetail | undefined {
  const key = toolCallDetailKey(conversationId, toolCallId);
  const hit = _toolCallDetailCache.get(key);
  if (!hit) return undefined;
  _toolCallDetailCache.delete(key);
  _toolCallDetailCache.set(key, hit);
  return hit.detail;
}

export function seedToolCallDetailCache(
  conversationId: string,
  detail: ToolCallDetail,
): void {
  const key = toolCallDetailKey(conversationId, detail.toolCallId);
  cachedToolCharacters -= _toolCallDetailCache.get(key)?.weight ?? 0;
  _toolCallDetailCache.delete(key);
  const weight = estimateTextLength(detail, TOOL_DETAIL_CHARACTER_BUDGET);
  if (weight > TOOL_DETAIL_CHARACTER_BUDGET) return;
  _toolCallDetailCache.set(key, { detail, weight });
  cachedToolCharacters += weight;
  while (_toolCallDetailCache.size > TOOL_CALL_DETAIL_CACHE_MAX || cachedToolCharacters > TOOL_DETAIL_CHARACTER_BUDGET) {
    const oldest = _toolCallDetailCache.entries().next().value!;
    cachedToolCharacters -= oldest[1].weight;
    _toolCallDetailCache.delete(oldest[0]);
  }
}

export function clearToolCallDetailCache(): void {
  cachedToolCharacters = 0;
  _toolCallDetailCache.clear();
  _toolCallDetailInflight.clear();
}

async function readErrorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string | { message?: string };
  };
  return typeof body.error === 'string' ? body.error : body.error?.message ?? `HTTP ${res.status}`;
}

const TIMELINE_CACHE_MAX = 8;
const TIMELINE_ITEM_BUDGET = 20_000;

function sessionRequestKey(conversationId: string, taskId?: string): string {
  const gateway = useGatewayStore.getState();
  return JSON.stringify([gateway.baseUrl, gateway.conversationId, conversationId, taskId]);
}

/** Session list + history via REST; auth from `apiFetch` (gateway token store). */
export class SessionManager {
  private readonly timelineCache = new Map<string, { cursor: string; items: SessionTimelineItem[] }>();

  getCachedTimeline(conversationId: string): SessionTimelineItem[] | undefined {
    return this.timelineCache.get(sessionRequestKey(conversationId))?.items;
  }

  async forkSessionAtTurn(
    sourceConversationId: string,
    lastTurnId: string,
  ): Promise<SessionForkAtTurnResponse> {
    const res = await apiFetch(apiUrl(buildSessionForkAtTurnPath(sourceConversationId)), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lastTurnId }),
    });
    if (!res.ok) throw new Error(await readErrorMessage(res));
    return parseSessionForkAtTurnResponse(await res.json());
  }

  async handoffSessionToAgent(
    sourceConversationId: string,
    request: SessionHandoffRequest,
  ): Promise<SessionHandoffResponse> {
    const res = await apiFetch(apiUrl(buildSessionHandoffPath(sourceConversationId)), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!res.ok) throw new Error(await readErrorMessage(res));
    return parseSessionHandoffResponse(await res.json());
  }

  /** All webchat sessions, paginated by source channel. */
  async loadSessions(): Promise<SessionInfo[]> {
    const pageSize = 100;
    const out: SessionInfo[] = [];
    let offset = 0;
    for (let page = 0; page < 100; page++) {
      const data = await listSessions({
        channel: WEB_UI_SESSION_SOURCE_CHANNELS,
        limit: pageSize,
        offset,
      });
      for (const s of data.items) {
        out.push({
          key: s.key,
          agentId: s.agentId,
          transcriptId: s.transcriptId,
          name: s.name,
          updatedAt: s.updatedAt,
          messageCount: s.messageCount,
          sourceChannel: s.sourceChannel,
          sourceChatId: s.sourceChatId,
          projectId: s.projectId,
          customData: s.customData,
          routing: s.routing,
        });
      }
      if (!data.hasMore) break;
      offset += pageSize;
    }
    const sorted = out.sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
    return sorted;
  }

  async loadSessionAgentConfig(conversationId: string): Promise<SessionAgentConfig> {
    const assertScope = captureScope();
    await this.reconcileDraft(conversationId);
    assertScope();
    const draft = await readLocalSessionDraft(conversationId);
    if (draft) {
      if (!draft.submission && !draft.materialization) {
        const agents = await fetchChatAgents().catch(() => undefined);
        assertScope();
        const externalKind = agents?.items.find((item) => item.id === draft.creation.agentId)?.execution;
        if (externalKind) {
          const runtimePayload = await fetchAgentRuntimeModelsCached(draft.creation.agentId).catch(() => undefined);
          assertScope();
          const models = runtimePayload?.models ?? [];
          const existingModel = draft.creation.model.trim();
          const preference = modelPreferenceForAgent(readNewSessionPreferences(), draft.creation.agentId);
          const preferredRef = preference?.modelRef?.trim();
          const selected = (existingModel ? models.find((item) => item.id === existingModel) : undefined)
            ?? (preferredRef ? models.find((item) => item.id === preferredRef) : undefined)
            ?? (runtimePayload?.defaultModel ? models.find((item) => item.id === runtimePayload.defaultModel) : undefined)
            ?? models[0];
          const resolvedModel = selected?.id ?? runtimePayload?.defaultModel ?? externalKind;
          const resolvedThinking = selected?.thinking
            ? chooseModelThinking(
                selected.thinking,
                (draft.creation.thinkingLevel && draft.creation.thinkingLevel !== 'off'
                  ? draft.creation.thinkingLevel
                  : undefined) ?? preference?.thinkingLevel,
                preference?.thinkingByModel?.[resolvedModel],
              )
            : (draft.creation.thinkingLevel || preference?.thinkingLevel || 'medium');
          const latest = await readLocalSessionDraft(conversationId);
          assertScope();
          if (latest && !latest.submission && !latest.materialization) {
            if (latest.creation.model !== resolvedModel || latest.creation.thinkingLevel !== resolvedThinking) {
              latest.creation.model = resolvedModel;
              latest.creation.thinkingLevel = resolvedThinking;
              await saveLocalSessionDraft(latest);
            }
            return draftAgentConfig(latest);
          }
          if (latest) return draftAgentConfig(latest);
        } else {
          const existingModel = draft.creation.model.trim();
          const needsResolution = !existingModel || !existingModel.includes('/');
          if (needsResolution) {
            const models = await fetchConfiguredModelsCached();
            assertScope();
            const existingMatches = existingModel
              ? models.filter((item) => item.id === existingModel || item.id.endsWith(`/${existingModel}`))
              : [];
            const matchedExisting = existingModel
              ? (models.find((item) => item.id === existingModel) ?? (existingMatches.length === 1 ? existingMatches[0] : undefined))
              : undefined;
            if (!matchedExisting) {
              const defaults = await fetchGatewayAgentEffectiveConfig(draft.creation.agentId);
              assertScope();
              const modelRef = defaults.config.models.chat.primary;
              const matches = models.filter((item) => item.id === modelRef || item.id.endsWith(`/${modelRef}`));
              const model = models.find((item) => item.id === modelRef) ?? (matches.length === 1 ? matches[0] : undefined);
              const latest = await readLocalSessionDraft(conversationId);
              assertScope();
              if (
                latest
                && latest.creation.agentId === draft.creation.agentId
                && latest.creation.model.trim() === existingModel
                && !latest.submission
                && !latest.materialization
                && model
              ) {
                latest.creation.model = model.id;
                latest.creation.thinkingLevel = model.thinking?.initialValue ?? 'off';
                await saveLocalSessionDraft(latest);
                if (existingModel) {
                  const pref = modelPreferenceForAgent(readNewSessionPreferences(), latest.creation.agentId);
                  if (pref?.modelRef === existingModel) {
                    rememberAgentModel(latest.creation.agentId, null);
                  }
                }
                return draftAgentConfig(latest);
              }
              if (latest) return draftAgentConfig(latest);
            } else if (matchedExisting.id !== existingModel) {
              const latest = await readLocalSessionDraft(conversationId);
              assertScope();
              if (
                latest
                && latest.creation.agentId === draft.creation.agentId
                && latest.creation.model.trim() === existingModel
                && !latest.submission
                && !latest.materialization
              ) {
                latest.creation.model = matchedExisting.id;
                await saveLocalSessionDraft(latest);
                return draftAgentConfig(latest);
              }
              if (latest) return draftAgentConfig(latest);
            }
          }
        }
      }
      return draftAgentConfig(draft);
    }
    assertScope();
    const configKey = sessionRequestKey(conversationId);
    const existing = _agentConfigInflight.get(configKey);
    if (existing) return existing;

    const pending = (async () => {
      const res = await apiFetch(
        apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/agent-config`),
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const config = parseSessionAgentConfigResponse(await res.json());
      assertScope();
      return config;
    })().finally(() => {
      _agentConfigInflight.delete(configKey);
    });

    _agentConfigInflight.set(configKey, pending);
    return pending;
  }

  async patchSessionAgentConfig(
    conversationId: string,
    patch: {
      thinkingLevel?: string;
      configVersion?: number;
      model?: string | null;
      serviceTier?: string | null;
      workingDirectory?: string;
      userContextMode?: 'enabled' | 'off' | 'temporary';
      interactionMode?: 'default' | 'plan';
      /** When set on a local draft, ignore stale model patches if the draft switched agents while in flight. */
      expectedAgentId?: string;
    },
  ): Promise<SessionAgentConfig> {
    const draft = await readLocalSessionDraft(conversationId);
    if (draft) {
      if (draft.submission || draft.materialization) throw new Error('Resolve the pending creation command before changing its configuration');
      const expectedAgent = patch.expectedAgentId?.trim().toLowerCase();
      if (expectedAgent && draft.creation.agentId.trim().toLowerCase() !== expectedAgent) {
        return draftAgentConfig(draft);
      }
      if (patch.workingDirectory !== undefined) {
        if (draft.creation.projectId) throw new Error('A project controls the working directory');
        const path = patch.workingDirectory.trim();
        if (!path) throw new Error('Working directory is empty');
        draft.creation.workingDirectory = path;
      }
      if (patch.model !== undefined) draft.creation.model = patch.model ?? '';
      if (patch.thinkingLevel !== undefined) draft.creation.thinkingLevel = patch.thinkingLevel;
      if (patch.serviceTier !== undefined) {
        const nextTier = patch.serviceTier?.trim();
        if (nextTier) draft.creation.serviceTier = nextTier;
        else delete draft.creation.serviceTier;
      }
      if (patch.userContextMode !== undefined) draft.creation.temporary = patch.userContextMode === 'temporary';
      await saveLocalSessionDraft(draft);
      return draftAgentConfig(draft);
    }
    const { expectedAgentId: _expectedAgentId, ...serverPatch } = patch;
    const res = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/agent-config`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(serverPatch),
    });
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(j.error ?? `HTTP ${res.status}`);
    }
    return parseSessionAgentConfigResponse(await res.json());
  }

  async updateEmptySessionProject(
    conversationId: string,
    project: Project | null,
  ): Promise<{ kind: 'draft' | 'persisted'; config: SessionAgentConfig; projectId: string | null }> {
    const assertScope = captureScope();
    await this.reconcileDraft(conversationId);
    assertScope();
    const draft = await readLocalSessionDraft(conversationId);
    assertScope();
    const projectId = project?.id?.trim() || null;
    if (draft) {
      if (draft.submission || draft.materialization) {
        throw new Error('Resolve the pending creation command before changing its project');
      }
      draft.creation.projectId = projectId;
      draft.creation.execution = project?.workspaceRoot?.trim() ? { mode: 'local_checkout' } : null;
      if (projectId) {
        delete draft.creation.workingDirectory;
      }
      await saveLocalSessionDraft(draft);
      assertScope();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('session-updated', {
          detail: { key: conversationId, projectId, project },
        }));
      }
      return { kind: 'draft', config: draftAgentConfig(draft), projectId };
    }
    await patchSessionProject(conversationId, projectId, project);
    assertScope();
    const config = await this.loadSessionAgentConfig(conversationId);
    assertScope();
    return { kind: 'persisted', config, projectId };
  }

  async updateEmptySessionAgent(
    conversationId: string,
    agentId: string,
  ): Promise<{ kind: 'draft' | 'persisted'; config: SessionAgentConfig; agentId: string }> {
    const normalizedAgentId = agentId.trim().toLowerCase();
    if (!normalizedAgentId) throw new Error('Agent ID is required');
    const assertScope = captureScope();
    await this.reconcileDraft(conversationId);
    assertScope();
    const draft = await readLocalSessionDraft(conversationId);
    assertScope();
    if (draft) {
      if (draft.submission || draft.materialization) {
        throw new Error('Resolve the pending creation command before changing its agent');
      }
      if (draft.creation.agentId !== normalizedAgentId) {
        const preference = modelPreferenceForAgent(readNewSessionPreferences(), normalizedAgentId);
        const agents = await fetchChatAgents().catch(() => undefined);
        assertScope();
        const isExternal = Boolean(agents?.items.find((item) => item.id === normalizedAgentId)?.execution);
        const preferredModel = preference?.modelRef?.trim() ?? '';
        const usablePreference = isExternal
          ? preferredModel
          : (preferredModel.includes('/') ? preferredModel : '');
        draft.creation.agentId = normalizedAgentId;
        draft.creation.model = usablePreference;
        draft.creation.thinkingLevel = usablePreference ? (preference?.thinkingLevel ?? 'off') : 'off';
        delete draft.creation.serviceTier;
        await saveLocalSessionDraft(draft);
        assertScope();
      }
      const config = await this.loadSessionAgentConfig(conversationId);
      assertScope();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('session-updated', {
          detail: { key: conversationId, agentId: normalizedAgentId },
        }));
      }
      return { kind: 'draft', config, agentId: normalizedAgentId };
    }
    await patchSessionAgent(conversationId, normalizedAgentId);
    assertScope();
    const config = await this.loadSessionAgentConfig(conversationId);
    assertScope();
    return { kind: 'persisted', config, agentId: normalizedAgentId };
  }

  async patchTaskConversationModel(taskId: string, model: string, thinkingLevel?: string, configVersion?: number): Promise<SessionAgentConfig> {
    const res = await apiFetch(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/conversation/config`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, thinkingLevel, configVersion }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(json.error ?? `HTTP ${res.status}`);
    }
    return parseSessionAgentConfigResponse(await res.json());
  }

  /** Gateway read-only active webchat run (`GET /api/sessions/:key/run`). */
  fetchSessionActiveRun(conversationId: string) {
    return fetchSessionActiveRun(conversationId);
  }

  async loadToolCallDetail(
    conversationId: string,
    toolCallId: string,
    signal?: AbortSignal,
  ): Promise<ToolCallDetail> {
    signal?.throwIfAborted();
    const cached = getCachedToolCallDetail(conversationId, toolCallId);
    if (cached) return cached;

    const key = toolCallDetailKey(conversationId, toolCallId);
    let pending = _toolCallDetailInflight.get(key);
    if (!pending) {
      pending = (async () => {
        const res = await apiFetch(
          apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/tool-calls/${encodeURIComponent(toolCallId)}`),
        );
        if (!res.ok) throw new Error(await readErrorMessage(res));
        const json = (await res.json()) as Record<string, unknown>;
        const raw =
          json && typeof json === 'object' && 'payload' in json && json.payload && typeof json.payload === 'object'
            ? (json.payload as Record<string, unknown>)
            : json;
        const detail: ToolCallDetail = {
          toolCallId: typeof raw.toolCallId === 'string' ? raw.toolCallId : toolCallId,
          name: typeof raw.name === 'string' ? raw.name : 'tool',
          ...(typeof raw.result === 'string' ? { result: raw.result } : {}),
          ...(raw.details !== undefined ? { details: raw.details } : {}),
          ...(typeof raw.isError === 'boolean' ? { isError: raw.isError } : {}),
        };
        seedToolCallDetailCache(conversationId, detail);
        return detail;
      })().finally(() => {
        if (_toolCallDetailInflight.get(key) === pending) {
          _toolCallDetailInflight.delete(key);
        }
      });
      _toolCallDetailInflight.set(key, pending);
    }

    if (!signal) return pending;
    return new Promise<ToolCallDetail>((resolve, reject) => {
      const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      pending.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  async loadSession(
    conversationId: string,
    offset = 0,
    beforeCursor?: string | null,
    taskId?: string,
    messagesAtRequest?: Message[],
    options?: { sessionLiveAtRequest?: boolean },
  ): Promise<SessionLoadResult> {
    const assertScope = captureScope();
    if (!taskId) await this.reconcileDraft(conversationId);
    if (!taskId && await readLocalSessionDraft(conversationId)) return { messages: [], hasMore: false };
    assertScope();
    const dedupeKey = `${sessionRequestKey(conversationId, taskId)}\0${offset}\0${beforeCursor ?? ''}`;
    const existing = _sessionLoadInflight.get(dedupeKey);
    // A completion refresh must not share a request begun against an older local transcript
    // or while the run was still live, while an initial prefetch (undefined) and a newly
    // marked loading slice ([]) share the same idle empty base.
    const sameMessageBase = existing !== undefined && (
      existing.messagesAtRequest === messagesAtRequest
      || (!existing.messagesAtRequest?.length && !messagesAtRequest?.length)
    );
    const sameLivePhase = existing !== undefined
      && existing.sessionLiveAtRequest === options?.sessionLiveAtRequest;
    if (existing && sameMessageBase && sameLivePhase) return existing.pending;

    const pending = (async () => {
      const loadPage = async (pageOffset: number, pageBeforeCursor?: string | null) => {
        const res = await apiFetchWithStartupRetry(
          apiUrl(taskId
            ? `/api/tasks/${encodeURIComponent(taskId)}/conversation/history?${new URLSearchParams({
                limit: String(INITIAL_HISTORY_PAGE_LIMIT),
                ...(pageBeforeCursor ? { before: pageBeforeCursor } : { offset: String(pageOffset) }),
              }).toString()}`
            : buildSessionHistoryPath(conversationId, {
                limit: INITIAL_HISTORY_PAGE_LIMIT,
                before: pageBeforeCursor,
                offset: pageBeforeCursor ? undefined : pageOffset,
                ...(pageOffset === 0 && !pageBeforeCursor ? { alignTail: 'user' as const } : {}),
              })),
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        const page = await res.json();
        assertScope();
        return parseSessionMessagePage(page);
      };

      let data = await loadPage(offset, beforeCursor);
      assertScope();
      // Older pages cannot establish a new transcript identity. A late page
      // must not overwrite a reset, or block scrolling on an IndexedDB write.
      if (!offset && !beforeCursor && data.session.transcriptId) {
        // Enqueue the identity write before publishing the page. Reads on the
        // same object store are serialized behind it by IndexedDB.
        void rememberSessionTranscript(conversationId, data.session.transcriptId).catch(() => undefined);
      }
      let raw = data.session.messages;
      let messages = sessionWireToUiMessages(raw);
      let hasMore = data.pagination.hasMore;
      let nextBeforeCursor = data.pagination.nextBeforeCursor;
      const loadedName =
        typeof data.session.name === 'string' && data.session.name.trim()
          ? data.session.name.trim()
          : undefined;
      // The history endpoint pages raw transcript rows, while the UI merges many assistant/tool
      // rows into one visible turn. With `alignTail=user`, the Gateway usually aligns the initial
      // tail in a single SQLite query. Keep a bounded fallback for >250-row tool bursts, invisible
      // diagnostic pages, and sparse user-only tails without scanning entire userless sessions.
      while (
        hasMore &&
        nextBeforeCursor &&
        (messages.length === 0 || (
          offset === 0 &&
          !beforeCursor &&
          (
            (messages[0]?.role === 'assistant' && raw.length < INITIAL_HISTORY_MAX_RAW_ROWS)
            || (messages.length < INITIAL_HISTORY_PAGE_LIMIT && !messages.some(message => message.role === 'assistant'))
          )
        ))
      ) {
        const previousCursor = nextBeforeCursor;
        data = await loadPage(0, previousCursor);
        if (data.pagination.hasMore && (!data.pagination.nextBeforeCursor
          || Number(data.pagination.nextBeforeCursor) >= Number(previousCursor))) {
          throw new Error('History pagination did not advance');
        }
        const olderRaw = data.session.messages;
        raw = [...olderRaw, ...raw];
        messages = sessionWireToUiMessages(raw);
        hasMore = data.pagination.hasMore;
        nextBeforeCursor = data.pagination.nextBeforeCursor;
      }

      return {
        messages,
        hasMore,
        name: loadedName,
        nextBeforeCursor,
      };
    })().finally(() => {
      if (_sessionLoadInflight.get(dedupeKey)?.pending === pending) _sessionLoadInflight.delete(dedupeKey);
    });

    _sessionLoadInflight.set(dedupeKey, {
      pending,
      messagesAtRequest,
      sessionLiveAtRequest: options?.sessionLiveAtRequest,
    });
    return pending;
  }

  async loadTimeline(conversationId: string, taskId?: string): Promise<SessionTimelineItem[]> {
    const assertScope = captureScope();
    if (!taskId) {
      await this.reconcileDraft(conversationId);
      if (await readLocalSessionDraft(conversationId)) return [];
    }
    assertScope();
    const timelineKey = sessionRequestKey(conversationId, taskId);
    const previous = !taskId ? this.timelineCache.get(timelineKey) : undefined;
    const params = new URLSearchParams({ sync: '1' });
    if (previous) params.set('since', previous.cursor);
    const cacheKey = timelineKey + '?' + params;
    const existing = _timelineInflight.get(cacheKey);
    if (existing) return existing;

    const pending = (async () => {
      const res = await apiFetchWithStartupRetry(
        apiUrl(taskId
          ? `/api/tasks/${encodeURIComponent(taskId)}/conversation/timeline`
          : `/api/sessions/${encodeURIComponent(conversationId)}/timeline?${params}`),
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      const data = (await res.json()) as {
        ok: true;
        items: SessionTimelineItem[];
        append?: boolean;
        cursor?: string;
      };
      assertScope();
      if (data.ok !== true || !Array.isArray(data.items)) {
        throw new Error('Invalid session timeline response');
      }
      if (data.append && !previous) throw new Error('Missing timeline base');
      const items = data.append && previous
        ? data.items.length ? previous.items.concat(data.items) : previous.items
        : data.items;
      if (!taskId) {
        this.timelineCache.delete(timelineKey);
        if (data.cursor && items.length <= TIMELINE_ITEM_BUDGET) {
          this.timelineCache.set(timelineKey, { cursor: data.cursor, items });
          let count = 0;
          for (const entry of this.timelineCache.values()) count += entry.items.length;
          for (const [id, entry] of this.timelineCache) {
            if (this.timelineCache.size <= TIMELINE_CACHE_MAX && count <= TIMELINE_ITEM_BUDGET) break;
            this.timelineCache.delete(id);
            count -= entry.items.length;
          }
        }
      }
      return items;
    })().finally(() => {
      _timelineInflight.delete(cacheKey);
    });

    _timelineInflight.set(cacheKey, pending);
    return pending;
  }

  async createSession(options?: {
    agentId?: string;
    projectId?: string | null;
    temporary?: boolean;
    agentSetup?: true;
    agentSetupLanguage?: SessionCreation['agentSetupLanguage'];
    initialAgentConfig?: SessionInitialAgentConfig;
    executionMode?: LocalSessionOptions['executionMode'];
  }): Promise<SessionInfo> {
    const mark = beginJourney('new_session');
    const conversationId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const creation = {
      agentId: options?.agentId?.trim().toLowerCase() || 'main',
      projectId: options?.projectId?.trim() || null,
      execution: options?.executionMode ? { mode: options.executionMode } : null,
      temporary: options?.temporary === true,
      ...(options?.agentSetup ? { agentSetup: true as const, agentSetupLanguage: options.agentSetupLanguage } : {}),
      model: options?.initialAgentConfig?.model ?? '',
      thinkingLevel: options?.initialAgentConfig?.thinkingLevel ?? 'off',
      ...(options?.initialAgentConfig?.serviceTier?.trim()
        ? { serviceTier: options.initialAgentConfig.serviceTier.trim() }
        : {}),
    };
    await saveLocalSessionDraft({ conversationId, creation, createdAt });
    mark('draft_saved');
    return { key: conversationId, agentId: creation.agentId, projectId: creation.projectId ?? undefined,
      messageCount: 0, updatedAt: createdAt, sourceChannel: 'webchat' };
  }

  async resetSession(conversationId: string): Promise<SessionResetResponse> {
    const key = conversationId.trim();
    if (!key) throw new Error('Session key is required');
    const res = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(key)}/reset`), {
      method: 'POST',
    });
    if (!res.ok) throw new Error(await readErrorMessage(res));
    const result = parseSessionResetResponse(await res.json());
    if (!result.transcriptId) throw new Error('Reset response is missing transcript identity');
    resetChatReadAloud(key);
    await rememberSessionTranscript(conversationId, result.transcriptId);
    return result;
  }

  private readonly draftReconciliations = new Map<string, Promise<void>>();

  reconcileDraft(conversationId: string): Promise<void> {
    const scope = useGatewayStore.getState();
    const key = JSON.stringify([scope.baseUrl, scope.conversationId, conversationId]);
    const existing = this.draftReconciliations.get(key);
    if (existing) return existing;
    const pending = this.reconcileDraftOnce(conversationId).finally(() => {
      if (this.draftReconciliations.get(key) === pending) this.draftReconciliations.delete(key);
    });
    this.draftReconciliations.set(key, pending);
    return pending;
  }

  private async reconcileDraftOnce(conversationId: string): Promise<void> {
    const assertScope = captureScope();
    const draft = await readLocalSessionDraft(conversationId);
    assertScope();
    const pending = await readPendingSessionCommand(conversationId);
    assertScope();
    // Hydration must not forget an append while its composer still awaits acceptance.
    if (pending?.kind === 'append' && !draft) return;
    const clientMessageId = pending?.clientMessageId ?? draft?.submission?.clientMessageId ?? draft?.materialization?.commandId;
    if (!clientMessageId) return;
    const response = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/input-receipts/${encodeURIComponent(clientMessageId)}`));
    if (response.status === 404) return;
    if (!response.ok) throw new Error(await readErrorMessage(response));
    const result = await response.json() as { payload: { receipt: { conversationId: string; clientMessageId: string; transcriptId: string; lifecycle: string }; session: { transcriptId: string } } };
    assertScope();
    if (result.payload.receipt.conversationId !== conversationId || result.payload.receipt.clientMessageId !== clientMessageId || !result.payload.session.transcriptId) throw new Error('Invalid input receipt');
    if (draft?.materialization) {
      const latest = await readLocalSessionDraft(conversationId);
      assertScope();
      if (latest?.materialization?.commandId !== clientMessageId) return;
    }
    await confirmSessionCommand(conversationId, result.payload.session.transcriptId);
  }

  /** Recover creation before appending input; environment preparation can finish later. */
  async confirmPendingMaterialization(conversationId: string, signal?: AbortSignal): Promise<void> {
    const assertScope = captureScope();
    await this.reconcileDraft(conversationId);
    signal?.throwIfAborted();
    assertScope();
    const draft = await readLocalSessionDraft(conversationId);
    assertScope();
    if (draft?.materialization) await this.submitMaterialization(draft, signal);
  }

  materialize(conversationId: string, purpose: 'voice' | 'session_resources' | 'embedded_browser'): Promise<void> {
    const key = JSON.stringify([useGatewayStore.getState().conversationId, conversationId]);
    const existing = _materializationInflight.get(key);
    if (existing) return existing;
    const pending = this.prepareResources(conversationId, purpose).finally(() => {
      if (_materializationInflight.get(key) === pending) _materializationInflight.delete(key);
    });
    _materializationInflight.set(key, pending);
    return pending;
  }

  private async prepareResources(conversationId: string, purpose: 'voice' | 'session_resources' | 'embedded_browser'): Promise<void> {
    const assertScope = captureScope();
    const lifecycle = await this.materializeDraft(conversationId, purpose);
    assertScope();
    if (lifecycle === 'ready') return;

    // A persisted conversation can still be preparing, including when the draft was already removed.
    const path = `/api/sessions/${encodeURIComponent(conversationId)}/input-state`;
    const signal = AbortSignal.timeout(PREPARATION_TIMEOUT_MS);
    const copy = messages(useLocaleStore.getState().language).chat;
    try {
      for (;;) {
        signal.throwIfAborted();
        assertScope();
        const response = await apiFetch(apiUrl(path), { signal });
        if (!response.ok) throw new Error(await readErrorMessage(response));
        const { payload } = await response.json() as { payload: { preparation?: unknown } };
        assertScope();
        const preparation = payload.preparation == null ? null : sessionPreparationViewSchema.parse(payload.preparation);
        if (!preparation || preparation.state === 'ready') return;
        if (preparation.state === 'preparation_failed') {
          throw new Error(preparation.lastError || copy.resourcePreparationFailed);
        }
        await new Promise<void>(resolve => setTimeout(resolve, PREPARATION_POLL_MS));
      }
    } catch (error) {
      if (signal.aborted) throw new Error(copy.resourcePreparationTimeout);
      throw error;
    }
  }

  private async materializeDraft(conversationId: string, purpose: 'voice' | 'session_resources' | 'embedded_browser'): Promise<string | undefined> {
    const assertScope = captureScope();
    const existing = await readLocalSessionDraft(conversationId);
    assertScope();
    if (!existing) return;
    await this.loadSessionAgentConfig(conversationId);
    assertScope();
    const draft = await readLocalSessionDraft(conversationId);
    assertScope();
    if (!draft) return;
    if (draft.submission) throw new Error('The first input is awaiting confirmation');
    if (!draft.creation.model.trim()) throw new SessionModelRequiredError();
    draft.materialization ??= { commandId: crypto.randomUUID(), purpose };
    await saveLocalSessionDraft(draft);
    assertScope();
    return this.submitMaterialization(draft);
  }

  private async submitMaterialization(draft: LocalSessionDraft, signal?: AbortSignal): Promise<string> {
    const assertScope = captureScope();
    const conversationId = draft.conversationId;
    if (!draft.materialization) throw new Error('Missing materialization command');
    const response = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/materialize`), {
      method: 'POST', body: JSON.stringify({ ...draft.materialization, creation: draft.creation }), signal,
    });
    if (!response.ok) throw new Error(await readErrorMessage(response));
    const result = await response.json() as { payload: { receipt: { conversationId: string; clientMessageId: string; transcriptId: string; lifecycle: string } } };
    signal?.throwIfAborted();
    assertScope();
    if (result.payload.receipt.conversationId !== conversationId || result.payload.receipt.clientMessageId !== draft.materialization.commandId) throw new Error('Invalid materialization receipt');
    const latest = await readLocalSessionDraft(conversationId);
    assertScope();
    if (latest?.materialization?.commandId === draft.materialization.commandId) {
      await confirmSessionCommand(conversationId, result.payload.receipt.transcriptId);
    }
    return result.payload.receipt.lifecycle;
  }

  /** Lightweight name read after auto-title (matches `ui` SessionManager). */
  async fetchSessionName(conversationId: string): Promise<string | undefined> {
    const res = await apiFetchWithStartupRetry(
      apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}?offset=0&limit=1`),
    );
    if (!res.ok) return undefined;
    const data = (await res.json()) as { session?: { name?: string } };
    const n = data.session?.name;
    return typeof n === 'string' && n.trim() ? n.trim() : undefined;
  }

  updateUrl(conversationId: string): void {
    const newHash = `#/chat/${encodeURIComponent(conversationId)}`;
    if (location.hash !== newHash) {
      const s = window.history.state;
      const next =
        s && typeof s === 'object' && !Array.isArray(s) ? { ...(s as Record<string, unknown>) } : s;
      history.replaceState(next, '', newHash);
    }
  }

  parseSessionFromHash(): string | null {
    const hash = location.hash.slice(1);
    const m = hash.match(/^\/chat\/(.+)$/) || hash.match(/^chat\/(.+)$/);
    const key = m ? decodeURIComponent(m[1]) : null;
    return key && key !== 'new' ? key : null;
  }

  /** Delete one user turn (user + assistant/tool rows) or a raw LLM index range. */
  async deleteMessages(
    conversationId: string,
    opts: { userRoundIndex: number } | { steerId: string },
  ): Promise<void> {
    const res = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/messages`), {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(json.error ?? `HTTP ${res.status}`);
    }
  }
}
