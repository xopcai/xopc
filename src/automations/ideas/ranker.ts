import {
  AutomationIdeasResponseSchema,
  type AutomationIdea,
  type AutomationIdeaCategory,
  type AutomationIdeaCategoryOption,
  type AutomationIdeaRequiredCapability,
  type AutomationIdeasResponse,
} from '@xopcai/gateway-contract';

import { CAPABILITY_META, CATEGORY_LABELS } from './catalog.js';
import type {
  AutomationIdeaCatalogEntry,
  AutomationIdeaFeedbackEntry,
  AutomationIdeaLocale,
  AutomationIdeasReadinessContext,
  ExistingAutomationSummary,
  PersonalizedAutomationIdeaEntry,
} from './types.js';

export interface BuildAutomationIdeasInput {
  locale: AutomationIdeaLocale;
  now: number;
  limit?: number;
  projectId?: string;
  projectName?: string;
  category?: AutomationIdeaCategory;
  query?: string;
  includeGraduated?: boolean;
  catalogSource: 'store' | 'cache' | 'builtin';
  catalogEntries: readonly AutomationIdeaCatalogEntry[];
  personalizedEntries?: readonly PersonalizedAutomationIdeaEntry[];
  existingAutomations?: readonly ExistingAutomationSummary[];
  feedback?: readonly AutomationIdeaFeedbackEntry[];
  readiness?: AutomationIdeasReadinessContext;
  userProfile?: {
    callName?: string;
    role?: string;
    timezone?: string;
  };
}

const CATEGORY_ORDER: readonly AutomationIdeaCategory[] = [
  'daily',
  'project',
  'review',
  'tracking',
  'learning',
  'personal',
];

function normalizeText(value: string): string {
  return value.toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
}

function interpolatePlaceholders(
  text: string,
  locale: AutomationIdeaLocale,
  projectName?: string,
): string {
  const scopeZh = projectName ? `项目「${projectName}」` : '项目';
  const scopeEn = projectName ? `project "${projectName}"` : 'project';
  return text
    .replaceAll('{{projectScopeZh}}', scopeZh)
    .replaceAll('{{projectScopeEn}}', scopeEn)
    .replaceAll('{{projectName}}', projectName ?? (locale === 'zh' ? '当前项目' : 'this project'));
}

function detectGraduatedIntentKeys(
  existingAutomations: readonly ExistingAutomationSummary[],
  catalogEntries: readonly AutomationIdeaCatalogEntry[],
  feedback: readonly AutomationIdeaFeedbackEntry[],
  now: number,
  projectId?: string,
): { graduatedIds: Set<string>; graduatedIntents: Set<string> } {
  const graduatedIds = new Set<string>();
  const graduatedIntents = new Set<string>();

  for (const entry of feedback) {
    if (entry.action === 'accept' && entry.until > now) {
      graduatedIds.add(entry.ideaId);
      if (entry.intentKey) graduatedIntents.add(entry.intentKey);
    }
  }

  const scopedAutomations = existingAutomations.filter((automation) => {
    if (!automation.enabled) return false;
    if (projectId) {
      return !automation.projectId || automation.projectId === projectId;
    }
    return !automation.projectId;
  });

  // Also detect project-specific pulse automations so personalized project_pulse:<id> graduates cleanly
  for (const automation of existingAutomations) {
    if (!automation.enabled || !automation.projectId) continue;
    const text = normalizeText([automation.name, automation.description ?? '', automation.instruction ?? ''].join(' '));
    if (/(复盘|周报|weekly|review|进展|progress)/.test(text)) {
      graduatedIntents.add(`project_pulse:${automation.projectId}`);
    }
  }

  if (scopedAutomations.length === 0) {
    return { graduatedIds, graduatedIntents };
  }

  const combinedCorpus = scopedAutomations.map((automation) => ({
    automation,
    text: normalizeText([automation.name, automation.description ?? '', automation.instruction ?? ''].join(' ')),
  }));

  for (const entry of catalogEntries) {
    if (graduatedIntents.has(entry.intentKey)) continue;
    const matched = combinedCorpus.some(({ text }) =>
      entry.dedupKeywords.some((keyword) => {
        const needle = normalizeText(keyword);
        return needle.length >= 2 && text.includes(needle);
      }),
    );
    if (matched) {
      graduatedIntents.add(entry.intentKey);
    }
  }

  return { graduatedIds, graduatedIntents };
}

function isCapabilityConnected(
  capabilityId: string,
  readiness?: AutomationIdeasReadinessContext,
): boolean {
  if (!readiness) return true;
  if (readiness.connectedCapabilities.has(capabilityId)) return true;
  switch (capabilityId) {
    case 'web_search':
      return readiness.hasWebSearch;
    case 'browser':
      return readiness.hasBrowser;
    case 'notes':
      return readiness.hasNotes;
    case 'projects':
      return readiness.hasProjects;
    case 'communication':
      return readiness.hasChannels || readiness.connectedCapabilities.has('dingtalk') || readiness.connectedCapabilities.has('feishu') || readiness.connectedCapabilities.has('slack');
    default:
      return false;
  }
}

function evaluateCapabilities(
  capabilityIds: readonly string[],
  locale: AutomationIdeaLocale,
  readiness?: AutomationIdeasReadinessContext,
): { list: AutomationIdeaRequiredCapability[]; missingExternal: AutomationIdeaRequiredCapability[] } {
  const list: AutomationIdeaRequiredCapability[] = capabilityIds.map((id) => {
    const meta = CAPABILITY_META[id];
    const connected = isCapabilityConnected(id, readiness);
    return {
      id,
      label: meta ? (locale === 'zh' ? meta.zh : meta.en) : id,
      connected,
      ...(meta?.setupHref ? { setupHref: meta.setupHref } : {}),
    };
  });
  const missingExternal = list.filter((cap) => !cap.connected && Boolean(cap.setupHref));
  return { list, missingExternal };
}

function roleMatchesAudience(role: string | undefined, audienceTags: readonly string[]): boolean {
  if (!role || audienceTags.length === 0) return false;
  const lower = role.toLocaleLowerCase();
  const tagKeywords: Record<string, RegExp> = {
    engineering: /(engineer|dev|architect|tech|sre|研发|开发|架构|程序|技术)/,
    product: /(product|pm|产品)/,
    founder: /(founder|ceo|cto|owner|创始|老板|负责)/,
    research: /(research|analyst|study|研究|分析|学术)/,
    writing: /(writ|editor|content|media|写作|编辑|内容|自媒体)/,
    sales: /(sales|bd|account|销售|商务)/,
    marketing: /(market|growth|brand|市场|营销|增长)/,
    operations: /(ops|operat|admin|运营|运维|项目经理)/,
  };
  return audienceTags.some((tag) => {
    const pattern = tagKeywords[tag];
    return pattern ? pattern.test(lower) : lower.includes(tag.toLocaleLowerCase());
  });
}

function buildReason(options: {
  locale: AutomationIdeaLocale;
  projectName?: string;
  matchedRole: boolean;
  connectedCapabilities: readonly AutomationIdeaRequiredCapability[];
  missingExternal: readonly AutomationIdeaRequiredCapability[];
  readiness?: AutomationIdeasReadinessContext;
  category: AutomationIdeaCategory;
  intentKey: string;
}): string | undefined {
  const zh = options.locale === 'zh';
  if (options.missingExternal.length > 0) {
    const names = options.missingExternal.map((cap) => cap.label).join(' / ');
    return zh ? `连接 ${names} 后即可自动运行` : `Connect ${names} to enable`;
  }
  const externalConnected = options.connectedCapabilities.filter((cap) => cap.connected && cap.setupHref);
  if (externalConnected.length > 0) {
    const names = externalConnected.map((cap) => cap.label).join(' / ');
    return zh ? `已接通 ${names}，开箱即用` : `Ready with your ${names} connection`;
  }
  if (options.projectName && options.category === 'project') {
    return zh ? `适配项目「${options.projectName}」` : `Tailored for "${options.projectName}"`;
  }
  if (options.intentKey === 'overdue_triage' && (options.readiness?.overdueTaskCount ?? 0) > 0) {
    return zh
      ? `当前有 ${options.readiness!.overdueTaskCount} 项逾期任务可清理`
      : `${options.readiness!.overdueTaskCount} overdue tasks ready to triage`;
  }
  if (options.matchedRole) {
    return zh ? '匹配你的常用工作角色' : 'Matches your work role';
  }
  if (options.intentKey === 'notes_roundup' && (options.readiness?.recentNotesCount ?? 0) > 0) {
    return zh ? '结合你最近记录的笔记推荐' : 'Based on your recent notes';
  }
  return undefined;
}

export function buildAutomationIdeas(input: BuildAutomationIdeasInput): AutomationIdeasResponse {
  const { locale, now } = input;
  const limit = Math.min(Math.max(input.limit ?? 3, 1), 6);
  const projectScoped = Boolean(input.projectId?.trim());
  const effectiveProjectName = input.projectName?.trim() || input.readiness?.recentProject?.name;
  const effectiveProjectId = input.projectId?.trim() || input.readiness?.recentProject?.id;
  const tz = input.userProfile?.timezone?.trim() || undefined;

  const feedback = input.feedback ?? [];
  const hiddenIds = new Set<string>();
  const hiddenIntents = new Set<string>();
  for (const entry of feedback) {
    if ((entry.action === 'dismiss' || entry.action === 'snooze') && entry.until > now) {
      hiddenIds.add(entry.ideaId);
      if (entry.intentKey) hiddenIntents.add(entry.intentKey);
    }
  }

  const { graduatedIds, graduatedIntents } = detectGraduatedIntentKeys(
    input.existingAutomations ?? [],
    input.catalogEntries,
    feedback,
    now,
    input.projectId,
  );

  const candidates: AutomationIdea[] = [];
  const seenIds = new Set<string>();

  // 1. Add personalized & autonomy promotion ideas first
  for (const entry of input.personalizedEntries ?? []) {
    if (entry.expiresAt && entry.expiresAt <= now) continue;
    if (projectScoped && entry.projectId && entry.projectId !== input.projectId) continue;
    if (hiddenIds.has(entry.id) || hiddenIntents.has(entry.intentKey)) continue;

    const graduated = graduatedIds.has(entry.id) || graduatedIntents.has(entry.intentKey);
    if (graduated && !input.includeGraduated) continue;

    const { list: requiredCapabilities, missingExternal } = evaluateCapabilities(
      entry.requiredCapabilities ?? [],
      locale,
      input.readiness,
    );
    const rawDraft = locale === 'zh' ? entry.draftZh : entry.draftEn;
    const activationMode = missingExternal.length > 0 ? 'connect_capability' : entry.activationMode;
    const baseScore = 100 + (entry.scoreBoost ?? 15) - (missingExternal.length > 0 ? 45 : 0) - (graduated ? 60 : 0);

    seenIds.add(entry.id);
    candidates.push({
      id: entry.id,
      intentKey: entry.intentKey,
      source: entry.source,
      category: entry.category,
      icon: entry.icon,
      title: locale === 'zh' ? entry.titleZh : entry.titleEn,
      summary: locale === 'zh' ? entry.summaryZh : entry.summaryEn,
      cadenceLabel: locale === 'zh' ? entry.cadenceLabelZh : entry.cadenceLabelEn,
      reason: locale === 'zh' ? entry.reasonZh : entry.reasonEn,
      prompt: locale === 'zh' ? entry.promptZh : entry.promptEn,
      activationMode,
      ...(rawDraft && activationMode !== 'connect_capability'
        ? {
            draft: {
              ...rawDraft,
              ...(tz ? { tz } : {}),
              ...(entry.projectId ? { projectId: entry.projectId } : {}),
            },
          }
        : {}),
      requiredCapabilities,
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
      ...(entry.projectName ? { projectName: entry.projectName } : {}),
      graduated,
      score: baseScore,
    });
  }

  const personalizedIntentKeys = new Set(candidates.map((item) => item.intentKey));

  // 2. Add Store + Built-in catalog entries ranked locally
  for (const entry of input.catalogEntries) {
    if (seenIds.has(entry.id)) continue;
    if (personalizedIntentKeys.has(entry.intentKey)) continue;
    if (projectScoped && entry.scope === 'workspace') continue;
    if (!projectScoped && entry.scope === 'project') continue;
    if (hiddenIds.has(entry.id) || hiddenIntents.has(entry.intentKey)) continue;

    const graduated = graduatedIds.has(entry.id) || graduatedIntents.has(entry.intentKey);
    if (graduated && !input.includeGraduated) continue;

    const { list: requiredCapabilities, missingExternal } = evaluateCapabilities(
      entry.requiredCapabilities,
      locale,
      input.readiness,
    );
    const matchedRole = roleMatchesAudience(input.userProfile?.role, entry.audienceTags);
    const bindProject = projectScoped || (entry.category === 'project' && Boolean(effectiveProjectName));
    const boundProjectName = bindProject ? effectiveProjectName : undefined;
    const boundProjectId = projectScoped ? input.projectId : (bindProject ? effectiveProjectId : undefined);

    let score = entry.priority;
    if (entry.source === 'store') score += 4;
    if (matchedRole) score += 10;
    if (projectScoped && entry.scope === 'both') score += 12;
    if (entry.intentKey === 'overdue_triage' && (input.readiness?.overdueTaskCount ?? 0) > 0) score += 14;
    if (entry.intentKey === 'notes_roundup' && (input.readiness?.recentNotesCount ?? 0) > 0) score += 8;
    if (requiredCapabilities.some((cap) => cap.connected && cap.setupHref)) score += 12;
    if (missingExternal.length > 0) score -= 38;
    if (graduated) score -= 60;

    const activationMode = missingExternal.length > 0 ? 'connect_capability' : entry.activationMode;
    const reason = buildReason({
      locale,
      projectName: boundProjectName,
      matchedRole,
      connectedCapabilities: requiredCapabilities,
      missingExternal,
      readiness: input.readiness,
      category: entry.category,
      intentKey: entry.intentKey,
    });

    const title = interpolatePlaceholders(entry.title, locale, boundProjectName);
    const summary = interpolatePlaceholders(entry.summary, locale, boundProjectName);
    const prompt = interpolatePlaceholders(entry.prompt, locale, boundProjectName);
    const draft = entry.draft
      ? {
          name: interpolatePlaceholders(entry.draft.name, locale, boundProjectName),
          ...(entry.draft.description
            ? { description: interpolatePlaceholders(entry.draft.description, locale, boundProjectName) }
            : {}),
          cron: entry.draft.cron,
          ...(tz ? { tz } : {}),
          cadenceLabel: entry.draft.cadenceLabel,
          instruction: interpolatePlaceholders(entry.draft.instruction, locale, boundProjectName),
          ...(boundProjectId ? { projectId: boundProjectId } : {}),
        }
      : undefined;

    seenIds.add(entry.id);
    candidates.push({
      id: entry.id,
      intentKey: entry.intentKey,
      source: entry.source,
      category: entry.category,
      icon: entry.icon,
      title,
      summary,
      cadenceLabel: entry.cadenceLabel,
      ...(reason ? { reason } : {}),
      prompt,
      activationMode,
      ...(draft ? { draft } : {}),
      requiredCapabilities,
      ...(boundProjectId ? { projectId: boundProjectId } : {}),
      ...(boundProjectName ? { projectName: boundProjectName } : {}),
      graduated,
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  // Build category counts from the full unfiltered catalog
  const categoryCounts = new Map<AutomationIdeaCategory, number>();
  for (const item of candidates) {
    categoryCounts.set(item.category, (categoryCounts.get(item.category) ?? 0) + 1);
  }
  const categories: AutomationIdeaCategoryOption[] = CATEGORY_ORDER
    .map((id) => ({
      id,
      label: locale === 'zh' ? CATEGORY_LABELS[id].zh : CATEGORY_LABELS[id].en,
      count: categoryCounts.get(id) ?? 0,
    }))
    .filter((option) => option.count > 0);

  // Filter catalog by optional category / search query
  const searchNeedle = input.query ? normalizeText(input.query) : '';
  const filteredCatalog = candidates.filter((item) => {
    if (input.category && item.category !== input.category) return false;
    if (!searchNeedle) return true;
    const haystack = normalizeText([item.title, item.summary, item.cadenceLabel, item.reason ?? ''].join(' '));
    return haystack.includes(searchNeedle);
  });

  // Select featured ideas: respect active category/query filter when provided, prioritize ready non-graduated items
  const featuredSource = input.category || searchNeedle ? filteredCatalog : candidates;
  const readyPool = featuredSource.filter((item) => !item.graduated && item.activationMode !== 'connect_capability');
  const featured: AutomationIdea[] = [];
  const featuredIds = new Set<string>();
  const usedCategories = new Set<AutomationIdeaCategory>();

  const topPersonalized = readyPool.find((item) => item.source === 'autonomy_promotion' || item.source === 'personalized');
  if (topPersonalized) {
    featured.push(topPersonalized);
    featuredIds.add(topPersonalized.id);
    usedCategories.add(topPersonalized.category);
  }

  // First pass: prefer category diversity among ready ideas
  for (const item of readyPool) {
    if (featured.length >= limit) break;
    if (featuredIds.has(item.id)) continue;
    if (usedCategories.has(item.category)) continue;
    featured.push(item);
    featuredIds.add(item.id);
    usedCategories.add(item.category);
  }

  // Second pass: fill remaining slots from ready pool
  for (const item of readyPool) {
    if (featured.length >= limit) break;
    if (featuredIds.has(item.id)) continue;
    featured.push(item);
    featuredIds.add(item.id);
  }

  // Final fallback: if user already graduated almost everything, still surface top remaining items in scope
  for (const item of featuredSource) {
    if (featured.length >= limit) break;
    if (featuredIds.has(item.id)) continue;
    featured.push(item);
    featuredIds.add(item.id);
  }

  const personalizedCount = candidates.filter(
    (item) => !item.graduated && (item.source === 'personalized' || item.source === 'autonomy_promotion'),
  ).length;

  return AutomationIdeasResponseSchema.parse({
    scope: {
      kind: projectScoped ? 'project' : 'workspace',
      ...(projectScoped && input.projectId ? { projectId: input.projectId } : {}),
      ...(projectScoped && effectiveProjectName ? { projectName: effectiveProjectName } : {}),
    },
    catalogSource: input.catalogSource,
    featured,
    catalog: filteredCatalog,
    categories,
    personalizedCount,
    generatedAt: now,
  });
}
