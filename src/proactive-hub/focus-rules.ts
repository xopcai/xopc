import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import type { AutomationEventEnvelope } from '../automations/domain/types.js';
import { DurableState } from '../storage/sqlite/durable-state.js';

export const FOCUS_RULES_NAMESPACE = 'proactive.focus-rules';
export const MAX_FOCUS_RULES = 30;

export const FocusRuleModeSchema = z.enum(['watch', 'mute', 'briefing_topic']);
export type FocusRuleMode = z.infer<typeof FocusRuleModeSchema>;

export const FocusRuleScopeSchema = z.enum(['global', 'project']);
export type FocusRuleScope = z.infer<typeof FocusRuleScopeSchema>;

export const ProactiveFocusRuleSchema = z.object({
  id: z.string().trim().min(1).max(120),
  ownerId: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(120),
  instruction: z.string().trim().min(1).max(600),
  mode: FocusRuleModeSchema,
  scope: FocusRuleScopeSchema.default('global'),
  projectId: z.string().trim().min(1).max(200).optional(),
  keywords: z.array(z.string().trim().min(1).max(60)).max(12).default([]),
  sources: z.array(z.string().trim().min(1).max(60)).max(8).default([]),
  enabled: z.boolean().default(true),
  revision: z.number().int().positive(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict();
export type ProactiveFocusRule = z.infer<typeof ProactiveFocusRuleSchema>;

export const CreateProactiveFocusRuleSchema = z.object({
  title: z.string().trim().min(1).max(120),
  instruction: z.string().trim().min(1).max(600),
  mode: FocusRuleModeSchema.default('watch'),
  scope: FocusRuleScopeSchema.default('global'),
  projectId: z.string().trim().min(1).max(200).optional(),
  keywords: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  sources: z.array(z.string().trim().min(1).max(60)).max(8).optional(),
  enabled: z.boolean().default(true),
}).strict();
export type CreateProactiveFocusRuleInput = z.infer<typeof CreateProactiveFocusRuleSchema>;

export const PatchProactiveFocusRuleSchema = z.object({
  expectedRevision: z.number().int().positive().optional(),
  title: z.string().trim().min(1).max(120).optional(),
  instruction: z.string().trim().min(1).max(600).optional(),
  mode: FocusRuleModeSchema.optional(),
  scope: FocusRuleScopeSchema.optional(),
  projectId: z.string().trim().min(1).max(200).nullable().optional(),
  keywords: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  sources: z.array(z.string().trim().min(1).max(60)).max(8).optional(),
  enabled: z.boolean().optional(),
}).strict();
export type PatchProactiveFocusRuleInput = z.infer<typeof PatchProactiveFocusRuleSchema>;

function storeFor(ownerId: string): DurableState<ProactiveFocusRule> {
  return new DurableState<ProactiveFocusRule>(FOCUS_RULES_NAMESPACE, ownerId);
}

const STOPWORDS = new Set([
  '关注', '重点', '提醒', '通知', '静默', '屏蔽', '忽略', '不要', '别再', '每天', '每周', '帮我', '以后', '所有', '相关',
  'watch', 'mute', 'ignore', 'focus', 'about', 'with', 'from', 'that', 'this', 'every', 'daily', 'weekly', 'please',
]);

function inferKeywords(text: string): string[] {
  const tokens = text
    .toLocaleLowerCase()
    .split(/[\s,，。！？!?：:；;()（）[\]【】/\\\-_·"“”'‘’]+/u)
    .map((tok) => tok.trim())
    .filter((tok) => tok.length >= 2 && !STOPWORDS.has(tok));
  return [...new Set(tokens)].slice(0, 8);
}

function normalizeSourceList(sources?: readonly string[]): string[] {
  return [...new Set((sources ?? []).map((s) => s.trim().toLocaleLowerCase()).filter(Boolean))].slice(0, 8);
}

export function listFocusRules(
  ownerId: string,
  options: { enabledOnly?: boolean; mode?: FocusRuleMode; projectId?: string } = {},
): ProactiveFocusRule[] {
  const all = [...storeFor(ownerId).entries()]
    .map(([, value]) => ProactiveFocusRuleSchema.safeParse(value))
    .filter((parsed): parsed is { success: true; data: ProactiveFocusRule } => parsed.success)
    .map((parsed) => parsed.data);

  return all
    .filter((rule) => (!options.enabledOnly || rule.enabled)
      && (!options.mode || rule.mode === options.mode)
      && (!options.projectId || rule.scope === 'global' || rule.projectId === options.projectId))
    .sort((left, right) => right.updatedAt - left.updatedAt || left.title.localeCompare(right.title));
}

export function getFocusRule(ownerId: string, ruleId: string): ProactiveFocusRule | undefined {
  const raw = storeFor(ownerId).get(ruleId);
  if (!raw) return undefined;
  const parsed = ProactiveFocusRuleSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function createFocusRule(
  ownerId: string,
  rawInput: CreateProactiveFocusRuleInput,
  now = Date.now(),
): ProactiveFocusRule {
  const input = CreateProactiveFocusRuleSchema.parse(rawInput);
  const existing = listFocusRules(ownerId);
  if (existing.length >= MAX_FOCUS_RULES) {
    throw new Error(`Maximum of ${MAX_FOCUS_RULES} focus rules reached`);
  }
  const keywords = input.keywords?.length
    ? [...new Set(input.keywords.map((kw) => kw.trim().toLocaleLowerCase()).filter(Boolean))].slice(0, 12)
    : inferKeywords(`${input.title} ${input.instruction}`);
  const rule: ProactiveFocusRule = {
    id: `focus-${randomUUID().slice(0, 12)}`,
    ownerId,
    title: input.title,
    instruction: input.instruction,
    mode: input.mode,
    scope: input.projectId ? 'project' : input.scope,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    keywords,
    sources: normalizeSourceList(input.sources),
    enabled: input.enabled,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
  storeFor(ownerId).set(rule.id, rule);
  return rule;
}

export function patchFocusRule(
  ownerId: string,
  ruleId: string,
  rawInput: PatchProactiveFocusRuleInput,
  now = Date.now(),
): ProactiveFocusRule {
  const input = PatchProactiveFocusRuleSchema.parse(rawInput);
  const current = getFocusRule(ownerId, ruleId);
  if (!current) throw new Error('Focus rule not found');
  if (input.expectedRevision !== undefined && current.revision !== input.expectedRevision) {
    throw new Error('Focus rule revision conflict');
  }
  const nextProjectId = input.projectId === null ? undefined : (input.projectId ?? current.projectId);
  const nextTitle = input.title ?? current.title;
  const nextInstruction = input.instruction ?? current.instruction;
  const nextKeywords = input.keywords !== undefined
    ? [...new Set(input.keywords.map((kw) => kw.trim().toLocaleLowerCase()).filter(Boolean))].slice(0, 12)
    : (input.title !== undefined || input.instruction !== undefined)
      ? inferKeywords(`${nextTitle} ${nextInstruction}`)
      : current.keywords;

  const { projectId: _prevProjectId, ...currentWithoutProject } = current;
  const updated: ProactiveFocusRule = {
    ...currentWithoutProject,
    title: nextTitle,
    instruction: nextInstruction,
    mode: input.mode ?? current.mode,
    scope: nextProjectId ? 'project' : (input.scope ?? 'global'),
    ...(nextProjectId ? { projectId: nextProjectId } : {}),
    keywords: nextKeywords,
    sources: input.sources !== undefined ? normalizeSourceList(input.sources) : current.sources,
    enabled: input.enabled ?? current.enabled,
    revision: current.revision + 1,
    updatedAt: now,
  };
  storeFor(ownerId).set(updated.id, updated);
  return updated;
}

export function deleteFocusRule(ownerId: string, ruleId: string): boolean {
  const store = storeFor(ownerId);
  if (!store.get(ruleId)) return false;
  store.delete(ruleId);
  return true;
}

function sourceMatchesRule(ruleSources: readonly string[], eventSource: string, eventType: string): boolean {
  if (ruleSources.length === 0) return true;
  const haystack = `${eventSource} ${eventType}`.toLocaleLowerCase();
  return ruleSources.some((src) => {
    const normalized = src.replace(/_/gu, ':');
    return haystack.includes(src) || haystack.includes(normalized);
  });
}

function eventText(event: Pick<AutomationEventEnvelope, 'source' | 'type' | 'payload'>): string {
  const parts = [event.source, event.type];
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
  for (const key of ['title', 'subject', 'summary', 'sender', 'repositoryName', 'folderName', 'url', 'description', 'notes']) {
    const value = (payload as Record<string, unknown>)[key];
    if (typeof value === 'string' && value.trim()) parts.push(value);
  }
  return parts.join(' ').toLocaleLowerCase();
}

function ruleMatchesEvent(
  rule: ProactiveFocusRule,
  event: Pick<AutomationEventEnvelope, 'source' | 'type' | 'payload'>,
  matchedProjectId?: string,
): boolean {
  if (!rule.enabled) return false;
  if (rule.scope === 'project' && rule.projectId && rule.projectId !== matchedProjectId) {
    return false;
  }
  if (!sourceMatchesRule(rule.sources, event.source, event.type)) return false;
  if (rule.keywords.length === 0) {
    return rule.sources.length > 0;
  }
  const haystack = eventText(event);
  return rule.keywords.some((kw) => haystack.includes(kw.toLocaleLowerCase()));
}

/**
 * 0-Token deterministic Gate 1 evaluation of user Focus Rules.
 * Explicit `mute` rules take precedence over `watch` rules to prevent notification fatigue.
 */
export function evaluateFocusRulesForEvent(
  ownerId: string,
  event: Pick<AutomationEventEnvelope, 'source' | 'type' | 'payload'>,
  matchedProjectId?: string,
): { action: 'drop' | 'force_scout' | 'none'; matchedRule?: ProactiveFocusRule } {
  let rules: ProactiveFocusRule[];
  try {
    rules = listFocusRules(ownerId, { enabledOnly: true });
  } catch {
    return { action: 'none' };
  }
  if (rules.length === 0) return { action: 'none' };

  for (const rule of rules) {
    if (rule.mode === 'mute' && ruleMatchesEvent(rule, event, matchedProjectId)) {
      return { action: 'drop', matchedRule: rule };
    }
  }
  for (const rule of rules) {
    if (rule.mode === 'watch' && ruleMatchesEvent(rule, event, matchedProjectId)) {
      return { action: 'force_scout', matchedRule: rule };
    }
  }
  return { action: 'none' };
}

export function summarizeFocusRulesForPrompt(ownerId: string, projectId?: string): string[] {
  try {
    return listFocusRules(ownerId, { enabledOnly: true, projectId })
      .slice(0, 12)
      .map((rule) => `[${rule.mode}] ${rule.title}: ${rule.instruction}`);
  } catch {
    return [];
  }
}
