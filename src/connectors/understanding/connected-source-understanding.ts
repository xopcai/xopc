import { createHash } from 'node:crypto';

import { consentFilteredText } from '../../user-context/sources/consent-fields.js';
import type { Config } from '../../config/schema.js';
import type { KnowledgeSourceItem } from '../../knowledge/types.js';
import { getMemoryFileStore } from '../../memory-store/index.js';
import {
  finishContextExtractionRun,
  getKnowledgeSourceItem,
  listKnowledgeSourceItems,
  type ContextExtractionOutput,
} from '../../storage/sqlite/index.js';
import { getActiveUnderstandingConsent } from '../../user-context/sources/consent-repository.js';
import { getUnderstandingSourceRun } from '../../user-context/sources/repository.js';
import type { UnderstandingConsentReceipt, UnderstandingSourceItem } from '../../user-context/sources/types.js';
import { createLogger } from '../../utils/logger.js';
import { recordConnectedSourceObservations } from './connected-source-observations.js';
import { allowsRemoteSourceProcessing, claimRegisteredExtraction } from './extraction-registry.js';
import { buildConnectorSignalSummary } from './signal-summary.js';
import {
  analyzeUnderstandingSources,
  type CalibrationQuestion,
  type WorkDiscoveryProfileCandidate,
  type WritingStyleCandidate,
} from './understanding-analyzer.js';

const MAX_CONNECTED_ITEMS = 300;
const MAX_SUMMARY_SCAN_ITEMS = 500;
const log = createLogger('ConnectedSourceUnderstanding');
const PII_PATTERN = /\b(?:\d{3}-\d{2}-\d{4}|(?:\+?\d[\d\s\-()]{8,}\d)|(?:sk-|ghp_|gho_|xox[baprs]-|AIza)[A-Za-z0-9_-]{10,}|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/i;
const PRIVATE_RELATIONSHIP_RE = /\b(wife|husband|spouse|girlfriend|boyfriend|partner|lover|divorce|dating|therapist|psychiatrist|family member|mother|father|son|daughter)\b|妻子|丈夫|配偶|女友|男友|伴侣|离婚|恋爱|心理医生|母亲|父亲|儿子|女儿/i;

type ExtractionOutput = Omit<ContextExtractionOutput, 'id' | 'runId' | 'ordinal' | 'createdAt'>;

function evidenceKey(sourceInstanceId: string, evidenceRefs: string[]): string {
  const fingerprint = createHash('sha256').update([...evidenceRefs].sort().join('\n')).digest('hex').slice(0, 24);
  return `connected-thread:${sourceInstanceId}:${fingerprint}`;
}

function normalizedValue(item: KnowledgeSourceItem): Record<string, unknown> {
  if (!item.normalizedText) return {};
  try {
    const value = JSON.parse(item.normalizedText) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function itemType(value: string): UnderstandingSourceItem['type'] {
  if (value === 'email') return 'mail';
  if (value === 'calendar_event') return 'calendar_event';
  if (value === 'external_task') return 'task';
  if (value === 'development_activity' || value === 'repository') return 'code_activity';
  return 'document';
}

function timestamp(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function itemsAllowedByConsent(
  items: UnderstandingSourceItem[],
  consent: UnderstandingConsentReceipt | undefined,
): UnderstandingSourceItem[] {
  if (!consent) return [];
  const allowed = new Set(consent.allowedFields);
  return items.map((item) => {
    const filteredText = consentFilteredText(item.text, allowed);
    return ({
    id: item.id,
    sourceId: item.sourceId,
    type: item.type,
    title: allowed.has('title') ? item.title : item.type,
    ...(filteredText ? { text: filteredText } : {}),
    ...(allowed.has('owner_activity') ? { ownerAttribution: item.ownerAttribution } : { ownerAttribution: 'unknown' }),
    ...(allowed.has('timestamps') && item.occurredAt !== undefined ? { occurredAt: item.occurredAt } : {}),
    ...(allowed.has('timestamps') && item.modifiedAt !== undefined ? { modifiedAt: item.modifiedAt } : {}),
    ...(allowed.has('timestamps') && item.startsAt !== undefined ? { startsAt: item.startsAt } : {}),
    ...(allowed.has('timestamps') && item.endsAt !== undefined ? { endsAt: item.endsAt } : {}),
    ...(allowed.has('status') && item.group ? { group: item.group } : {}),
    evidenceRef: item.evidenceRef,
    sensitivity: item.sensitivity,
    });
  });
}

function itemPriority(item: KnowledgeSourceItem): number {
  if (item.itemType === 'connected_content') return 4;
  if (item.metadata.actorAttributed === true && item.metadata.automated !== true) return 3;
  if (item.metadata.automated !== true) return 2;
  return 1;
}

export function connectedItemsForUnderstanding(items: KnowledgeSourceItem[]): UnderstandingSourceItem[] {
  return [...items]
    .filter((item) => item.metadata.declined !== true)
    .sort((left, right) => {
      const priorityDiff = itemPriority(right) - itemPriority(left);
      if (priorityDiff !== 0) return priorityDiff;
      const rightTs = timestamp(right.occurredAt) ?? timestamp(right.sourceUpdatedAt) ?? 0;
      const leftTs = timestamp(left.occurredAt) ?? timestamp(left.sourceUpdatedAt) ?? 0;
      return rightTs - leftTs;
    })
    .slice(0, MAX_CONNECTED_ITEMS).flatMap((item) => {
    const value = normalizedValue(item);
    const toolkit = text(item.metadata.toolkit)?.toLowerCase();
    const title = text(value.title) ?? text(value.subject) ?? text(value.fullName)
      ?? text(value.repository) ?? `${text(item.metadata.toolkit) ?? 'Connected source'} ${item.itemType}`;
    const normalizedText = item.normalizedText?.trim();
    if (!title && !normalizedText) return [];
    return [{
      id: item.id,
      sourceId: toolkit ? `connector:${toolkit}` : 'connected-work',
      type: itemType(item.itemType),
      title,
      ...(normalizedText ? { text: normalizedText.slice(0, 24_000) } : {}),
      ...(toolkit ? { group: toolkit } : {}),
      ...(timestamp(item.occurredAt) ? { occurredAt: timestamp(item.occurredAt) } : {}),
      ...(timestamp(item.sourceUpdatedAt) ? { modifiedAt: timestamp(item.sourceUpdatedAt) } : {}),
      ownerAttribution: item.metadata.actorAttributed === true ? 'user' : 'shared',
      sensitivity: item.sensitivity,
      evidenceRef: `knowledge-source://${item.id}`,
    } satisfies UnderstandingSourceItem];
    });
}

type PortraitCandidate = WorkDiscoveryProfileCandidate & {
  category: 'role' | 'responsibility' | 'capability' | 'preference' | 'routine' | 'communication' | 'relationship';
};

function isPortraitCandidate(candidate: WorkDiscoveryProfileCandidate): candidate is PortraitCandidate {
  return candidate.category === 'role'
    || candidate.category === 'responsibility'
    || candidate.category === 'capability'
    || candidate.category === 'preference'
    || candidate.category === 'routine'
    || candidate.category === 'communication'
    || candidate.category === 'relationship';
}

export function resolveUnderstandingLocale(config: Config): string | undefined {
  const responseLanguage = config.userContext.preferences.responseLanguage;
  return responseLanguage === 'zh-CN' || responseLanguage === 'en' ? responseLanguage : undefined;
}

export function containsSensitivePii(value: string): boolean {
  return PII_PATTERN.test(value);
}

function expandEvidenceRefs(
  refs: readonly string[] | undefined,
  byRef: ReadonlyMap<string, UnderstandingSourceItem>,
  summaryRefExpansions?: ReadonlyMap<string, UnderstandingSourceItem[]>,
): UnderstandingSourceItem[] {
  const deduped = new Map<string, UnderstandingSourceItem>();
  for (const ref of refs ?? []) {
    const expanded = summaryRefExpansions?.get(ref);
    if (expanded?.length) {
      for (const item of expanded) deduped.set(item.evidenceRef, item);
      continue;
    }
    const direct = byRef.get(ref);
    if (direct && !direct.group?.endsWith(':signal-summary')) {
      deduped.set(direct.evidenceRef, direct);
    }
  }
  return [...deduped.values()];
}

function durableEvidence(
  candidate: PortraitCandidate,
  items: Map<string, UnderstandingSourceItem>,
  summaryRefExpansions?: ReadonlyMap<string, UnderstandingSourceItem[]>,
) {
  const evidence = expandEvidenceRefs(candidate.evidenceRefs, items, summaryRefExpansions);
  const required = candidate.category === 'routine' ? 3 : 2;
  const dates = new Set(evidence.map((item) => item.occurredAt ?? item.modifiedAt)
    .filter((value): value is number => value !== undefined)
    .map((value) => new Date(value).toISOString().slice(0, 10)));
  return candidate.confidence === 'high' && evidence.every((item) => item.ownerAttribution === 'user')
    && evidence.length >= required && dates.size >= required ? evidence : [];
}

function candidatePolicy(candidate: PortraitCandidate): {
  domain: 'identity' | 'goals' | 'capabilities' | 'preferences' | 'behavior' | 'relationships';
  sensitivity: 'normal' | 'personal' | 'regulated';
  sensitivityCategories: Array<'health' | 'financial' | 'political' | 'religious' | 'sexuality' | 'trauma' | 'credential'>;
} {
  const statement = candidate.statement.toLocaleLowerCase();
  const categories = [
    ['health', /\b(health|medical|diagnos|medication|therapy|disability)\b|健康|疾病|诊断|用药|治疗|残疾/i],
    ['financial', /\b(salary|income|debt|bank|account balance|credit card)\b|工资|收入|债务|银行|余额|信用卡/i],
    ['political', /\b(political|party|election|vote[dr]?)\b|政治|政党|选举|投票/i],
    ['religious', /\b(religio|church|mosque|temple|faith)\b|宗教|教会|清真寺|寺庙|信仰/i],
    ['sexuality', /\b(sexual|orientation|gender identity)\b|性取向|性别认同/i],
    ['trauma', /\b(trauma|abuse|assault)\b|创伤|虐待|侵害/i],
    ['credential', /\b(password|secret key|api key|token)\b|密码|密钥|令牌/i],
  ] as const;
  const sensitivityCategories = categories.filter(([, pattern]) => pattern.test(statement)).map(([name]) => name);
  return {
    domain: candidate.category === 'role' ? 'identity'
      : candidate.category === 'responsibility' ? 'goals'
        : candidate.category === 'capability' ? 'capabilities'
          : candidate.category === 'routine' ? 'behavior'
            : candidate.category === 'relationship' ? 'relationships' : 'preferences',
    sensitivity: sensitivityCategories.length
      ? sensitivityCategories.includes('health') || sensitivityCategories.includes('financial') ? 'regulated' : 'personal'
      : 'normal',
    sensitivityCategories,
  };
}

export function connectedProfileSection(category: PortraitCandidate['category']): string {
  switch (category) {
    case 'role': return 'Role';
    case 'responsibility': return 'Responsibilities';
    case 'capability': return 'Capabilities';
    case 'preference': return 'Preferences';
    case 'routine': return 'Routines';
    case 'communication': return 'Communication';
    case 'relationship': return 'Collaborators';
  }
}

export async function upsertConnectedMemoryEntry(input: {
  target: string;
  section: string;
  content: string;
  sourceRef: string;
  reason: string;
  pinned?: boolean;
  date?: string;
}): Promise<{ entryId?: string; created: boolean; updated: boolean; suppressed: boolean }> {
  const store = getMemoryFileStore();
  const normalizedContent = input.content.trim();
  if (!normalizedContent) {
    return { created: false, updated: false, suppressed: false };
  }
  const resolved = store.resolveTargetDocPath(input.target);
  const existingDoc = store.readDocByPath(resolved.relPath);
  const existing = existingDoc?.entries.find((entry) => entry.sourceRef === input.sourceRef);

  if (existing && existingDoc) {
    if (existing.origin === 'explicit' || existing.origin === 'manual') {
      return { entryId: existing.entryKey, created: false, updated: false, suppressed: false };
    }
    if (existing.cleanText.trim() === normalizedContent) {
      return { entryId: existing.entryKey, created: false, updated: false, suppressed: false };
    }
    const receipt = await store.patchDoc(
      existingDoc.docId,
      {
        action: 'replace',
        entryKey: existing.entryKey,
        content: normalizedContent,
        origin: 'learned',
        sourceRef: input.sourceRef,
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        ...(input.date ? { date: input.date } : {}),
      },
      { actor: 'background_learn', reason: input.reason },
    );
    if (receipt.status === 'suppressed') {
      return { created: false, updated: false, suppressed: true };
    }
    const refreshed = store.readDocByPath(resolved.relPath)?.entries.find((entry) => entry.sourceRef === input.sourceRef);
    return {
      entryId: refreshed?.entryKey ?? existing.entryKey,
      created: false,
      updated: receipt.status === 'updated' || receipt.status === 'saved',
      suppressed: false,
    };
  }

  const receipt = await store.patchTarget(
    input.target,
    {
      action: 'add',
      section: input.section,
      content: normalizedContent,
      origin: 'learned',
      sourceRef: input.sourceRef,
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
      ...(input.date ? { date: input.date } : {}),
    },
    { actor: 'background_learn', reason: input.reason },
  );
  if (receipt.status === 'suppressed') {
    return { created: false, updated: false, suppressed: true };
  }
  const inserted = store.readDocByPath(resolved.relPath)?.entries.find((entry) => entry.sourceRef === input.sourceRef);
  return {
    entryId: inserted?.entryKey ?? receipt.docId,
    created: receipt.status === 'saved',
    updated: receipt.status === 'saved' || receipt.status === 'updated',
    suppressed: false,
  };
}

export async function persistConnectedWritingPreference(input: {
  pref: WritingStyleCandidate;
  evidenceItems: UnderstandingSourceItem[];
  sourceItemsByRef: ReadonlyMap<string, KnowledgeSourceItem>;
  sourceInstanceId: string;
  consentReceipt: UnderstandingConsentReceipt;
}): Promise<{ entryId?: string; created: boolean; updated: boolean }> {
  const ownerEvidence = input.evidenceItems.filter((item) => item.ownerAttribution === 'user');
  if (!ownerEvidence.length || containsSensitivePii(input.pref.statement)) {
    return { created: false, updated: false };
  }
  const persisted = await upsertConnectedMemoryEntry({
    target: 'topic:writing-preferences',
    section: 'Writing Style',
    content: input.pref.statement,
    sourceRef: `connector://writing/${input.pref.dimension}`,
    reason: `Connected writing preference (${input.sourceInstanceId})`,
  });
  return {
    entryId: persisted.entryId,
    created: persisted.created,
    updated: persisted.updated,
  };
}

export async function deriveConnectedSourceUnderstanding(input: {
  config: Config;
  agentId: string;
  sourceInstanceId: string;
  sourceItemIds: string[];
  sourceRunId: string;
  processingPolicy: 'local_only' | 'remote_allowed';
  analyze?: typeof analyzeUnderstandingSources;
  batchOrdinal?: number;
  assertAuthorized?: () => void;
}): Promise<{
  created: number;
  knowledgeCount: number;
  status: 'completed' | 'partial' | 'failed';
  error?: string;
  calibrationQuestions?: CalibrationQuestion[];
}> {
  const uniqueIds = [...new Set(input.sourceItemIds)];
  if (uniqueIds.length > MAX_CONNECTED_ITEMS) {
    let created = 0, knowledgeCount = 0;
    let status: 'completed' | 'partial' | 'failed' = 'completed';
    for (let offset = 0; offset < uniqueIds.length; offset += MAX_CONNECTED_ITEMS) {
      const batch = await deriveConnectedSourceUnderstanding({ ...input,
        sourceItemIds: uniqueIds.slice(offset, offset + MAX_CONNECTED_ITEMS), batchOrdinal: offset / MAX_CONNECTED_ITEMS });
      created += batch.created; knowledgeCount += batch.knowledgeCount;
      if (batch.status !== 'completed') status = 'partial';
    }
    return { created, knowledgeCount, status };
  }
  const sourceItems = uniqueIds
    .flatMap((itemId) => getKnowledgeSourceItem(itemId) ?? [])
    .filter((item) => item.sourceInstanceId === input.sourceInstanceId
      && item.metadata.agentId === input.agentId && !item.deletedAt);
  const items = connectedItemsForUnderstanding(sourceItems);
  if (!items.length) {
    log.info({
      sourceRunId: input.sourceRunId,
      sourceInstanceId: input.sourceInstanceId,
      sourceItemCount: 0,
      reason: 'no_changed_items',
    }, 'Connected source semantic analysis skipped');
    return { created: 0, knowledgeCount: 0, status: 'completed' };
  }
  const sourceRun = getUnderstandingSourceRun(input.sourceRunId);
  const consentReceipt = sourceRun
    ? getActiveUnderstandingConsent(sourceRun.grantId) ?? undefined
    : undefined;
  const allowPersonal = input.config.userContext.enabled && input.config.userContext.userModel.enabled
    && input.config.userContext.userModel.writePolicy === 'allow' && consentReceipt?.purposes.includes('personalization');
  const allowWork = input.config.userContext.enabled && input.config.userContext.knowledgeMemory.enabled
    && input.config.userContext.knowledgeMemory.writePolicy === 'allow' && consentReceipt?.purposes.includes('work_assistance');
  if (!allowPersonal && !allowWork) return { created: 0, knowledgeCount: 0, status: 'completed' };
  const baseModelItems = itemsAllowedByConsent(items, consentReceipt);
  const primaryToolkit = text(sourceItems[0]?.metadata.toolkit)?.toLowerCase() ?? '';
  const retainedItems = input.batchOrdinal === undefined || input.batchOrdinal === 0
    ? listKnowledgeSourceItems({
      sourceInstanceId: input.sourceInstanceId,
      agentId: input.agentId,
      includeDeleted: false,
      limit: MAX_SUMMARY_SCAN_ITEMS,
    })
    : [];
  const summarySourcePool = retainedItems.length >= sourceItems.length ? retainedItems : sourceItems;
  const summaryResult = summarySourcePool.length >= 2 && primaryToolkit
    ? buildConnectorSignalSummary({
      toolkit: primaryToolkit,
      items: summarySourcePool,
      consent: consentReceipt,
    })
    : undefined;
  const retainedByRef = new Map<string, KnowledgeSourceItem>(
    summarySourcePool.map((item) => [`knowledge-source://${item.id}`, item]),
  );
  for (const item of sourceItems) retainedByRef.set(`knowledge-source://${item.id}`, item);
  const retainedModelItems = itemsAllowedByConsent(connectedItemsForUnderstanding(summarySourcePool), consentReceipt);
  const byRef = new Map<string, UnderstandingSourceItem>(
    retainedModelItems.map((item) => [item.evidenceRef, item]),
  );
  for (const item of baseModelItems) byRef.set(item.evidenceRef, item);
  const summaryRefExpansions = new Map<string, UnderstandingSourceItem[]>();
  const modelItems = [...baseModelItems];
  if (summaryResult?.summaryItem) {
    const backingRefs = summaryResult.ownerBackedEvidenceRefs.length
      ? summaryResult.ownerBackedEvidenceRefs
      : summaryResult.backingEvidenceRefs;
    const expanded = backingRefs.flatMap((ref) => {
      const resolved = byRef.get(ref);
      return resolved ? [resolved] : [];
    });
    if (expanded.length) {
      summaryRefExpansions.set(summaryResult.summaryItem.evidenceRef, expanded);
      byRef.set(summaryResult.summaryItem.evidenceRef, summaryResult.summaryItem);
      modelItems.push(summaryResult.summaryItem);
    }
  }
  if (allowPersonal) recordConnectedSourceObservations({
    items: sourceItems, consent: consentReceipt, sourceGrantId: sourceRun?.grantId,
  });
  const effectiveProcessingPolicy = input.processingPolicy === 'remote_allowed'
    && consentReceipt?.processingPolicy === 'remote_allowed'
    ? 'remote_allowed' as const
    : 'local_only' as const;
  const extraction = claimRegisteredExtraction({
    extractorId: 'connector-semantic',
    sourceRef: `understanding-source-run:${input.sourceRunId}${input.batchOrdinal === undefined ? '' : `:batch:${input.batchOrdinal}`}`,
    contentForHash: sourceItems.map((item) => `${item.id}:${item.contentHash}`).join('\n'),
    processingPolicy: effectiveProcessingPolicy,
    destination: 'remote_model',
  });
  if (!allowsRemoteSourceProcessing([effectiveProcessingPolicy]) || !extraction.shouldExecute) {
    return { created: 0, knowledgeCount: 0, status: 'completed' };
  }
  try {
    const locale = resolveUnderstandingLocale(input.config);
    const analysis = await (input.analyze ?? analyzeUnderstandingSources)({
      config: input.config,
      items: modelItems,
      ...(locale ? { locale } : {}),
    });
    input.assertAuthorized?.();
    const outputs: ExtractionOutput[] = [];
    let created = 0;
    for (const candidate of (allowPersonal ? analysis.profileCandidates.filter(isPortraitCandidate) : [])) {
      const policy = candidatePolicy(candidate);
      const evidenceItems = durableEvidence(candidate, byRef, summaryRefExpansions);
      const candidateKey = `connected-profile:${candidate.category}:${candidate.factKey}`;
      const blockedRelationship = candidate.category === 'relationship' && PRIVATE_RELATIONSHIP_RE.test(candidate.statement);
      if (!evidenceItems.length || !consentReceipt
        || containsSensitivePii(candidate.statement)
        || blockedRelationship
        || policy.sensitivity !== 'normal'
        || policy.sensitivityCategories.length > 0
        || !consentReceipt.allowedDomains.includes(policy.domain)
        || consentReceipt.deniedDomains.includes(policy.domain)) {
        outputs.push({ candidateKey, outcome: 'rejected' });
        continue;
      }
      const persisted = await upsertConnectedMemoryEntry({
        target: 'topic:connected-profile',
        section: connectedProfileSection(candidate.category),
        content: candidate.statement,
        sourceRef: `connector://profile/${candidate.category}/${encodeURIComponent(candidate.factKey)}`,
        reason: `Connected source insight (${input.sourceInstanceId})`,
      });
      if (persisted.created) created += 1;
      outputs.push({
        candidateKey,
        ...(persisted.entryId ? { objectType: 'assertion', objectId: persisted.entryId } : {}),
        outcome: persisted.entryId ? (persisted.updated ? 'created' : 'deduplicated') : 'rejected',
      });
    }
    if (allowPersonal && consentReceipt
      && consentReceipt.allowedDomains.includes('preferences')
      && !consentReceipt.deniedDomains.includes('preferences')) {
      for (const pref of analysis.writingPreferences ?? []) {
        const candidateKey = `connected-writing:${pref.dimension}:${pref.factKey}`;
        const evidenceItems = expandEvidenceRefs(pref.evidenceRefs, byRef, summaryRefExpansions);
        const persisted = await persistConnectedWritingPreference({
          pref,
          evidenceItems,
          sourceItemsByRef: retainedByRef,
          sourceInstanceId: input.sourceInstanceId,
          consentReceipt,
        });
        if (persisted.created) created += 1;
        outputs.push({
          candidateKey,
          ...(persisted.entryId ? { objectType: 'assertion', objectId: persisted.entryId } : {}),
          outcome: persisted.entryId ? (persisted.updated ? 'created' : 'deduplicated') : 'rejected',
        });
      }
    }
    let knowledgeCount = 0;
    for (const thread of analysis.workThreadCandidates) {
      const expandedEvidence = expandEvidenceRefs(thread.evidenceRefs, byRef, summaryRefExpansions);
      const evidenceRefs = expandedEvidence.map((item) => item.evidenceRef);
      const candidateKey = evidenceKey(input.sourceInstanceId, evidenceRefs);
      if (!evidenceRefs.length || containsSensitivePii(thread.title) || containsSensitivePii(thread.summary)) {
        outputs.push({ candidateKey, outcome: 'rejected' });
        continue;
      }
      const goalEvidence = expandedEvidence.filter((item) => item.ownerAttribution === 'user');
      if (allowPersonal && consentReceipt?.allowedDomains.includes('goals')
        && !consentReceipt.deniedDomains.includes('goals')
        && thread.confidence !== 'low' && goalEvidence.length) {
        const goalPersisted = await upsertConnectedMemoryEntry({
          target: 'topic:connected-goals',
          section: 'Active Goals',
          content: `${thread.title}: ${thread.summary}`,
          sourceRef: `connector://goal/${encodeURIComponent(thread.topicKey)}`,
          reason: `Connected goal state (${input.sourceInstanceId})`,
        });
        if (goalPersisted.created) created += 1;
      }
      if (!allowWork) continue;
      const workPersisted = await upsertConnectedMemoryEntry({
        target: 'topic:work-threads',
        section: 'Work Threads',
        content: `${thread.title}: ${thread.summary}`,
        sourceRef: `connector://work-thread/${encodeURIComponent(candidateKey)}`,
        reason: `Connected work thread (${input.sourceInstanceId})`,
      });
      if (workPersisted.created) knowledgeCount += 1;
      outputs.push({
        candidateKey,
        ...(workPersisted.entryId ? { objectType: 'knowledge', objectId: workPersisted.entryId } : {}),
        outcome: workPersisted.created ? 'created' : workPersisted.entryId ? 'deduplicated' : 'rejected',
      });
    }
    finishContextExtractionRun({ runId: extraction.run.id, status: 'completed', outputs });
    const expectedSourceId = primaryToolkit ? `connector:${primaryToolkit}` : 'connected-work';
    const sourceStatus = analysis.sourceStatuses.find((item) => item.sourceId === expectedSourceId)
      ?? analysis.sourceStatuses.find((item) => item.sourceId === 'connected-work')
      ?? (analysis.sourceStatuses.length === 1 ? analysis.sourceStatuses[0] : undefined);
    const calibrationQuestions = analysis.calibrationQuestions?.length ? analysis.calibrationQuestions : undefined;
    log.info({
      sourceRunId: input.sourceRunId,
      sourceInstanceId: input.sourceInstanceId,
      sourceItemCount: sourceItems.length,
      summaryIncluded: Boolean(summaryResult?.summaryItem),
      assertionCreated: created,
      knowledgeCreated: knowledgeCount,
      writingCount: analysis.writingPreferences?.length ?? 0,
      deduplicated: outputs.filter((output) => output.outcome === 'deduplicated').length,
      rejected: outputs.filter((output) => output.outcome === 'rejected').length,
      sourceStatus: sourceStatus?.status ?? 'failed',
    }, 'Connected source semantic analysis finished');
    return {
      created,
      knowledgeCount,
      status: sourceStatus?.status ?? 'failed',
      ...(sourceStatus?.error ? { error: sourceStatus.error } : {}),
      ...(calibrationQuestions ? { calibrationQuestions } : {}),
    };
  } catch (error) {
    finishContextExtractionRun({ runId: extraction.run.id, status: 'failed', errorCode: 'extractor_failed' });
    throw error;
  }
}
