import { createHash, randomUUID } from 'node:crypto';

import type { Config } from '../config/schema.js';
import { resolveEffectiveAgentProfile } from '../config/agent-profile.js';
import { isLocalModelBaseUrl } from '../providers/model-call.js';
import { resolveModel } from '../providers/index.js';
import { ActivityService } from '../activity/service.js';
import type { ProjectService } from '../projects/project-service.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { resolveConversationId } from '../routing/session-key.js';
import { getDefaultAgentId } from '../routing/resolve-route.js';
import type { SessionIndex } from '../session/manager.js';
import {
  ensureSessionRecord,
  patchSessionMetadata,
  type SessionMetadataSeed,
} from '../storage/sqlite/index.js';
import { afterSqliteCommit, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { createCollaborationRule, listCollaborationRules } from '../storage/sqlite/collaboration-rule-repository.js';
import { createContextEvidence } from '../storage/sqlite/context-evidence-repository.js';
import { writeKnowledgeItem } from '../knowledge-memory/index.js';
import {
  createPriorityWindow,
  createUserGoal,
  getAssertionSlot,
  getUserAssertion,
  getUserProfileSnapshot,
  linkAssertionEvidence,
  reconcileAssertion,
  setAssertionStatus,
  type PersonalDomain,
  type UserAssertion,
  type UserModelScope,
} from '../user-model/index.js';
import { getUnderstandingSourceDefinition } from '../user-context/sources/catalog.js';
import {
  collectTier1Sources,
  previewTier1Sources,
} from '../user-context/sources/collectors/index.js';
import {
  createUnderstandingSourceRun,
  getUnderstandingSourceRun,
  getUnderstandingSourceGrant,
  upsertUnderstandingSourceGrant,
  updateUnderstandingSourceRun,
  updateUnderstandingSourceGrantCheckpoint,
  updateUnderstandingSourceGrantPolicies,
} from '../user-context/sources/repository.js';
import { allowsRemoteSourceProcessing } from '../user-context/sources/processing-policy.js';
import type { UnderstandingSourceCategory, UnderstandingSourceItem } from '../user-context/sources/types.js';
import {
  isLocalUnderstandingSourceId,
  isTier1LocalSourceId,
  localSourceInstanceId,
  type Tier1LocalUnderstandingSourceId,
} from '../user-context/sources/local-source-contract.js';
import { createLogger } from '../utils/logger.js';

import { analyzeUnderstandingSources, analyzeWorkContext, workDiscoveryResultMarkdown } from './analyzer.js';
import { resolveWorkDiscoveryModelRef } from './model-target.js';
import { discoverRecentDocumentClues, discoverWorkCandidates } from './candidate-discovery.js';
import { workDiscoveryFingerprintsEqual } from './incremental.js';
import {
  findActiveWorkDiscoverySourceRefresh,
  recordWorkDiscoverySourceRefresh,
  updateWorkDiscoverySourceRefreshForRun,
} from './incremental-repository.js';
import {
  appendWorkUnderstandingEvidence,
  getWorkUnderstandingInvestigationForRun,
  listWorkUnderstandingEvidence,
} from './investigation-repository.js';
import { investigateWorkContext } from './investigator.js';
import { persistWorkThreadsFromDiscovery } from './thread-service.js';
import { saveProjectUnderstandingOverview } from './project-understanding.js';
import {
  createWorkDiscoveryRun,
  getWorkDiscoveryOnboardingState,
  getWorkDiscoveryRun,
  getWorkDiscoveryRunByIdempotencyKey,
  getProjectUnderstandingRun,
  listPendingProjectUnderstandingRuns,
  setWorkDiscoveryFeedback,
  setWorkDiscoveryOnboardingState,
  updateWorkDiscoveryRun,
} from './repository.js';
import {
  getWorkDiscoveryDirectorySource,
  listWorkDiscoveryDirectorySources,
  revokeWorkDiscoveryDirectorySource,
  upsertWorkDiscoveryDirectorySource,
} from './source-repository.js';
import {
  probeWorkDiscoveryRoot,
  previewWorkDiscoveryRoot,
  summarizeWorkContextSnapshot,
  WORK_DISCOVERY_SCAN_POLICY_VERSION,
} from './probe.js';
import type {
  DeepUnderstandingConfirmationInput,
  DeepUnderstandingPhase,
  DeepUnderstandingResult,
  DeepUnderstandingRun,
  DeepUnderstandingSourceProgress,
  WorkDiscoveryErrorCode,
  WorkDiscoveryCandidate,
  WorkDiscoveryOnboardingState,
  WorkDiscoveryProfileCandidate,
  WorkDiscoveryRecognitionDecision,
  WorkDiscoveryRun,
  WorkDiscoverySource,
  WritingStyleCandidate,
} from './types.js';

const log = createLogger('WorkDiscovery');
const MAX_UNDERSTANDING_ITEMS = 180;
const MAX_UNDERSTANDING_INPUT_ITEMS = 1_200;
const MAX_UNDERSTANDING_ITEM_CHARS = 12_000;
const MAX_UNDERSTANDING_TOTAL_CHARS = 300_000;
const PII_PATTERN = /(?:\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:sk|pk|ghp|gho|xoxb|xoxp|AKIA)[A-Za-z0-9_-]{12,}\b|\+?\d[\d\s()-]{9,}\d)/i;

export type ModelProcessingPolicy = 'local_only' | 'remote_allowed';

function modelProcessingTarget(config: Config): { provider: string; remoteModel: boolean } {
  const modelRef = resolveWorkDiscoveryModelRef(config);
  if (!modelRef) throw new Error('No default model configured');
  const model = resolveModel(modelRef);
  return { provider: model.provider, remoteModel: !isLocalModelBaseUrl(model.baseUrl) };
}

function fairTextBudgets(lengths: number[], budget: number): number[] {
  const allocations = lengths.map(() => 0);
  let remaining = budget;
  let active = lengths.map((length, index) => ({ length, index })).filter((item) => item.length > 0);
  while (remaining > 0 && active.length > 0) {
    const share = Math.max(1, Math.floor(remaining / active.length));
    const next: typeof active = [];
    for (const item of active) {
      const needed = item.length - allocations[item.index]!;
      const granted = Math.min(needed, share, remaining);
      allocations[item.index] = allocations[item.index]! + granted;
      remaining -= granted;
      if (allocations[item.index]! < item.length) next.push(item);
      if (remaining === 0) break;
    }
    active = next;
  }
  return allocations;
}

/** Sanitize and round-robin local sources so one verbose source cannot starve the rest. */
export function normalizeUnderstandingSourceItems(rawItems: unknown[]): UnderstandingSourceItem[] {
  const itemTypes = new Set<UnderstandingSourceItem['type']>([
    'document', 'calendar_event', 'task', 'note', 'mail', 'message', 'code_activity', 'bookmark',
  ]);
  const ownerAttributions = new Set<UnderstandingSourceItem['ownerAttribution']>(['user', 'other', 'shared', 'unknown']);
  const sensitivities = new Set<UnderstandingSourceItem['sensitivity']>(['normal', 'personal', 'secret', 'regulated']);
  const sanitized = rawItems.slice(0, MAX_UNDERSTANDING_INPUT_ITEMS).flatMap((value): UnderstandingSourceItem[] => {
    if (!value || typeof value !== 'object') return [];
    const raw = value as Record<string, unknown>;
    const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 500) : '';
    const sourceId = typeof raw.sourceId === 'string' ? raw.sourceId.trim().slice(0, 200) : '';
    const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 300) : '';
    const type = typeof raw.type === 'string' && itemTypes.has(raw.type as UnderstandingSourceItem['type'])
      ? raw.type as UnderstandingSourceItem['type'] : null;
    const evidenceRef = typeof raw.evidenceRef === 'string' ? raw.evidenceRef.trim().slice(0, 1_000) : '';
    const ownerAttribution = typeof raw.ownerAttribution === 'string'
      && ownerAttributions.has(raw.ownerAttribution as UnderstandingSourceItem['ownerAttribution'])
      ? raw.ownerAttribution as UnderstandingSourceItem['ownerAttribution'] : 'unknown';
    const sensitivity = typeof raw.sensitivity === 'string'
      && sensitivities.has(raw.sensitivity as UnderstandingSourceItem['sensitivity'])
      ? raw.sensitivity as UnderstandingSourceItem['sensitivity'] : 'personal';
    if (!id || !isLocalUnderstandingSourceId(sourceId) || !title || !type
      || !evidenceRef.startsWith(`${sourceId}://`)
      || sensitivity === 'secret' || sensitivity === 'regulated') return [];
    const timestamp = (key: string) => {
      const candidate = raw[key];
      return typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : undefined;
    };
    const resourceUri = (() => {
      if (typeof raw.resourceUri !== 'string') return undefined;
      try {
        const url = new URL(raw.resourceUri.trim());
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
          || url.search || url.hash || (url.pathname && url.pathname !== '/')) return undefined;
        return url.origin.slice(0, 1_000);
      } catch {
        return undefined;
      }
    })();
    const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, MAX_UNDERSTANDING_ITEM_CHARS) : '';
    return [{
      id, sourceId, type, title, ownerAttribution, sensitivity, evidenceRef,
      ...(text ? { text } : {}),
      ...(typeof raw.group === 'string' && raw.group.trim() ? { group: raw.group.trim().slice(0, 200) } : {}),
      ...(resourceUri ? { resourceUri } : {}),
      ...(timestamp('occurredAt') != null ? { occurredAt: timestamp('occurredAt') } : {}),
      ...(timestamp('modifiedAt') != null ? { modifiedAt: timestamp('modifiedAt') } : {}),
      ...(timestamp('startsAt') != null ? { startsAt: timestamp('startsAt') } : {}),
      ...(timestamp('endsAt') != null ? { endsAt: timestamp('endsAt') } : {}),
    }];
  });
  const bySource = new Map<string, UnderstandingSourceItem[]>();
  for (const item of sanitized) bySource.set(item.sourceId, [...(bySource.get(item.sourceId) ?? []), item]);
  const selected: UnderstandingSourceItem[] = [];
  let round = 0;
  while (selected.length < MAX_UNDERSTANDING_ITEMS) {
    let added = false;
    for (const sourceItems of bySource.values()) {
      const item = sourceItems[round];
      if (!item) continue;
      selected.push(item);
      added = true;
      if (selected.length === MAX_UNDERSTANDING_ITEMS) break;
    }
    if (!added) break;
    round += 1;
  }
  const budgets = fairTextBudgets(selected.map((item) => item.text?.length ?? 0), MAX_UNDERSTANDING_TOTAL_CHARS);
  return selected.map((item, index) => {
    const text = item.text?.slice(0, budgets[index]);
    return { ...item, ...(text ? { text } : { text: undefined }) };
  });
}
function defaultDomainForCategory(category: WorkDiscoveryProfileCandidate['category']): PersonalDomain {
  switch (category) {
    case 'role':
    case 'responsibility':
      return 'identity';
    case 'capability':
      return 'capabilities';
    case 'preference':
    case 'communication':
    case 'boundary':
      return 'preferences';
    case 'routine':
      return 'behavior';
    case 'relationship':
      return 'relationships';
  }
}

function containsSensitivePii(value: string): boolean {
  return PII_PATTERN.test(value);
}

type PersistedSourceEvidenceRef = {
  sourceId: string;
  grantId?: string;
  sourceRunId?: string;
  sourceInstanceId: string;
};

function persistUnderstandingCandidate(
  candidate: WorkDiscoveryProfileCandidate,
  scope: UserModelScope,
  sourceRef: string,
  sourceEntries: PersistedSourceEvidenceRef[] = [],
): UserAssertion | undefined {
  const observedAt = Date.now();
  const excerpt = candidate.evidence.join(' · ').slice(0, 600);
  const confidence = candidate.confidence === 'high' ? 0.9 : candidate.confidence === 'medium' ? 0.72 : 0.58;
  const primarySource = sourceEntries[0];
  const primaryEvidence = primarySource
    ? createContextEvidence({
      sourceType: 'runtime',
      sourceInstanceId: primarySource.sourceInstanceId,
      sourceRef: primarySource.grantId
        ? `understanding-source-grant:${primarySource.grantId}:${candidate.id}`
        : `${primarySource.sourceId}:${candidate.id}`,
      ...(primarySource.sourceRunId ? { sourceRunId: primarySource.sourceRunId } : {}),
      redactedExcerpt: excerpt,
      trustLevel: 'trusted',
      observedAt,
    })
    : createContextEvidence({
      sourceType: 'runtime',
      sourceRef: `${sourceRef}:${candidate.id}`,
      redactedExcerpt: excerpt,
      trustLevel: 'trusted',
      observedAt,
    });
  const assertion = reconcileAssertion({
    subject: { type: 'user', id: 'self' },
    predicate: `${candidate.category}.${candidate.factKey}`,
    cardinality: 'single',
    scope,
    kind: candidate.category === 'role' ? 'identity'
      : candidate.category === 'responsibility' || candidate.category === 'boundary' ? 'derived_insight'
        : candidate.category === 'communication' ? 'preference'
          : candidate.category,
    domain: candidate.domain ?? defaultDomainForCategory(candidate.category),
    value: candidate.statement,
    normalizedValue: candidate.statement.toLocaleLowerCase(),
    statement: candidate.statement,
    authority: 'system_inferred',
    confidence,
    inferredImportance: candidate.confidence === 'high' ? 0.7 : 0.55,
    consequence: candidate.category === 'boundary' ? 'critical' : 'low',
    actionability: 0.55,
    volatility: candidate.category === 'routine' || candidate.category === 'communication' ? 'slow' : 'stable',
    sensitivity: candidate.category === 'relationship' ? 'personal' : 'normal',
    disclosurePolicy: 'referenceable',
    observedAt,
    createdBy: 'runtime',
    evidenceId: primaryEvidence.id,
    evidenceConfidence: confidence,
  }).assertion;
  if (!assertion) return undefined;
  for (const extraSource of sourceEntries.slice(1)) {
    const evidence = createContextEvidence({
      sourceType: 'runtime',
      sourceInstanceId: extraSource.sourceInstanceId,
      sourceRef: extraSource.grantId
        ? `understanding-source-grant:${extraSource.grantId}:${candidate.id}`
        : `${extraSource.sourceId}:${candidate.id}`,
      ...(extraSource.sourceRunId ? { sourceRunId: extraSource.sourceRunId } : {}),
      redactedExcerpt: excerpt,
      trustLevel: 'trusted',
      observedAt,
    });
    linkAssertionEvidence(assertion.id, evidence.id, 'supports', confidence, observedAt);
  }
  return assertion;
}

function persistWritingStyleCandidate(
  candidate: WritingStyleCandidate,
  scope: UserModelScope,
  sourceEntries: PersistedSourceEvidenceRef[],
): UserAssertion | undefined {
  const observedAt = Date.now();
  const excerpt = candidate.evidence.join(' · ').slice(0, 600);
  const confidence = candidate.confidence === 'high' ? 0.9 : candidate.confidence === 'medium' ? 0.75 : 0.6;
  const primarySource = sourceEntries[0];
  const primaryEvidence = primarySource
    ? createContextEvidence({
      sourceType: 'runtime',
      sourceInstanceId: primarySource.sourceInstanceId,
      sourceRef: primarySource.grantId
        ? `understanding-source-grant:${primarySource.grantId}:${candidate.id}`
        : `${primarySource.sourceId}:${candidate.id}`,
      ...(primarySource.sourceRunId ? { sourceRunId: primarySource.sourceRunId } : {}),
      redactedExcerpt: excerpt,
      trustLevel: 'trusted',
      observedAt,
    })
    : undefined;
  const assertion = reconcileAssertion({
    subject: { type: 'user', id: 'self' },
    predicate: `preference.writing.${candidate.dimension}`,
    cardinality: 'single',
    scope,
    kind: 'preference',
    domain: 'preferences',
    value: candidate.statement,
    normalizedValue: candidate.statement.toLocaleLowerCase(),
    statement: candidate.statement,
    authority: 'system_inferred',
    confidence,
    inferredImportance: 0.75,
    consequence: 'low',
    actionability: 0.8,
    volatility: 'slow',
    sensitivity: 'normal',
    disclosurePolicy: 'referenceable',
    applicability: { operation: ['response'] },
    observedAt,
    createdBy: 'runtime',
    ...(primaryEvidence ? { evidenceId: primaryEvidence.id, evidenceConfidence: confidence } : {}),
  }).assertion;
  if (!assertion) return undefined;
  for (const extraSource of sourceEntries.slice(1)) {
    const evidence = createContextEvidence({
      sourceType: 'runtime',
      sourceInstanceId: extraSource.sourceInstanceId,
      sourceRef: extraSource.grantId
        ? `understanding-source-grant:${extraSource.grantId}:${candidate.id}`
        : `${extraSource.sourceId}:${candidate.id}`,
      ...(extraSource.sourceRunId ? { sourceRunId: extraSource.sourceRunId } : {}),
      redactedExcerpt: excerpt,
      trustLevel: 'trusted',
      observedAt,
    });
    linkAssertionEvidence(assertion.id, evidence.id, 'supports', confidence, observedAt);
  }
  return assertion;
}

function persistWorkKnowledge(input: {
  canonicalKey: string;
  title: string;
  summary: string;
  horizon: 'current' | 'ongoing' | 'long_term';
  confidence: number;
  scope: UserModelScope;
  evidenceRefs: string[];
  sourceIds?: string[];
  kind?: 'work_thread' | 'project_fact' | 'workspace_fact';
}) {
  const now = Date.now();
  return writeKnowledgeItem({
    kind: input.kind ?? 'work_thread',
    scope: input.scope,
    content: `${input.title}: ${input.summary}`,
    canonicalKey: input.canonicalKey,
    confidence: input.confidence,
    importance: input.horizon === 'current' ? 0.75 : input.horizon === 'ongoing' ? 0.55 : 0.4,
    reviewAt: now + (input.horizon === 'current' ? 7 : 30) * 86_400_000,
    originClass: 'system',
    source: {
      evidenceRefs: input.evidenceRefs,
      ...(input.sourceIds?.length ? { sourceIds: input.sourceIds } : {}),
      horizon: input.horizon,
    },
  }).item;
}

export interface WorkDiscoveryServiceOptions {
  projects: ProjectService;
  sessions: SessionIndex;
  getConfig: () => Config;
  emit: (type: string, payload: unknown) => void;
}

function sessionMetadata(agentId: string, peerId: string): SessionMetadataSeed {
  return {
    sourceChannel: 'webchat',
    sourceChatId: ['default', 'direct', peerId].join(':'),
    sessionType: 'chat',
    hiddenFromSessionList: true,
    routing: {
      agentId,
      source: 'webchat',
      accountId: 'default',
      peerKind: 'direct',
      peerId,
    },
    customData: {
      workDiscovery: true,
    },
  };
}

function errorCode(error: unknown): WorkDiscoveryErrorCode {
  if (error instanceof DOMException && error.name === 'AbortError') return 'canceled';
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (message.includes('api key') || message.includes('model') || message.includes('provider')) return 'model_unavailable';
  if (message.includes('directory') || message.includes('folder') || message.includes('enoent')) return 'folder_unavailable';
  if (message.includes('permission') || message.includes('eacces')) return 'folder_not_readable';
  if (message.includes('json') || message.includes('analysis result')) return 'analysis_invalid';
  if (message.includes('timeout')) return 'analysis_timeout';
  return 'internal_error';
}

function hasLongVerbatimOverlap(value: string, sources: string[], minimumLength = 32): boolean {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length < minimumLength) return false;
  const sourceText = sources.map((source) => source.replace(/\s+/g, ' '));
  for (let index = 0; index <= normalized.length - minimumLength; index += Math.max(1, Math.floor(minimumLength / 2))) {
    const fragment = normalized.slice(index, index + minimumLength);
    if (sourceText.some((source) => source.includes(fragment))) return true;
  }
  return false;
}

export class WorkDiscoveryService {
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly deepUnderstandingRuns = new Map<string, DeepUnderstandingRun>();
  private readonly deepUnderstandingAborts = new Map<string, AbortController>();
  private readonly backgroundRunProjects = new WeakMap<AbortController, string>();
  private readonly executions = new Set<Promise<void>>();
  private stopped = false;
  private readonly candidateContexts = new Map<string, WorkDiscoveryCandidate[]>();
  private readonly runLocales = new Map<string, string>();
  private readonly activity = new ActivityService();

  constructor(private readonly options: WorkDiscoveryServiceOptions) {}

  startProjectUnderstanding(projectId: string): WorkDiscoveryRun {
    return runSqliteWriteTransaction(() => this.queueProjectUnderstanding(projectId));
  }

  private queueProjectUnderstanding(projectId: string): WorkDiscoveryRun {
    if (this.stopped) throw new Error('Work understanding is stopping');
    const project = this.options.projects.get(projectId);
    if (!project) throw new Error('Project not found');
    const existing = getProjectUnderstandingRun(projectId);
    if (existing && (this.abortControllers.has(existing.id) || ['queued', 'probing', 'analyzing'].includes(existing.status))) return existing;
    const agentId = project.defaultAgentId ?? getDefaultAgentId();
    const rootPath = project.workspaceRoot ?? resolveEffectiveAgentProfile(agentId).resolvedWorkspacePath;
    const id = randomUUID();
    const peerId = `project-understanding-${id}`;
    const conversationId = resolveConversationId({ agentId, source: 'webchat', accountId: 'default', peerKind: 'direct', peerId });
    ensureSessionRecord(conversationId, rootPath, {
      ...sessionMetadata(agentId, peerId), projectId,
    });
    patchSessionMetadata(conversationId, { ...sessionMetadata(agentId, peerId), projectId });
    const run = createWorkDiscoveryRun({
      id, idempotencyKey: id, source: 'manual_selected_directory', mode: 'background',
      status: 'queued', rootPath, projectId, conversationId, agentId,
      modelRef: resolveWorkDiscoveryModelRef(this.options.getConfig(), agentId) ?? '',
      scanPolicyVersion: WORK_DISCOVERY_SCAN_POLICY_VERSION, createdAt: Date.now(),
    });
    afterSqliteCommit(() => this.scheduleProjectUnderstanding(run));
    return run;
  }

  resumeProjectUnderstanding(): void {
    this.stopped = false;
    this.dispatchProjectUnderstanding();
  }

  dispatchProjectUnderstanding(): void {
    if (this.stopped) return;
    for (const run of listPendingProjectUnderstandingRuns()) this.scheduleProjectUnderstanding(run);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const controller of this.abortControllers.values()) controller.abort();
    for (const controller of this.deepUnderstandingAborts.values()) controller.abort();
    await Promise.all(this.executions);
  }

  private trackExecution(execution: Promise<void>): void {
    const tracked = execution.catch((err) => {
      log.error({ err }, 'Work understanding execution failed');
    }).finally(() => this.executions.delete(tracked));
    this.executions.add(tracked);
  }

  private scheduleProjectUnderstanding(run: WorkDiscoveryRun): void {
    if (this.abortControllers.has(run.id)) return;
    const controller = new AbortController();
    this.abortControllers.set(run.id, controller);
    this.backgroundRunProjects.set(controller, run.projectId);
    // Defer filesystem and model work until after the create response.
    this.trackExecution(new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => this.runProjectUnderstanding(run, controller)));
  }

  private async runProjectUnderstanding(run: WorkDiscoveryRun, controller: AbortController): Promise<void> {
    try {
      while (!controller.signal.aborted) {
        const current = this.getRun(run.id);
        if (!current || current.status === 'canceled' || !this.options.projects.get(run.projectId)) return;
        if (getSqliteDatabase().prepare('SELECT 1 FROM project_workspace_creation WHERE project_id = ?').get(run.projectId)) return;
        if ((current.attempts ?? 0) >= 2) {
          updateWorkDiscoveryRun(run.id, { status: 'failed', errorMessage: 'Project understanding was interrupted', completedAt: Date.now() });
          return;
        }
        updateWorkDiscoveryRun(run.id, { status: 'queued', attempts: (current.attempts ?? 0) + 1,
          errorCode: undefined, errorMessage: undefined, completedAt: undefined });
        await this.execute(current, AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]));
        const result = this.getRun(run.id);
        if (result?.status !== 'failed' || (result.attempts ?? 0) >= 2) return;
      }
    } finally {
      this.abortControllers.delete(run.id);
    }
  }

  isEnabled(): boolean {
    return this.options.getConfig().experimental?.workDiscoveryOnboarding === true;
  }

  getOnboardingState(): WorkDiscoveryOnboardingState {
    return getWorkDiscoveryOnboardingState();
  }

  dismissOnboarding(): WorkDiscoveryOnboardingState {
    return setWorkDiscoveryOnboardingState({ status: 'dismissed', activeRunId: null });
  }

  getRun(id: string): WorkDiscoveryRun | null {
    return getWorkDiscoveryRun(id);
  }

  getInvestigation(runId: string) {
    const investigation = getWorkUnderstandingInvestigationForRun(runId);
    return investigation
      ? { investigation, evidence: listWorkUnderstandingEvidence(investigation.id) }
      : null;
  }

  async discoverCandidates(signal?: AbortSignal) {
    const existingProjects = this.options.projects.list({ status: 'active', limit: 500 }).items.map((project) => ({
      id: project.id,
      workspaceRoot: project.workspaceRoot,
    }));
    const approvedDirectories = listWorkDiscoveryDirectorySources().map((source) => ({
      id: source.id,
      rootPath: source.rootPath,
    }));
    return discoverWorkCandidates({ existingProjects, approvedDirectories, signal });
  }

  async discoverRecentFiles(signal?: AbortSignal) {
    return discoverRecentDocumentClues({ signal });
  }

  listDirectorySources() {
    return listWorkDiscoveryDirectorySources();
  }

  getModelProcessingTarget() {
    return modelProcessingTarget(this.options.getConfig());
  }

  async grantDirectorySource(rootPath: string, processingPolicy: ModelProcessingPolicy) {
    const preview = await previewWorkDiscoveryRoot(rootPath);
    const target = this.getModelProcessingTarget();
    return upsertWorkDiscoveryDirectorySource({
      rootPath: preview.canonicalRootPath,
      displayName: preview.displayName,
      fingerprint: preview.fingerprint,
      processingPolicy: target.remoteModel ? processingPolicy : 'local_only',
    });
  }

  async checkDirectorySources() {
    const checks = [];
    for (const source of listWorkDiscoveryDirectorySources()) {
      try {
        const preview = await previewWorkDiscoveryRoot(source.rootPath);
        checks.push(recordWorkDiscoverySourceRefresh({
          sourceId: source.id,
          changed: !workDiscoveryFingerprintsEqual(source.fingerprint, preview.fingerprint),
          previousFingerprint: source.fingerprint,
          currentFingerprint: preview.fingerprint,
        }));
      } catch (error) {
        log.warn({ err: error, sourceId: source.id, path: source.rootPath }, 'Work source change check failed');
      }
    }
    return checks;
  }

  async refreshDirectorySourceIfChanged(input: { id: string; idempotencyKey: string }) {
    const source = getWorkDiscoveryDirectorySource(input.id);
    if (!source || source.status !== 'active') throw new Error('Approved work folder not found');
    const preview = await previewWorkDiscoveryRoot(source.rootPath);
    const changed = !workDiscoveryFingerprintsEqual(source.fingerprint, preview.fingerprint);
    if (!changed) {
      return {
        changed: false,
        refresh: recordWorkDiscoverySourceRefresh({
          sourceId: source.id,
          changed: false,
          previousFingerprint: source.fingerprint,
          currentFingerprint: preview.fingerprint,
        }),
      };
    }
    const activeRefresh = findActiveWorkDiscoverySourceRefresh(source.id, preview.fingerprint);
    const activeRun = activeRefresh?.discoveryRunId
      ? getWorkDiscoveryRun(activeRefresh.discoveryRunId)
      : null;
    if (activeRefresh && activeRun) {
      return { changed: true, reused: true, refresh: activeRefresh, run: activeRun };
    }
    const run = await this.startRun({
      rootPath: preview.canonicalRootPath,
      source: 'manual_selected_directory',
      idempotencyKey: input.idempotencyKey,
    });
    return {
      changed: true,
      run,
      refresh: recordWorkDiscoverySourceRefresh({
        sourceId: source.id,
        changed: true,
        previousFingerprint: source.fingerprint,
        currentFingerprint: preview.fingerprint,
        status: 'queued',
        discoveryRunId: run.id,
      }),
    };
  }

  revokeDirectorySource(id: string) {
    return revokeWorkDiscoveryDirectorySource(id);
  }

  async previewLocalUnderstandingSources(customNoteDirectories?: string[]) {
    return previewTier1Sources({
      ...(customNoteDirectories?.length ? { customNoteDirectories } : {}),
    });
  }

  getDeepUnderstandingRun(id: string): DeepUnderstandingRun | null {
    return this.deepUnderstandingRuns.get(id) ?? null;
  }

  getLatestDeepUnderstandingRun(): DeepUnderstandingRun | null {
    let latest: DeepUnderstandingRun | null = null;
    for (const run of this.deepUnderstandingRuns.values()) {
      if (!latest || run.startedAt > latest.startedAt) latest = run;
    }
    return latest;
  }

  cancelDeepUnderstandingRun(id: string): DeepUnderstandingRun | null {
    const run = this.deepUnderstandingRuns.get(id);
    if (!run) return null;
    if (run.status !== 'running') return run;
    this.deepUnderstandingAborts.get(id)?.abort();
    const updated: DeepUnderstandingRun = {
      ...run,
      status: 'canceled',
      phase: 'canceled',
      errorMessage: 'Analysis canceled',
      completedAt: Date.now(),
    };
    this.deepUnderstandingRuns.set(id, updated);
    this.options.emit('understanding.canceled', { runId: id, run: updated });
    return updated;
  }

  startDeepUnderstandingRun(input: {
    selectedTier1Sources?: string[];
    customNoteDirectories?: string[];
    excludeIds?: string[];
    precollectedItems?: unknown[];
    sourceCheckpoints?: Record<string, unknown>;
    processingPolicy: ModelProcessingPolicy;
    locale?: string;
  }): DeepUnderstandingRun {
    if (this.stopped) throw new Error('Work understanding is stopping');
    const tier1Ids = [...new Set((input.selectedTier1Sources ?? []).filter(isTier1LocalSourceId))];
    const precollected = normalizeUnderstandingSourceItems(input.precollectedItems ?? []);
    const precollectedSourceIds = [...new Set(precollected.map((item) => item.sourceId))];
    const selectedSources = [...new Set([...tier1Ids, ...precollectedSourceIds])];
    if (!selectedSources.length) {
      throw new Error('Select at least one source to analyze.');
    }
    const target = this.getModelProcessingTarget();
    if (target.remoteModel && input.processingPolicy !== 'remote_allowed') {
      throw new Error('Remote model processing permission is required to analyze sources with the configured model.');
    }

    // Bound in-memory run history to the latest 20 runs.
    if (this.deepUnderstandingRuns.size >= 20) {
      const oldestKey = [...this.deepUnderstandingRuns.entries()]
        .filter(([, entry]) => entry.status !== 'running')
        .sort((a, b) => a[1].startedAt - b[1].startedAt)[0]?.[0];
      if (oldestKey) this.deepUnderstandingRuns.delete(oldestKey);
    }

    const id = randomUUID();
    const startedAt = Date.now();
    const sourceStatuses: DeepUnderstandingSourceProgress[] = selectedSources.map((sourceId) => {
      const preItems = precollected.filter((item) => item.sourceId === sourceId);
      return preItems.length
        ? { sourceId, status: 'completed', itemCount: preItems.length }
        : { sourceId, status: 'collecting', itemCount: 0 };
    });
    const run: DeepUnderstandingRun = {
      id,
      status: 'running',
      phase: 'collecting',
      selectedSources,
      sourceStatuses,
      startedAt,
    };
    this.deepUnderstandingRuns.set(id, run);
    const controller = new AbortController();
    this.deepUnderstandingAborts.set(id, controller);
    this.options.emit('understanding.progress', { runId: id, run });

    const execute = async () => {
      const setPhase = (phase: DeepUnderstandingPhase, patch?: Partial<DeepUnderstandingRun>) => {
        const current = this.deepUnderstandingRuns.get(id);
        if (!current || current.status !== 'running') return;
        const next: DeepUnderstandingRun = { ...current, ...patch, phase };
        this.deepUnderstandingRuns.set(id, next);
        this.options.emit('understanding.progress', { runId: id, run: next });
      };

      try {
        controller.signal.throwIfAborted();
        // Collect Tier 1 sources directly in Gateway if not already supplied by caller.
        const missingTier1 = tier1Ids.filter((sourceId) => !precollectedSourceIds.includes(sourceId));
        const collectedTier1 = missingTier1.length
          ? await collectTier1Sources(missingTier1 as Tier1LocalUnderstandingSourceId[], {
            excludeIds: input.excludeIds,
            customNoteDirectories: input.customNoteDirectories,
          })
          : [];
        controller.signal.throwIfAborted();

        const checkpoints: Record<string, unknown> = { ...(input.sourceCheckpoints ?? {}) };
        const mergedItems: unknown[] = [...precollected];
        const nextSourceStatuses = [...sourceStatuses];
        for (const result of collectedTier1) {
          const idx = nextSourceStatuses.findIndex((entry) => entry.sourceId === result.sourceId);
          const entry: DeepUnderstandingSourceProgress = {
            sourceId: result.sourceId,
            status: result.status,
            itemCount: result.items.length,
            ...(result.error ? { error: result.error } : {}),
          };
          if (idx >= 0) nextSourceStatuses[idx] = entry;
          else nextSourceStatuses.push(entry);
          if (result.status === 'completed') {
            mergedItems.push(...result.items);
            if (result.checkpoint) checkpoints[result.sourceId] = result.checkpoint;
          }
        }
        setPhase('analyzing_writing', { sourceStatuses: nextSourceStatuses });

        if (!mergedItems.length) {
          const emptyResult: DeepUnderstandingResult = {
            aboutYou: [],
            writingPreferences: [],
            workThreads: [],
            calibrationQuestions: [],
            sampledCounts: Object.fromEntries(nextSourceStatuses.map((s) => [s.sourceId, s.itemCount])),
            sourceStatuses: nextSourceStatuses.map((s) => ({
              sourceId: s.sourceId,
              status: s.status === 'failed' || s.status === 'denied' ? 'failed' : 'completed',
              ...(s.error ? { error: s.error } : {}),
            })),
          };
          const done: DeepUnderstandingRun = {
            ...this.deepUnderstandingRuns.get(id)!,
            status: 'completed',
            phase: 'completed',
            sourceStatuses: nextSourceStatuses,
            result: emptyResult,
            completedAt: Date.now(),
          };
          this.deepUnderstandingRuns.set(id, done);
          this.options.emit('understanding.completed', { runId: id, run: done });
          return;
        }

        const analyzed = await this.importUnderstandingSources(
          mergedItems,
          input.processingPolicy,
          controller.signal,
          undefined,
          checkpoints,
          undefined,
          input.locale,
          {
            ignoreUnchangedSkip: true,
            onPhase: (phase) => setPhase(phase),
          },
        );
        controller.signal.throwIfAborted();

        const sampledCounts: Record<string, number> = {};
        for (const s of nextSourceStatuses) sampledCounts[s.sourceId] = s.itemCount;
        const statusBySource = new Map(
          analyzed.sourceStatuses.map((s) => [s.sourceId, s] as const),
        );
        const finalSourceStatuses: DeepUnderstandingSourceProgress[] = nextSourceStatuses.map((entry) => {
          const analysisStatus = statusBySource.get(entry.sourceId);
          return analysisStatus
            ? {
              ...entry,
              status: analysisStatus.status,
              ...(analysisStatus.error ? { error: analysisStatus.error } : {}),
            }
            : entry;
        });

        const result: DeepUnderstandingResult = {
          aboutYou: analyzed.profileCandidates,
          writingPreferences: analyzed.writingPreferences,
          workThreads: analyzed.workThreads,
          calibrationQuestions: analyzed.calibrationQuestions,
          sampledCounts,
          sourceStatuses: analyzed.sourceStatuses,
        };
        const completed: DeepUnderstandingRun = {
          ...this.deepUnderstandingRuns.get(id)!,
          status: 'completed',
          phase: 'completed',
          sourceStatuses: finalSourceStatuses,
          result,
          completedAt: Date.now(),
        };
        this.deepUnderstandingRuns.set(id, completed);
        this.options.emit('understanding.completed', { runId: id, run: completed });
      } catch (error) {
        const canceled = controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError');
        const current = this.deepUnderstandingRuns.get(id);
        if (!current) return;
        const failed: DeepUnderstandingRun = {
          ...current,
          status: canceled ? 'canceled' : 'failed',
          phase: canceled ? 'canceled' : 'failed',
          errorMessage: canceled ? 'Analysis canceled' : (error instanceof Error ? error.message : String(error)),
          completedAt: Date.now(),
        };
        this.deepUnderstandingRuns.set(id, failed);
        this.options.emit(canceled ? 'understanding.canceled' : 'understanding.failed', { runId: id, run: failed });
      } finally {
        this.deepUnderstandingAborts.delete(id);
      }
    };

    this.trackExecution(new Promise<void>((resolve) => setImmediate(resolve)).then(execute));
    return run;
  }

  confirmDeepUnderstandingRun(runId: string, input: DeepUnderstandingConfirmationInput) {
    const run = this.deepUnderstandingRuns.get(runId);
    const createdRuleIds: string[] = [];
    const confirmedAssertionIds: string[] = [];

    runSqliteWriteTransaction(() => {
      const existingActiveRules = listCollaborationRules().filter((rule) => rule.status === 'active');
      const existingRuleAssertionIds = new Set(
        existingActiveRules.flatMap((rule) => (
          typeof rule.conditions.derivedFromAssertionId === 'string' ? [rule.conditions.derivedFromAssertionId] : []
        )),
      );
      const existingRuleStatements = new Set(
        existingActiveRules.map((rule) => rule.statement.trim().toLocaleLowerCase()),
      );
      for (const item of input.aboutYou ?? []) {
        if (!item.assertionId) continue;
        if (item.decision === 'rejected') {
          setAssertionStatus(item.assertionId, 'rejected', {
            actor: 'user',
            reason: 'Rejected during onboarding understanding calibration.',
          });
          continue;
        }
        if (item.decision === 'edited' && item.statement?.trim()) {
          const existing = getUserAssertion(item.assertionId);
          const slot = existing ? getAssertionSlot(existing.slotId) : undefined;
          if (existing && slot) {
            const edited = item.statement.trim().slice(0, 500);
            const next = reconcileAssertion({
              subject: slot.subject,
              predicate: slot.predicate,
              cardinality: slot.cardinality,
              scope: slot.scope,
              kind: existing.kind,
              domain: existing.domain,
              value: edited,
              normalizedValue: edited.toLocaleLowerCase(),
              statement: edited,
              authority: 'user_explicit',
              confidence: 1,
              inferredImportance: existing.inferredImportance,
              consequence: existing.consequence,
              actionability: existing.actionability,
              volatility: existing.volatility,
              sensitivity: existing.sensitivity,
              disclosurePolicy: existing.disclosurePolicy,
              observedAt: Date.now(),
              createdBy: 'user',
              correctionOfAssertionId: existing.id,
            }).assertion;
            if (next) confirmedAssertionIds.push(next.id);
            continue;
          }
        }
        setAssertionStatus(item.assertionId, 'active', {
          actor: 'user',
          reason: 'Confirmed during onboarding understanding calibration.',
        });
        confirmedAssertionIds.push(item.assertionId);
      }

      for (const pref of input.writingPreferences ?? []) {
        const statement = pref.statement?.trim().slice(0, 320);
        if (pref.decision === 'rejected') {
          if (pref.assertionId) {
            setAssertionStatus(pref.assertionId, 'rejected', {
              actor: 'user',
              reason: 'Writing preference rejected during onboarding.',
            });
          }
          continue;
        }
        let activeAssertionId = pref.assertionId;
        let finalStatement = statement;
        if (pref.assertionId) {
          const existing = getUserAssertion(pref.assertionId);
          if (existing && !finalStatement) finalStatement = existing.statement;
          if (pref.decision === 'edited' && finalStatement && existing) {
            const slot = getAssertionSlot(existing.slotId);
            if (slot) {
              const next = reconcileAssertion({
                subject: slot.subject,
                predicate: slot.predicate,
                cardinality: slot.cardinality,
                scope: slot.scope,
                kind: 'preference',
                domain: 'preferences',
                value: finalStatement,
                normalizedValue: finalStatement.toLocaleLowerCase(),
                statement: finalStatement,
                authority: 'user_explicit',
                confidence: 1,
                inferredImportance: 0.85,
                consequence: 'low',
                actionability: 0.9,
                volatility: 'slow',
                sensitivity: 'normal',
                disclosurePolicy: 'referenceable',
                applicability: { operation: ['response'] },
                observedAt: Date.now(),
                createdBy: 'user',
                correctionOfAssertionId: existing.id,
              }).assertion;
              if (next) activeAssertionId = next.id;
            }
          } else {
            setAssertionStatus(pref.assertionId, 'active', {
              actor: 'user',
              reason: 'Writing preference confirmed during onboarding.',
            });
          }
        }
        if (finalStatement) {
          const normalized = finalStatement.toLocaleLowerCase();
          const alreadyExists = (activeAssertionId && existingRuleAssertionIds.has(activeAssertionId))
            || existingRuleStatements.has(normalized);
          if (!alreadyExists) {
            const primarySourceId = pref.sourceIds?.[0];
            const rule = createCollaborationRule({
              category: 'communication',
              priority: 40,
              scope: { type: 'global' },
              statement: finalStatement,
              conditions: {
                ...(activeAssertionId ? { derivedFromAssertionId: activeAssertionId } : {}),
                ...(pref.dimension ? { writingDimension: pref.dimension } : {}),
                ...(primarySourceId ? { sourceInstanceId: localSourceInstanceId(primarySourceId) } : {}),
                userEdited: pref.decision === 'edited',
              },
            });
            if (activeAssertionId) existingRuleAssertionIds.add(activeAssertionId);
            existingRuleStatements.add(normalized);
            createdRuleIds.push(rule.id);
          }
        }
      }

      for (const rawRule of input.customWritingRules ?? []) {
        const statement = rawRule.trim().slice(0, 320);
        if (!statement) continue;
        const normalized = statement.toLocaleLowerCase();
        if (existingRuleStatements.has(normalized)) continue;
        const rule = createCollaborationRule({
          category: 'communication',
          priority: 35,
          scope: { type: 'global' },
          statement,
          conditions: { userEdited: true },
        });
        existingRuleStatements.add(normalized);
        createdRuleIds.push(rule.id);
      }

      for (const answer of input.calibrationAnswers ?? []) {
        const text = answer.answer.trim().slice(0, 500);
        if (!text) continue;
        const hash = createHash('sha256').update(answer.question).digest('hex').slice(0, 12);
        const saved = reconcileAssertion({
          subject: { type: 'user', id: 'self' },
          predicate: `onboarding.calibration.${hash}`,
          cardinality: 'single',
          scope: { type: 'global' },
          kind: 'preference',
          domain: 'cognition',
          value: text,
          normalizedValue: text.toLocaleLowerCase(),
          statement: text,
          authority: 'user_explicit',
          confidence: 1,
          inferredImportance: 0.8,
          consequence: 'low',
          actionability: 0.8,
          volatility: 'slow',
          sensitivity: 'normal',
          disclosurePolicy: 'referenceable',
          observedAt: Date.now(),
          createdBy: 'user',
        }).assertion;
        if (saved) confirmedAssertionIds.push(saved.id);
      }

      if (input.selectedThreadId && run?.result) {
        const thread = run.result.workThreads.find((item) => item.id === input.selectedThreadId);
        if (thread) {
          const goal = createUserGoal({
            title: thread.title.slice(0, 120),
            desiredOutcome: thread.summary.slice(0, 600),
            scope: { type: 'global' },
            declaredImportance: 0.85,
          });
          const now = Date.now();
          createPriorityWindow({
            targetType: 'goal',
            targetId: goal.id,
            rank: 'primary',
            urgency: 0.85,
            scope: { type: 'global' },
            validFrom: now,
            validTo: now + 14 * 86_400_000,
            reviewAt: now + 7 * 86_400_000,
            declaredImportance: 0.85,
          });
        }
      }

      if (input.markOnboardingCompleted !== false) {
        setWorkDiscoveryOnboardingState({ status: 'completed', activeRunId: null });
      }
    });

    return {
      ok: true,
      confirmedAssertionIds,
      createdRuleIds,
    };
  }

  async importUnderstandingSources(
    rawItems: unknown[],
    processingPolicy: ModelProcessingPolicy,
    signal?: AbortSignal,
    runId?: string,
    rawCheckpoints?: Record<string, unknown>,
    refresh?: { grantId: string },
    locale?: string,
    options?: {
      ignoreUnchangedSkip?: boolean;
      onPhase?: (phase: 'analyzing_writing' | 'synthesizing') => void;
    },
  ) {
    const items = normalizeUnderstandingSourceItems(rawItems);
    const assertRefreshAuthorized = () => {
      signal?.throwIfAborted();
      if (!refresh) return;
      const config = this.options.getConfig();
      if (!config.userContext.enabled || !config.userContext.userModel.enabled) throw new Error('User understanding is disabled.');
      const grant = getUnderstandingSourceGrant(refresh.grantId);
      if (!grant || grant.status !== 'active' || grant.processingPolicy !== processingPolicy
        || items.some((item) => item.sourceId !== grant.adapterId)) {
        throw new Error('Source authorization changed during update.');
      }
    };
    assertRefreshAuthorized();
    if (!items.length) throw new Error('No readable understanding source items were provided');
    const target = this.getModelProcessingTarget();
    const agentId = getDefaultAgentId();
    const effectiveProcessingPolicy = target.remoteModel ? processingPolicy : 'local_only';

    const checkpoints = new Map<string, { fingerprint: string; collectedAt: number }>();
    for (const [sourceId, value] of Object.entries(rawCheckpoints ?? {})) {
      if (!isLocalUnderstandingSourceId(sourceId) || !value || typeof value !== 'object') continue;
      const raw = value as Record<string, unknown>;
      if (typeof raw.fingerprint !== 'string' || !/^[a-f0-9]{64}$/i.test(raw.fingerprint)
        || typeof raw.collectedAt !== 'number' || !Number.isFinite(raw.collectedAt) || raw.collectedAt <= 0) continue;
      checkpoints.set(sourceId, {
        fingerprint: raw.fingerprint.toLowerCase(),
        collectedAt: Math.min(raw.collectedAt, Date.now()),
      });
    }

    const sourceRuns = new Map<string, string>();
    const sourceGrants = new Map<string, ReturnType<typeof upsertUnderstandingSourceGrant>>();
    const changedSourceIds = new Set<string>();
    for (const sourceId of new Set(items.map((item) => item.sourceId))) {
      const sourceItems = items.filter((item) => item.sourceId === sourceId);
      const definition = getUnderstandingSourceDefinition(sourceId);
      const category: UnderstandingSourceCategory = definition?.category ?? 'recent_documents';
      const platform = definition?.platform ?? (sourceId.startsWith('apple-') ? 'darwin' : 'all');
      const instanceId = localSourceInstanceId(sourceId);
      let grant = refresh ? getUnderstandingSourceGrant(refresh.grantId)! : upsertUnderstandingSourceGrant({
        sourceKey: `understanding-source:${sourceId}`,
        adapterId: sourceId,
        category,
        platform,
        displayName: definition?.displayName ?? sourceId,
        accessMode: 'once',
        retentionPolicy: 'derived_only',
        processingPolicy: effectiveProcessingPolicy,
        config: { readOnly: true, sourceInstanceId: instanceId },
      });
      if (!refresh && grant.processingPolicy !== effectiveProcessingPolicy) {
        grant = updateUnderstandingSourceGrantPolicies(grant.id, {
          processingPolicy: effectiveProcessingPolicy,
        }) ?? grant;
      }
      sourceGrants.set(sourceId, grant);
      const checkpoint = checkpoints.get(sourceId);
      const previousFingerprint = typeof grant.checkpoint.fingerprint === 'string' ? grant.checkpoint.fingerprint : undefined;
      const unchanged = !refresh && !options?.ignoreUnchangedSkip
        && Boolean(checkpoint && previousFingerprint === checkpoint.fingerprint);
      const kind = !previousFingerprint ? 'bootstrap' : unchanged ? 'fingerprint' : 'incremental';
      const sourceRun = createUnderstandingSourceRun({
        grantId: grant.id,
        kind,
        ...(previousFingerprint ? { cursorBefore: previousFingerprint } : {}),
        metadata: { sourceId, unchanged },
      });
      sourceRuns.set(sourceId, sourceRun.id);
      if (unchanged) {
        updateUnderstandingSourceRun(sourceRun.id, {
          status: 'completed',
          cursorAfter: checkpoint!.fingerprint,
          itemsSeen: sourceItems.length,
          completed: true,
        });
        updateUnderstandingSourceGrantCheckpoint(grant.id, {
          checkpoint: { ...grant.checkpoint, ...checkpoint, lastRunId: sourceRun.id },
          lastCollectedAt: checkpoint!.collectedAt,
        });
        continue;
      }
      changedSourceIds.add(sourceId);
    }

    if (!changedSourceIds.size) {
      log.info({ runId, itemCount: items.length }, 'Understanding sources unchanged; analysis skipped');
      return {
        profileCandidates: [],
        writingPreferences: [],
        workThreads: [],
        calibrationQuestions: [],
        knowledgeCandidates: [],
        sourceStatuses: [...new Set(items.map((item) => item.sourceId))]
          .map((sourceId) => ({ sourceId, status: 'completed' as const })),
      };
    }

    const analysisItems = items;
    const linkedRun = runId ? getWorkDiscoveryRun(runId) : null;
    let analysis: Awaited<ReturnType<typeof analyzeUnderstandingSources>>;
    try {
      const modelProcessingAllowed = !target.remoteModel || allowsRemoteSourceProcessing(
        [...changedSourceIds].map((sourceId) => sourceGrants.get(sourceId)?.processingPolicy ?? 'local_only'),
      );
      analysis = modelProcessingAllowed
        ? await analyzeUnderstandingSources({
          config: this.options.getConfig(),
          items: analysisItems,
          ...(linkedRun?.result ? { workContext: {
            projectSummary: linkedRun.result.projectSummary,
            currentState: linkedRun.result.currentState,
            uncertainties: linkedRun.result.uncertainties,
            workThreads: linkedRun.result.workThreads,
          } } : {}),
          locale: locale || (runId ? this.runLocales.get(runId) : undefined) || getUserProfileSnapshot().locale,
          signal,
          onPhase: options?.onPhase,
        })
        : {
          modelRef: 'local-only',
          profileCandidates: [],
          writingPreferences: [],
          workThreadCandidates: [],
          calibrationQuestions: [],
          sourceStatuses: [...changedSourceIds].map((sourceId) => ({ sourceId, status: 'completed' as const })),
        };
      assertRefreshAuthorized();
      if (refresh && analysis.sourceStatuses.some((source) => source.status !== 'completed')) {
        throw new Error('Source analysis did not complete. Please retry.');
      }
      const statusBySource = new Map(analysis.sourceStatuses.map((item) => [item.sourceId, item]));
      for (const [sourceId, sourceRunId] of sourceRuns) {
        if (!changedSourceIds.has(sourceId)) continue;
        const sourceStatus = statusBySource.get(sourceId);
        const completed = sourceStatus?.status === 'completed';
        updateUnderstandingSourceRun(sourceRunId, {
          status: sourceStatus?.status ?? 'failed',
          ...(completed ? { cursorAfter: checkpoints.get(sourceId)?.fingerprint } : {}),
          itemsSeen: analysisItems.filter((item) => item.sourceId === sourceId).length,
          ...(sourceStatus?.error ? { errorMessage: sourceStatus.error } : {}),
          completed: true,
          metadata: { sourceId },
        });
        if (!completed) continue;
        const sourceRun = getUnderstandingSourceRun(sourceRunId);
        if (sourceRun) {
          const grant = sourceGrants.get(sourceId);
          const checkpoint = checkpoints.get(sourceId);
          updateUnderstandingSourceGrantCheckpoint(sourceRun.grantId, {
            checkpoint: { ...(grant?.checkpoint ?? {}), ...(checkpoint ?? {}), lastRunId: sourceRunId },
            lastCollectedAt: checkpoint?.collectedAt ?? Date.now(),
          });
        }
      }
    } catch (error) {
      for (const [sourceId, sourceRunId] of sourceRuns) {
        if (!changedSourceIds.has(sourceId)) continue;
        updateUnderstandingSourceRun(sourceRunId, {
          status: signal?.aborted ? 'canceled' : 'failed',
          itemsSeen: analysisItems.filter((item) => item.sourceId === sourceId).length,
          errorMessage: error instanceof Error ? error.message : String(error),
          completed: true,
        });
      }
      throw error;
    }

    const resolveSourceEntries = (refs: readonly string[] | undefined): PersistedSourceEvidenceRef[] => {
      const sourceIds = [...new Set((refs ?? []).map((ref) => ref.split('://', 1)[0]).filter(Boolean))] as string[];
      return sourceIds.map((sourceId) => {
        const grant = sourceGrants.get(sourceId);
        const sourceRunId = sourceRuns.get(sourceId);
        return {
          sourceId,
          ...(grant ? { grantId: grant.id } : {}),
          ...(sourceRunId ? { sourceRunId } : {}),
          sourceInstanceId: localSourceInstanceId(sourceId),
        };
      });
    };

    return runSqliteWriteTransaction(() => {
      const privateRawContents = analysisItems
        .filter((item) => item.sourceId !== 'local-ai-instructions' && item.text)
        .map((item) => item.text!);

      const safeProfileCandidates = analysis.profileCandidates.filter((candidate) => {
        if (containsSensitivePii(candidate.statement)) return false;
        const onlyAiInstructions = (candidate.sourceIds ?? []).length > 0
          && (candidate.sourceIds ?? []).every((id) => id === 'local-ai-instructions');
        return onlyAiInstructions || !hasLongVerbatimOverlap(candidate.statement, privateRawContents);
      });

      const safeWritingPreferences = analysis.writingPreferences.filter(
        (pref) => !containsSensitivePii(pref.statement),
      );

      const safeWorkThreadCandidates = analysis.workThreadCandidates.filter((candidate) =>
        !containsSensitivePii(candidate.title)
        && !containsSensitivePii(candidate.summary)
        && !hasLongVerbatimOverlap(candidate.title, privateRawContents)
        && !hasLongVerbatimOverlap(candidate.summary, privateRawContents));

      const profileCandidates = safeProfileCandidates.flatMap((candidate) => {
        const entries = resolveSourceEntries(candidate.evidenceRefs);
        const assertion = persistUnderstandingCandidate(
          candidate,
          { type: 'global' },
          'understanding-source',
          entries,
        );
        if (!assertion) return [];
        return [{
          ...candidate,
          domain: assertion.domain,
          independentSourceCount: assertion.independentSourceCount,
          status: assertion.status === 'rejected' ? 'rejected' as const : 'pending' as const,
          assertionId: assertion.id,
        }];
      });

      const writingPreferences = safeWritingPreferences.flatMap((pref) => {
        const entries = resolveSourceEntries(pref.evidenceRefs);
        const assertion = persistWritingStyleCandidate(pref, { type: 'global' }, entries);
        if (!assertion) return [];
        return [{
          ...pref,
          status: assertion.status === 'rejected' ? 'rejected' as const : 'pending' as const,
          assertionId: assertion.id,
        }];
      });

      const now = Date.now();
      const knowledgeCandidates = safeWorkThreadCandidates
        .map((candidate) => persistWorkKnowledge({
          canonicalKey: `work-thread:${candidate.topicKey}`,
          title: candidate.title,
          summary: candidate.summary,
          horizon: candidate.horizon,
          confidence: candidate.confidence === 'high' ? 0.9 : candidate.confidence === 'medium' ? 0.72 : 0.55,
          scope: linkedRun ? { type: 'project', id: linkedRun.projectId } : { type: 'global' },
          evidenceRefs: candidate.evidenceRefs,
          sourceIds: candidate.sourceIds,
          kind: 'work_thread',
        }))
        .filter((item) => item !== undefined);

      const workThreads = safeWorkThreadCandidates.map((candidate, index) => {
        const persisted = knowledgeCandidates[index];
        return {
          id: persisted?.id ?? `work-thread:${createHash('sha256').update(candidate.topicKey).digest('hex').slice(0, 16)}`,
          canonicalKey: `work-thread:${candidate.topicKey}`,
          title: candidate.title,
          summary: candidate.summary,
          status: candidate.status,
          horizon: candidate.horizon,
          focusScore: candidate.horizon === 'current' ? 0.9 : candidate.horizon === 'ongoing' ? 0.72 : 0.55,
          confidence: candidate.confidence === 'high' ? 0.9 : candidate.confidence === 'medium' ? 0.72 : 0.55,
          userStatus: 'unreviewed' as const,
          projectIds: linkedRun ? [linkedRun.projectId] : [],
          evidenceIds: candidate.evidenceRefs,
          ...(candidate.sourceIds?.length ? { sourceIds: candidate.sourceIds } : {}),
          ...(candidate.recommendedFirstStep ? { recommendedFirstStep: candidate.recommendedFirstStep } : {}),
          firstObservedAt: now,
          lastObservedAt: now,
          createdAt: now,
          updatedAt: now,
        };
      });

      log.info({
        runId,
        agentId,
        itemCount: items.length,
        candidateCount: profileCandidates.length,
        writingCount: writingPreferences.length,
        threadCount: workThreads.length,
        incompleteSourceCount: analysis.sourceStatuses.filter((item) => item.status !== 'completed').length,
      }, 'Understanding sources analyzed');

      return {
        profileCandidates,
        writingPreferences,
        workThreads,
        calibrationQuestions: analysis.calibrationQuestions,
        knowledgeCandidates,
        sourceStatuses: analysis.sourceStatuses,
      };
    });
  }

  async rescanDirectorySource(input: { id: string; idempotencyKey: string }) {
    const source = getWorkDiscoveryDirectorySource(input.id);
    if (!source || source.status !== 'active') throw new Error('Approved work folder not found');
    const preview = await previewWorkDiscoveryRoot(source.rootPath);
    if (getUnderstandingSourceGrant(source.id)?.status !== 'active'
      || getUnderstandingSourceGrant(source.id)?.processingPolicy !== source.processingPolicy) {
      throw new Error('Work folder authorization was revoked.');
    }
    upsertWorkDiscoveryDirectorySource({
      rootPath: preview.canonicalRootPath,
      displayName: preview.displayName,
      fingerprint: preview.fingerprint,
      processingPolicy: source.processingPolicy,
    });
    return this.startRun({
      rootPath: preview.canonicalRootPath,
      source: 'manual_selected_directory',
      idempotencyKey: input.idempotencyKey,
    });
  }

  async startRun(input: {
    rootPath: string;
    source: WorkDiscoverySource;
    idempotencyKey: string;
    candidateContext?: WorkDiscoveryCandidate[];
    locale?: string;
  }): Promise<WorkDiscoveryRun> {
    if (this.stopped) throw new Error('Work understanding is stopping');
    const existing = getWorkDiscoveryRunByIdempotencyKey(input.idempotencyKey);
    if (existing) return existing;
    const config = this.options.getConfig();
    const modelRef = resolveWorkDiscoveryModelRef(config);
    if (!modelRef) throw new Error('No default model configured');

    const preview = await previewWorkDiscoveryRoot(input.rootPath);
    const rootPath = preview.canonicalRootPath;
    const approvedSource = listWorkDiscoveryDirectorySources()
      .find((source) => source.rootPath === rootPath && source.status === 'active');
    if (!approvedSource) throw new Error('Selected folder must be approved before analysis');
    const target = modelProcessingTarget(config);
    if (target.remoteModel && approvedSource.processingPolicy !== 'remote_allowed') {
      throw new Error('Remote model analysis requires explicit processing permission for this folder');
    }
    const agentId = getDefaultAgentId();
    const match = this.options.projects.resolveOrCreateForWorkspacePath({
      workspacePath: rootPath,
      defaultAgentId: agentId,
      autoCreate: true,
    });
    if (!match) throw new Error('Selected folder cannot be used as a project workspace');
    const projectAgentId = match.project.defaultAgentId || agentId;
    const peerId = `work-discovery-${randomUUID()}`;
    const conversationId = resolveConversationId({
      agentId: projectAgentId,
      source: 'webchat',
      accountId: 'default',
      peerKind: 'direct',
      peerId,
    });
    await this.options.sessions.saveMessages(conversationId, [], {
      metadata: sessionMetadata(projectAgentId, peerId),
    });
    this.options.projects.attachSession(conversationId, match.project.id);
    const now = Date.now();
    const run = createWorkDiscoveryRun({
      id: randomUUID(),
      idempotencyKey: input.idempotencyKey,
      source: input.source,
      status: 'queued',
      rootPath,
      projectId: match.project.id,
      conversationId,
      agentId: projectAgentId,
      modelRef,
      scanPolicyVersion: WORK_DISCOVERY_SCAN_POLICY_VERSION,
      createdAt: now,
    });
    await this.options.sessions.appendTranscriptContextEntry(conversationId, {
      text: 'Work discovery was explicitly requested for the selected folder.',
      data: {
        type: 'work_discovery',
        runId: run.id,
        rootPath,
        scanPolicyVersion: WORK_DISCOVERY_SCAN_POLICY_VERSION,
        source: input.source,
      },
    });
    if (input.source === 'onboarding_selected_directory') {
      setWorkDiscoveryOnboardingState({ status: 'in_progress', activeRunId: run.id });
    }
    this.activity.record({
      type: 'work_discovery.started',
      primaryObject: { kind: 'project', id: match.project.id, title: match.project.name },
      actor: { kind: 'system' },
      initiator: { kind: 'user', conversationId },
      source: { kind: 'gateway_api', runId: run.id },
      visibility: 'audit',
      payload: { policyVersion: WORK_DISCOVERY_SCAN_POLICY_VERSION, source: input.source },
      scopes: [
        { scopeKind: 'project', scopeId: match.project.id, reason: 'object_owner' },
        { scopeKind: 'session', scopeId: conversationId, reason: 'runtime_context' },
      ],
    });
    const controller = new AbortController();
    this.abortControllers.set(run.id, controller);
    if (input.candidateContext?.length) {
      this.candidateContexts.set(run.id, input.candidateContext.slice(0, 8));
    }
    if (input.locale) {
      this.runLocales.set(run.id, input.locale);
    }
    this.trackExecution(this.execute(run, controller.signal));
    return run;
  }

  private publish(run: WorkDiscoveryRun): void {
    if (run.mode === 'background') {
      this.options.emit('project.updated', { id: run.projectId });
      return;
    }
    const suffix = run.status === 'completed'
      ? 'completed'
      : run.status === 'failed'
        ? 'failed'
        : run.status === 'canceled'
          ? 'canceled'
          : 'progress';
    this.options.emit(`work-discovery.${suffix}`, {
      runId: run.id,
      projectId: run.projectId,
      conversationId: run.conversationId,
      status: run.status,
      stage: run.stage,
      ...(run.status === 'completed' ? { result: run.result } : {}),
    });
  }

  private async execute(run: WorkDiscoveryRun, signal: AbortSignal): Promise<void> {
    const startedAt = Date.now();
    const checkCancelled = () => {
      signal.throwIfAborted();
      if (run.mode === 'background' && (getWorkDiscoveryRun(run.id)?.status === 'canceled' || !this.options.projects.get(run.projectId))) {
        throw new DOMException('Project understanding canceled', 'AbortError');
      }
    };
    try {
      checkCancelled();
      if (run.mode === 'background') {
        const preview = await previewWorkDiscoveryRoot(run.rootPath);
        checkCancelled();
        const approved = listWorkDiscoveryDirectorySources({ includeRevoked: true })
          .find((source) => source.rootPath === preview.canonicalRootPath);
        if (approved?.status === 'revoked') throw new Error('Project folder access was revoked');
        const target = this.getModelProcessingTarget();
        if (approved && target.remoteModel && approved.processingPolicy !== 'remote_allowed') {
          throw new Error('Remote model processing is disabled for this folder');
        }
        if (!approved) await this.grantDirectorySource(run.rootPath, 'remote_allowed');
        checkCancelled();
      }
      let current = updateWorkDiscoveryRun(run.id, {
        status: 'probing',
        stage: 'folder_structure',
        startedAt,
      })!;
      this.publish(current);
      const snapshot = await probeWorkDiscoveryRoot(run.rootPath, signal);
      checkCancelled();
      current = updateWorkDiscoveryRun(run.id, {
        status: 'analyzing',
        stage: 'recent_progress',
        snapshot: summarizeWorkContextSnapshot(snapshot),
      })!;
      this.publish(current);
      const approvedSource = listWorkDiscoveryDirectorySources().find((source) => source.rootPath === run.rootPath);
      const investigation = await investigateWorkContext({
        config: this.options.getConfig(),
        snapshot,
        rootPath: run.rootPath,
        discoveryRunId: run.id,
        projectId: run.projectId,
        ...(approvedSource ? { sourceGrantId: approvedSource.id } : {}),
        signal,
      });
      checkCancelled();
      const investigatedSnapshot = {
        ...snapshot,
        documents: investigation.documents,
        limits: {
          ...snapshot.limits,
          contentBytes: investigation.documents.reduce((sum, document) => sum + document.excerpt.length, 0),
          truncated: snapshot.limits.truncated || investigation.degraded,
        },
      };
      const candidateContext = this.candidateContexts.get(run.id)
        ?? (run.source === 'onboarding_selected_directory' ? await this.discoverCandidates(signal) : undefined);
      checkCancelled();
      const unifiedEvidence = [...investigation.evidence];
      for (const candidate of candidateContext ?? []) {
        if (candidate.rootPath === run.rootPath) continue;
        const sourceRef = candidate.projectId
          ? `project://${candidate.projectId}`
          : `project-candidate://${createHash('sha256').update(candidate.rootPath).digest('hex').slice(0, 16)}`;
        unifiedEvidence.push(appendWorkUnderstandingEvidence({
          investigationId: investigation.investigation.id,
          ...(candidate.projectId ? { projectId: candidate.projectId } : {}),
          sourceType: 'project_metadata',
          sourceRef,
          observation: `${candidate.displayName} is a related work area with ${candidate.changedFileCount} changed files and activity score ${candidate.score}.`,
          contentHash: createHash('sha256')
            .update(JSON.stringify({ score: candidate.score, branch: candidate.branch, changedFileCount: candidate.changedFileCount }))
            .digest('hex'),
          ...(candidate.lastActiveAt ? { observedAt: candidate.lastActiveAt } : {}),
          sensitivity: 'normal',
        }));
      }
      const analysis = await analyzeWorkContext({
        config: this.options.getConfig(),
        snapshot: investigatedSnapshot,
        projectOverviewOnly: run.mode === 'background',
        ...(candidateContext?.length ? { candidateContext } : {}),
        locale: this.runLocales.get(run.id) ?? getUserProfileSnapshot().locale,
        signal,
      });
      checkCancelled();
      if (!this.options.projects.get(run.projectId)) throw new DOMException('Project deleted', 'AbortError');
      const discoveredProjects = candidateContext?.map((candidate) => ({
        rootPath: candidate.rootPath,
        displayName: candidate.displayName,
        score: candidate.score,
        projectKind: candidate.projectKind,
        ...(candidate.lastActiveAt ? { lastActiveAt: candidate.lastActiveAt } : {}),
        evidence: candidate.evidence,
      }));
      const baseResult = {
        ...analysis.result,
        investigation: {
          id: investigation.investigation.id,
          hypotheses: investigation.investigation.plan.hypotheses,
          questions: investigation.investigation.plan.questions,
          toolCallCount: investigation.investigation.toolCallCount,
          contentCharsRead: investigation.investigation.contentCharsRead,
          degraded: investigation.degraded,
        },
        ...(discoveredProjects?.length ? { discoveredProjects } : {}),
      };
      signal.throwIfAborted();
      if (approvedSource && (getUnderstandingSourceGrant(approvedSource.id)?.status !== 'active'
        || getUnderstandingSourceGrant(approvedSource.id)?.processingPolicy !== approvedSource.processingPolicy)) {
        throw new Error('Work folder authorization was revoked during analysis.');
      }
      const workThreads = persistWorkThreadsFromDiscovery({
        projectId: run.projectId,
        result: baseResult,
        snapshot: investigatedSnapshot,
        evidence: unifiedEvidence,
      });
      const knowledgeCandidates = (run.mode === 'background' ? [] : workThreads).map((thread) => (
        persistWorkKnowledge({
          canonicalKey: `work-knowledge:${thread.canonicalKey}`,
          title: thread.title,
          summary: thread.summary,
          horizon: thread.horizon,
          confidence: thread.confidence,
          scope: { type: 'project', id: run.projectId },
          evidenceRefs: thread.evidenceIds,
        })
      ));
      const analyzedResult = {
        ...baseResult,
        ...(workThreads.length ? { workThreads } : {}),
        ...(knowledgeCandidates.length ? { knowledgeCandidates } : {}),
      };
      const result = run.mode === 'background'
        ? { ...analyzedResult, profileCandidates: [] }
        : this.persistProfileCandidates(run, analyzedResult);
      if (run.mode === 'background') {
        const uncertaintyTitle = /[\u4e00-\u9fff]/.test(result.projectSummary) ? '待确认：' : 'Unconfirmed:';
        saveProjectUnderstandingOverview({
          projectId: run.projectId,
          content: [result.projectSummary, result.currentState,
            ...(result.uncertainties.length ? [uncertaintyTitle, ...result.uncertainties.map((item) => `- ${item}`)] : []),
          ].join('\n\n'),
          evidenceRefs: unifiedEvidence.map((item) => item.id),
        });
      }
      current = updateWorkDiscoveryRun(run.id, { status: 'analyzing', stage: 'next_steps' })!;
      this.publish(current);
      if (run.mode !== 'background') await this.options.sessions.appendTranscriptCustomMessageEntry(run.conversationId, {
        customType: 'work-discovery-result',
        content: workDiscoveryResultMarkdown(result),
        display: true,
        details: { runId: run.id, result },
      });
      const project = this.options.projects.get(run.projectId);
      if (run.mode !== 'background') await this.options.sessions.updateSessionMetadata(run.conversationId, {
        name: project ? `Continue work on ${project.name}` : 'Continue recent work',
        hiddenFromSessionList: false,
      });
      if (approvedSource) {
        try {
          const preview = await previewWorkDiscoveryRoot(run.rootPath);
          signal.throwIfAborted();
          if (getUnderstandingSourceGrant(approvedSource.id)?.status !== 'active') {
            throw new Error('Work folder authorization was revoked.');
          }
          upsertWorkDiscoveryDirectorySource({
            rootPath: preview.canonicalRootPath,
            displayName: preview.displayName,
            fingerprint: preview.fingerprint,
            scanned: true,
          });
        } catch (error) {
          log.debug({ err: error, runId: run.id, phase: 'source_fingerprint' }, 'Work source fingerprint update failed');
        }
      }
      signal.throwIfAborted();
      current = updateWorkDiscoveryRun(run.id, {
        status: 'completed',
        stage: 'next_steps',
        result,
        completedAt: Date.now(),
      })!;
      updateWorkDiscoverySourceRefreshForRun(run.id, 'completed');
      this.activity.record({
        type: 'work_discovery.completed',
        primaryObject: { kind: 'project', id: run.projectId, title: project?.name },
        actor: { kind: 'agent', agentId: run.agentId, conversationId: run.conversationId },
        initiator: { kind: 'user', conversationId: run.conversationId },
        source: { kind: 'system', runId: run.id },
        payload: {
          policyVersion: run.scanPolicyVersion,
          suggestionCount: result.suggestions.length,
          lowConfidence: result.lowConfidence === true,
        },
        scopes: [
          { scopeKind: 'project', scopeId: run.projectId, reason: 'object_owner' },
          { scopeKind: 'session', scopeId: run.conversationId, reason: 'runtime_context' },
        ],
      });
      this.publish(current);
      if (run.mode !== 'background') this.options.emit('session.transcript_updated', { key: run.conversationId });
      log.info({ runId: run.id, projectId: run.projectId, conversationId: run.conversationId, durationMs: Date.now() - startedAt }, 'Work discovery completed');
    } catch (error) {
      if (run.mode === 'background' && this.stopped && this.options.projects.get(run.projectId)
        && getWorkDiscoveryRun(run.id)?.status !== 'canceled') {
        updateWorkDiscoveryRun(run.id, { status: 'queued', errorCode: undefined, errorMessage: undefined });
        return;
      }
      const canceled = (signal.aborted && signal.reason?.name !== 'TimeoutError') || (error instanceof DOMException && error.name === 'AbortError')
        || (run.mode === 'background' && (getWorkDiscoveryRun(run.id)?.status === 'canceled' || !this.options.projects.get(run.projectId)));
      const code = canceled ? 'canceled' : errorCode(error);
      const message = canceled ? 'Analysis canceled' : error instanceof Error ? error.message : String(error);
      const current = updateWorkDiscoveryRun(run.id, {
        status: canceled ? 'canceled' : 'failed',
        errorCode: code,
        errorMessage: message,
        ...(canceled ? { canceledAt: Date.now() } : { completedAt: Date.now() }),
      });
      updateWorkDiscoverySourceRefreshForRun(run.id, 'failed');
      if (current && (current.mode !== 'background' || canceled || (current.attempts ?? 0) >= 2)) this.publish(current);
      this.activity.record({
        type: canceled ? 'work_discovery.canceled' : 'work_discovery.failed',
        primaryObject: { kind: 'project', id: run.projectId },
        actor: { kind: 'system' },
        initiator: { kind: 'user', conversationId: run.conversationId },
        source: { kind: 'system', runId: run.id },
        visibility: 'audit',
        payload: { errorCode: code },
        scopes: [
          { scopeKind: 'project', scopeId: run.projectId, reason: 'object_owner' },
          { scopeKind: 'session', scopeId: run.conversationId, reason: 'runtime_context' },
        ],
      });
      log.warn({ err: error, runId: run.id, projectId: run.projectId, phase: 'analysis', errorCode: code }, `Work discovery failed: ${message}`);
    } finally {
      if (run.mode !== 'background') this.abortControllers.delete(run.id);
      this.candidateContexts.delete(run.id);
      this.runLocales.delete(run.id);
    }
  }

  private persistProfileCandidates(run: WorkDiscoveryRun, result: NonNullable<WorkDiscoveryRun['result']>) {
    if (!result.profileCandidates?.length) return result;
    const profileCandidates = result.profileCandidates.flatMap((candidate) => {
      const assertion = persistUnderstandingCandidate(
        candidate,
        { type: 'global' },
        `work-discovery:${run.id}`,
      );
      return assertion ? [{ ...candidate, assertionId: assertion.id }] : [];
    });
    return { ...result, profileCandidates };
  }

  cancelRun(id: string): WorkDiscoveryRun | null {
    const run = getWorkDiscoveryRun(id);
    if (!run) return null;
    if (run.status === 'completed' || run.status === 'failed' || run.status === 'canceled') return run;
    this.abortControllers.get(id)?.abort();
    return updateWorkDiscoveryRun(id, {
      status: 'canceled',
      errorCode: 'canceled',
      errorMessage: 'Analysis canceled',
      canceledAt: Date.now(),
    });
  }

  abortDeletedProjectRuns(projectId: string, runIds: readonly string[]): void {
    if (this.options.projects.get(projectId)) return;
    for (const id of runIds) {
      const controller = this.abortControllers.get(id);
      if (controller && this.backgroundRunProjects.get(controller) === projectId && !getWorkDiscoveryRun(id)) controller.abort();
    }
  }

  retryRun(id: string): WorkDiscoveryRun | null {
    if (this.stopped) throw new Error('Work understanding is stopping');
    const run = getWorkDiscoveryRun(id);
    if (!run) return null;
    if (run.mode === 'background' && !this.options.projects.get(run.projectId)) return null;
    if (this.abortControllers.has(id)) return run;
    if (run.status !== 'failed' && run.status !== 'canceled') return run;
    const queued = updateWorkDiscoveryRun(id, {
      status: 'queued',
      stage: 'folder_structure',
      errorCode: undefined,
      errorMessage: undefined,
      completedAt: undefined,
      canceledAt: undefined,
      attempts: 0,
    });
    if (!queued) return null;
    if (queued.mode === 'background') {
      this.scheduleProjectUnderstanding(queued);
      return queued;
    }
    const controller = new AbortController();
    this.abortControllers.set(id, controller);
    if (run.source === 'onboarding_selected_directory') {
      setWorkDiscoveryOnboardingState({ status: 'in_progress', activeRunId: id });
    }
    this.publish(queued);
    this.trackExecution(this.execute(queued, controller.signal));
    return queued;
  }

  async submitRecognitionFeedback(input: {
    runId: string;
    decision: WorkDiscoveryRecognitionDecision;
    correctedIntent?: string;
  }): Promise<WorkDiscoveryRun | null> {
    const run = getWorkDiscoveryRun(input.runId);
    if (!run || run.status !== 'completed' || !run.result) return null;
    const correctedIntent = input.correctedIntent?.trim().slice(0, 2_000);
    if ((input.decision === 'corrected' || input.decision === 'different_goal') && !correctedIntent) {
      throw new Error('A corrected intent is required for this decision');
    }
    const feedback = setWorkDiscoveryFeedback({
      runId: run.id,
      recognitionDecision: input.decision,
      ...(correctedIntent ? { correctedIntent } : {}),
    });
    if ((input.decision === 'corrected' || input.decision === 'different_goal') && correctedIntent) {
      const goal = createUserGoal({
        title: correctedIntent.slice(0, 120),
        desiredOutcome: correctedIntent,
        scope: { type: 'project', id: run.projectId },
        declaredImportance: 0.9,
      });
      const now = Date.now();
      createPriorityWindow({
        targetType: 'goal', targetId: goal.id, rank: 'primary', urgency: 0.9,
        scope: { type: 'project', id: run.projectId }, validFrom: now,
        validTo: now + 30 * 86_400_000, reviewAt: now + 7 * 86_400_000,
        declaredImportance: 0.9,
      });
    }
    const investigation = getWorkUnderstandingInvestigationForRun(run.id);
    if (investigation && input.decision !== 'dismissed') {
      const observation = correctedIntent
        ? `The user explicitly stated their current intent: ${correctedIntent}`
        : 'The user explicitly confirmed the inferred current work understanding.';
      appendWorkUnderstandingEvidence({
        investigationId: investigation.id,
        projectId: run.projectId,
        sourceType: 'user_statement',
        sourceRef: `session://${createHash('sha256').update(run.conversationId).digest('hex').slice(0, 16)}/recognition`,
        observation,
        contentHash: createHash('sha256').update(observation).digest('hex'),
        observedAt: Date.now(),
        sensitivity: 'normal',
      });
    }
    if (run.source === 'onboarding_selected_directory') {
      setWorkDiscoveryOnboardingState({
        status: input.decision === 'dismissed' ? 'dismissed' : 'completed',
        activeRunId: input.decision === 'dismissed' ? null : run.id,
      });
    }
    const feedbackText = correctedIntent
      ? `The user corrected the work discovery understanding: ${correctedIntent}`
      : input.decision === 'confirmed'
        ? 'The user confirmed the work discovery understanding.'
        : 'The user left work discovery without confirming the suggested understanding.';
    await this.options.sessions.appendTranscriptContextEntry(run.conversationId, {
      text: feedbackText,
      data: {
        type: 'work_discovery_recognition_feedback',
        runId: run.id,
        decision: input.decision,
        ...(correctedIntent ? { correctedIntent } : {}),
      },
    });
    this.activity.record({
      type: `work_discovery.recognition_${input.decision}`,
      primaryObject: { kind: 'project', id: run.projectId },
      actor: { kind: 'user', conversationId: run.conversationId },
      source: { kind: 'gateway_api', runId: run.id },
      payload: {
        decision: input.decision,
        corrected: Boolean(correctedIntent),
      },
      scopes: [
        { scopeKind: 'project', scopeId: run.projectId, reason: 'object_owner' },
        { scopeKind: 'session', scopeId: run.conversationId, reason: 'runtime_context' },
      ],
    });
    this.options.emit('work-discovery.recognition-feedback', {
      runId: run.id,
      projectId: run.projectId,
      conversationId: run.conversationId,
      decision: input.decision,
    });
    return { ...run, feedback };
  }

  selectSuggestion(runId: string, suggestionId: string): WorkDiscoveryRun | null {
    const run = getWorkDiscoveryRun(runId);
    const suggestion = run?.result?.suggestions.find((item) => item.id === suggestionId);
    if (!run || !suggestion) return null;
    this.activity.record({
      type: 'work_discovery.suggestion_selected',
      primaryObject: { kind: 'project', id: run.projectId },
      actor: { kind: 'user', conversationId: run.conversationId },
      source: { kind: 'gateway_api', runId },
      payload: { suggestionId, title: suggestion.title },
      scopes: [
        { scopeKind: 'project', scopeId: run.projectId, reason: 'object_owner' },
        { scopeKind: 'session', scopeId: run.conversationId, reason: 'runtime_context' },
      ],
    });
    return run;
  }
}
