import { XopcArtifact, XopcProductReference } from './chat';
import { XopcAutomation } from './workspace';

export interface XopcAssistantWorkPresentation { status: string; }
export interface XopcAssistantWorkPrompt { id: string; }
export interface XopcAssistantWorkAttention { kind: string; }
export interface XopcAssistantWorkItem {
  id: string;
  title: string;
  phase: string;
  operationalState?: string;
  presentation?: XopcAssistantWorkPresentation;
  attention?: XopcAssistantWorkAttention;
  prompt?: XopcAssistantWorkPrompt;
  updatedAt: number;
}

export interface XopcAssistantWorkPage {
  current: XopcAssistantWorkItem[];
  inboxPendingCount?: number;
  items: XopcAssistantWorkItem[];
  total: number;
}

export interface XopcAssistantWorkGroup { id: string; items: XopcAssistantWorkItem[]; }
export interface XopcAssistantDeliveryTask { id: string; title: string; conversationId?: string; }
export interface XopcAssistantDelivery {
  id: string;
  createdAt: number;
  task?: XopcAssistantDeliveryTask;
  artifact?: XopcArtifact;
  reference?: XopcProductReference;
}
export interface XopcAssistantDeliveriesPage { items: XopcAssistantDelivery[]; nextOffset: number | null; }

export interface XopcProactiveMatter {
  id: string;
  title: string;
  goal?: string;
  notifyWhen?: string;
  status: string;
  nextCheckAt?: number | null;
  lastCheckedAt?: number | null;
  lastSummary?: string;
  deadlineAt?: number | null;
  revision?: number;
  updatedAt?: number;
}

export interface XopcProactiveOneShot {
  followUpId: string;
  status: string;
  displayState?: string;
  revision?: number;
  subject: string;
  summary?: string;
  taskId?: string;
  taskTitle?: string;
  waitSummary?: string;
  checkAt: number;
}

export interface XopcProactiveRecurring {
  id: string;
  subject: string;
  summary?: string;
  status: string;
  nextCheckAt?: number | null;
  lastCheckedAt?: number | null;
  revision: number;
}

export interface XopcProactiveFollowingSnapshot {
  matters: XopcProactiveMatter[];
  oneShot: XopcProactiveOneShot[];
  recurring: XopcProactiveRecurring[];
  waitingMatterCount: number;
  inboxPendingCount: number;
  digestBufferedCount: number;
  activeCount: number;
}

export interface XopcAutonomyPromotion {
  id: string;
  title: string;
  summary: string;
  safetyBoundary: string;
  consecutiveApprovals: number;
  status: string;
}

export interface XopcAutonomyPromotionsPage {
  items: XopcAutonomyPromotion[];
}

export type XopcFocusRuleMode = 'watch' | 'mute' | 'briefing_topic';

export interface XopcFocusRule {
  id: string;
  title: string;
  instruction: string;
  mode: XopcFocusRuleMode;
  enabled: boolean;
  revision: number;
}

export interface XopcFocusRulesPage {
  rules: XopcFocusRule[];
}

export function assistantWorkStatus(item: XopcAssistantWorkItem): string {
  return item.presentation?.status ?? item.operationalState ?? item.phase;
}

export function assistantWorkNeedsAttention(item: XopcAssistantWorkItem): boolean {
  return !!item.attention || item.presentation?.status === 'needsUser' || item.presentation?.status === 'review';
}

export function assistantPromptNeedsAttention(promptId: string, attention: XopcAssistantWorkItem[]): boolean {
  return !!promptId && !attention.some((item: XopcAssistantWorkItem): boolean => item.prompt?.id === promptId);
}

export function normalizeFocusRuleMode(mode?: string): XopcFocusRuleMode {
  if (mode === 'mute' || mode === 'briefing_topic') return mode;
  return 'watch';
}

function nonNegativeInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

export function parseProactiveFollowingSnapshot(raw?: XopcProactiveFollowingSnapshot): XopcProactiveFollowingSnapshot {
  if (!raw || !Array.isArray(raw.matters) || !Array.isArray(raw.oneShot) || !Array.isArray(raw.recurring)) {
    throw new Error('INVALID_PROACTIVE_FOLLOWING');
  }
  const matters: XopcProactiveMatter[] = [];
  for (const item of raw.matters) {
    if (!item || typeof item.id !== 'string' || !item.id.trim()) continue;
    matters.push({
      id: item.id,
      title: typeof item.title === 'string' ? item.title.trim() : '',
      goal: typeof item.goal === 'string' ? item.goal : undefined,
      notifyWhen: typeof item.notifyWhen === 'string' ? item.notifyWhen : undefined,
      status: typeof item.status === 'string' && item.status ? item.status : 'active',
      nextCheckAt: typeof item.nextCheckAt === 'number' && Number.isFinite(item.nextCheckAt) ? item.nextCheckAt : null,
      lastCheckedAt: typeof item.lastCheckedAt === 'number' && Number.isFinite(item.lastCheckedAt) ? item.lastCheckedAt : null,
      lastSummary: typeof item.lastSummary === 'string' ? item.lastSummary : '',
      deadlineAt: typeof item.deadlineAt === 'number' && Number.isFinite(item.deadlineAt) ? item.deadlineAt : null,
      revision: typeof item.revision === 'number' && Number.isFinite(item.revision) ? item.revision : 1,
      updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : undefined,
    });
  }
  const oneShot: XopcProactiveOneShot[] = [];
  for (const item of raw.oneShot) {
    if (!item || typeof item.followUpId !== 'string' || !item.followUpId.trim()) continue;
    oneShot.push({
      followUpId: item.followUpId,
      status: typeof item.status === 'string' && item.status ? item.status : 'active',
      displayState: typeof item.displayState === 'string' ? item.displayState : undefined,
      revision: typeof item.revision === 'number' && Number.isFinite(item.revision) ? item.revision : 1,
      subject: typeof item.subject === 'string' ? item.subject : '',
      summary: typeof item.summary === 'string' ? item.summary : undefined,
      taskId: typeof item.taskId === 'string' ? item.taskId : undefined,
      taskTitle: typeof item.taskTitle === 'string' ? item.taskTitle : undefined,
      waitSummary: typeof item.waitSummary === 'string' ? item.waitSummary : undefined,
      checkAt: typeof item.checkAt === 'number' && Number.isFinite(item.checkAt) ? item.checkAt : 0,
    });
  }
  const recurring: XopcProactiveRecurring[] = [];
  for (const item of raw.recurring) {
    if (!item || typeof item.id !== 'string' || !item.id.trim()) continue;
    recurring.push({
      id: item.id,
      subject: typeof item.subject === 'string' ? item.subject : '',
      summary: typeof item.summary === 'string' ? item.summary : undefined,
      status: typeof item.status === 'string' && item.status ? item.status : 'active',
      nextCheckAt: typeof item.nextCheckAt === 'number' && Number.isFinite(item.nextCheckAt) ? item.nextCheckAt : null,
      lastCheckedAt: typeof item.lastCheckedAt === 'number' && Number.isFinite(item.lastCheckedAt) ? item.lastCheckedAt : null,
      revision: typeof item.revision === 'number' && Number.isFinite(item.revision) && item.revision > 0
        ? Math.floor(item.revision) : 1,
    });
  }
  const waitingMatterCount = nonNegativeInt(raw.waitingMatterCount,
    matters.filter((item: XopcProactiveMatter): boolean => item.status === 'waiting_user').length);
  const computedActive = matters.filter((item: XopcProactiveMatter): boolean =>
    item.status === 'active' || item.status === 'waiting_user').length
    + oneShot.length
    + recurring.filter((item: XopcProactiveRecurring): boolean => item.status === 'active').length;
  return {
    matters,
    oneShot,
    recurring,
    waitingMatterCount,
    inboxPendingCount: nonNegativeInt(raw.inboxPendingCount, 0),
    digestBufferedCount: nonNegativeInt(raw.digestBufferedCount, 0),
    activeCount: nonNegativeInt(raw.activeCount, computedActive),
  };
}

export function parseAutonomyPromotionsPage(raw?: XopcAutonomyPromotionsPage): XopcAutonomyPromotion[] {
  if (!raw || !Array.isArray(raw.items)) {
    throw new Error('INVALID_AUTONOMY_PROMOTIONS');
  }
  const items: XopcAutonomyPromotion[] = [];
  for (const item of raw.items) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || typeof item.title !== 'string') continue;
    items.push({
      id: item.id,
      title: item.title.trim(),
      summary: typeof item.summary === 'string' ? item.summary.trim() : '',
      safetyBoundary: typeof item.safetyBoundary === 'string' ? item.safetyBoundary.trim() : '',
      consecutiveApprovals: nonNegativeInt(item.consecutiveApprovals, 1),
      status: typeof item.status === 'string' && item.status ? item.status : 'pending',
    });
  }
  return items;
}

export function parseFocusRulesPage(raw?: XopcFocusRulesPage): XopcFocusRule[] {
  if (!raw || !Array.isArray(raw.rules)) {
    throw new Error('INVALID_FOCUS_RULES');
  }
  const rules: XopcFocusRule[] = [];
  for (const rule of raw.rules) {
    if (!rule || typeof rule.id !== 'string' || !rule.id.trim() || typeof rule.title !== 'string') continue;
    rules.push({
      id: rule.id,
      title: rule.title.trim(),
      instruction: typeof rule.instruction === 'string' ? rule.instruction.trim() : '',
      mode: normalizeFocusRuleMode(rule.mode),
      enabled: rule.enabled !== false,
      revision: typeof rule.revision === 'number' && Number.isFinite(rule.revision) && rule.revision > 0
        ? Math.floor(rule.revision) : 1,
    });
  }
  return rules;
}

export function countFollowingBadge(
  following: XopcProactiveFollowingSnapshot | undefined,
  promotions: XopcAutonomyPromotion[],
  schedules: XopcAutomation[]
): number {
  const activeFollowing = following ? following.activeCount : 0;
  const pendingPromotions = promotions.filter((item: XopcAutonomyPromotion): boolean => item.status === 'pending').length;
  const enabledSchedules = schedules.filter((item: XopcAutomation): boolean => item.enabled).length;
  return activeFollowing + pendingPromotions + enabledSchedules;
}

function isZhLanguage(language: string): boolean {
  return language.trim().toLowerCase().startsWith('zh');
}

export function assistantNewTaskPrompt(language: string): string {
  return isZhLanguage(language) ? '帮我完成一件事：' : 'Help me get this done: ';
}

export function assistantNewFollowUpPrompt(language: string): string {
  return isZhLanguage(language)
    ? '帮我持续跟进一下「」，有进展或到时间再提醒我'
    : 'Keep following up on "", and remind me when there is an update or when it is due';
}

export function assistantNewSchedulePrompt(language: string): string {
  return isZhLanguage(language)
    ? '帮我设一个自动化：每'
    : 'Set up an automation for me: every ';
}

export function assistantAdjustFollowUpPrompt(title: string, language: string): string {
  const cleanTitle = title.trim();
  return isZhLanguage(language)
    ? '关于「' + cleanTitle + '」的跟进，我想调整为：'
    : 'For the follow-up "' + cleanTitle + '", please update it to: ';
}

export function assistantAdjustSchedulePrompt(name: string, language: string): string {
  const cleanName = name.trim();
  return isZhLanguage(language)
    ? '关于自动化「' + cleanName + '」，我想调整为：'
    : 'For the automation "' + cleanName + '", please update it to: ';
}

export function assistantAddFocusRulePrompt(language: string): string {
  return isZhLanguage(language)
    ? '以后重点帮我盯着「」相关的动态'
    : 'Keep a close watch on updates about "" for me';
}

export function resolveAssistantPromptCaretOffset(prompt: string): number | undefined {
  const pairs: string[] = ['「」', '""'];
  let earliest = -1;
  for (let i = 0; i < pairs.length; i++) {
    const index = prompt.indexOf(pairs[i]);
    if (index >= 0 && (earliest < 0 || index < earliest)) {
      earliest = index;
    }
  }
  return earliest >= 0 ? earliest + 1 : undefined;
}

export function assistantTaskStarterPrompts(language: string): string[] {
  if (isZhLanguage(language)) {
    return [
      '帮我完成一件事：整理我本周最重要的三项待办',
      '帮我完成一件事：汇总最近值得关注的进展并给出下一步建议',
    ];
  }
  return [
    'Help me get this done: organize my top three priorities for this week',
    'Help me get this done: summarize recent updates and suggest next steps',
  ];
}

export function assistantFollowingStarterPrompts(language: string): string[] {
  if (isZhLanguage(language)) {
    return [
      '帮我持续跟进一下「本周关键进度」，有进展或到时间再提醒我',
      '帮我设一个自动化：每天早上 9 点整理今日重点',
      '以后重点帮我盯着「重要邮件与截止日期」相关的动态',
    ];
  }
  return [
    'Keep following up on "key milestones this week", and remind me when there is an update or when it is due',
    'Set up an automation for me: every morning at 9:00 summarize today\'s priorities',
    'Keep a close watch on updates about "important emails and deadlines" for me',
  ];
}
