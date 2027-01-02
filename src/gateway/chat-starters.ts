import {
  MobileChatStartersResponseSchema,
  type MobileChatStarterCard,
  type MobileChatStarterCitation,
  type MobileChatStartersResponse,
  type ProjectOperatingView,
} from '@xopcai/gateway-contract';

import type { AutonomyPromotionProposal } from '../proactive-hub/graduated-autonomy.js';
import type { ProactiveItem } from '../proactive-hub/types.js';
import type {
  ChatStarterCatalogEntry,
  ChatStarterGraduationFlag,
  PersonalizedChatStarterEntry,
} from './chat-starters/index.js';

export interface WelcomeReadinessSnapshot {
  hasWebSearch: boolean;
  hasConnectedTools: boolean;
  hasChannels: boolean;
  hasVoice: boolean;
  hasBrowser: boolean;
  hasCustomSkills: boolean;
  hasAutomations: boolean;
  hasNotes: boolean;
  hasLocalApps: boolean;
  hasProjects: boolean;
  hasUserProfile?: boolean;
  recentProject?: { id: string; name: string };
  agentCount: number;
  hasExternalAgents?: boolean;
  detectedExternalRuntimes?: string[];
}

export interface StarterTaskSnapshot {
  taskId: string;
  title: string;
  status: 'queued' | 'running' | 'waiting_user' | 'completed' | 'failed' | 'cancelled';
  attentionSummary?: string;
  recentFailure?: string;
  nextAction?: string;
  updatedAt?: number;
  projectId?: string;
  projectName?: string;
}

export interface BuildMobileChatStartersInput {
  locale: 'zh' | 'en';
  now: number;
  limit?: number;
  projectId?: string;
  projectName?: string;
  projectOperatingView?: ProjectOperatingView;
  taskId?: string;
  taskSnapshot?: StarterTaskSnapshot;
  greeting?: {
    callName?: string;
    timezone?: string;
  };
  proactiveItems?: readonly ProactiveItem[];
  pulseDigests?: readonly ProactiveItem[];
  pendingPromotions?: readonly AutonomyPromotionProposal[];
  consumedKeys?: ReadonlySet<string>;
  readiness?: WelcomeReadinessSnapshot;
  cloudCell?: boolean;
  projectNameLookup?: (projectId: string) => string | undefined;
  catalogSource?: 'store' | 'cache' | 'builtin';
  storeCatalog?: readonly ChatStarterCatalogEntry[];
  personalizedStarters?: readonly PersonalizedChatStarterEntry[];
  connectedCapabilities?: ReadonlySet<string>;
  userRole?: string;
  exploreOffset?: number;
}

const MAX_STARTERS_LIMIT = 5;
const PULSE_DIGEST_WINDOW_MS = 24 * 60 * 60_000;

function trimTo(value: string, maxLength: number): string {
  const collapsed = value.replace(/\s+/gu, ' ').trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function normalizeDedupKey(text: string): string {
  return text.toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '').slice(0, 64);
}

function mapProactiveSource(
  source: string,
  eventType: string,
  locale: 'zh' | 'en',
): {
  sourceType: MobileChatStarterCitation['sourceType'];
  sourceLabel: string;
  iconKind: MobileChatStarterCard['iconKind'];
} {
  const lower = `${source}:${eventType}`.toLocaleLowerCase();
  if (lower.includes('gmail') || lower.includes('mail') || lower.includes('outlook')) {
    return { sourceType: 'mail', sourceLabel: locale === 'zh' ? '邮件' : 'Mail', iconKind: 'mail' };
  }
  if (lower.includes('calendar')) {
    return { sourceType: 'calendar', sourceLabel: locale === 'zh' ? '日程' : 'Calendar', iconKind: 'calendar' };
  }
  if (lower.includes('github')) {
    return { sourceType: 'github', sourceLabel: locale === 'zh' ? 'GitHub 变更' : 'GitHub', iconKind: 'code_change' };
  }
  if (lower.includes('local:git') || lower.includes('git.repo')) {
    return { sourceType: 'local_git', sourceLabel: locale === 'zh' ? '本地源码变更' : 'Local Git', iconKind: 'code_change' };
  }
  if (lower.includes('local:folder') || lower.includes('folder')) {
    return { sourceType: 'local_folder', sourceLabel: locale === 'zh' ? '本地文件夹' : 'Local folder', iconKind: 'project' };
  }
  if (lower.includes('web_watch') || lower.includes('webwatch') || lower.includes('web.')) {
    return { sourceType: 'web_watch', sourceLabel: locale === 'zh' ? '网页监测' : 'Web watch', iconKind: 'research' };
  }
  if (lower.includes('linear') || lower.includes('slack') || lower.includes('dingtalk') || lower.includes('feishu')) {
    return { sourceType: 'communication', sourceLabel: locale === 'zh' ? '外部协作' : 'Workspace', iconKind: 'integration' };
  }
  return { sourceType: 'user_model', sourceLabel: locale === 'zh' ? '上下文线索' : 'Context signal', iconKind: 'integration' };
}

function defaultProactiveCta(item: ProactiveItem, locale: 'zh' | 'en'): string {
  if (item.preparedPayload?.ctaLabel?.trim()) return trimTo(item.preparedPayload.ctaLabel, 60);
  if (item.proposedAction?.label?.trim()) return trimTo(item.proposedAction.label, 60);
  if (locale === 'zh') {
    switch (item.category) {
      case 'blocker': return '排查阻塞问题';
      case 'prepared_draft': return '审阅并完善草稿';
      case 'meeting_prep': return '准备会议要点';
      case 'folder_insight': return '核查变更影响';
      case 'pulse_digest': return '展开脉搏简报';
      default: return '评估处理方案';
    }
  }
  switch (item.category) {
    case 'blocker': return 'Investigate blocker';
    case 'prepared_draft': return 'Review prepared draft';
    case 'meeting_prep': return 'Prep meeting notes';
    case 'folder_insight': return 'Inspect changes';
    case 'pulse_digest': return 'Review pulse digest';
    default: return 'Evaluate next step';
  }
}

function buildProactivePrefillPrompt(item: ProactiveItem, locale: 'zh' | 'en', projectName?: string): string {
  if (item.preparedPayload?.discussPrompt?.trim()) {
    return item.preparedPayload.discussPrompt.trim().slice(0, 4_000);
  }
  const facts = item.preparedPayload?.verifiedFacts?.slice(0, 4) ?? [];
  const draft = item.preparedPayload?.preparedDraft?.trim();
  if (locale === 'zh') {
    const lines = [
      `围绕「${item.title}」做一次有依据的分析并给出可执行方案。`,
      `背景摘要：${item.summary}`,
    ];
    if (projectName) lines.push(`关联项目：${projectName}`);
    if (facts.length > 0) lines.push(`已核实事实：\n${facts.map((fact) => `- ${fact}`).join('\n')}`);
    if (draft) lines.push(`参考预备草稿：\n${draft.slice(0, 1_200)}`);
    lines.push('请比较可行方案、风险与下一步验证步骤；先保持只读分析，不直接修改仓库或执行外部写入。');
    return lines.join('\n\n').slice(0, 4_000);
  }
  const lines = [
    `Analyze "${item.title}" using the verified context below and propose a concrete next step.`,
    `Summary: ${item.summary}`,
  ];
  if (projectName) lines.push(`Project: ${projectName}`);
  if (facts.length > 0) lines.push(`Verified facts:\n${facts.map((fact) => `- ${fact}`).join('\n')}`);
  if (draft) lines.push(`Prepared draft:\n${draft.slice(0, 1_200)}`);
  lines.push('Compare options, risks, and minimal verification steps. Stay read-only first—do not modify repositories or trigger external writes without confirmation.');
  return lines.join('\n\n').slice(0, 4_000);
}

function cardFromProactiveItem(
  item: ProactiveItem,
  locale: 'zh' | 'en',
  projectNameLookup?: (projectId: string) => string | undefined,
): MobileChatStarterCard {
  const mapped = mapProactiveSource(item.provenance.source, item.provenance.eventType, locale);
  const projectId = item.provenance.matchedProjectId;
  const projectName = projectId ? projectNameLookup?.(projectId) : undefined;
  const taskId = item.provenance.matchedTaskId;
  const defaultHref = taskId
    ? `/tasks/${encodeURIComponent(taskId)}`
    : projectId
      ? `/projects/${encodeURIComponent(projectId)}`
      : undefined;
  const summaryText = trimTo(item.summary, 800);
  const lowerSummary = summaryText.toLocaleLowerCase();
  const groundedAnchors = (item.preparedPayload?.citationAnchors ?? [])
    .filter((entry) => {
      const anchor = entry.anchorText.trim();
      return anchor.length > 0 && lowerSummary.includes(anchor.toLocaleLowerCase());
    })
    .slice(0, 3);
  const facts = item.preparedPayload?.verifiedFacts ?? [];
  const citations: MobileChatStarterCitation[] = [];

  if (groundedAnchors.length > 0) {
    for (const entry of groundedAnchors) {
      citations.push({
        anchorText: trimTo(entry.anchorText, 120),
        sourceType: mapped.sourceType,
        sourceLabel: mapped.sourceLabel,
        excerpt: trimTo(entry.excerpt, 560),
        observedAt: item.updatedAt,
        ...(defaultHref ? { href: defaultHref } : {}),
      });
    }
  } else if (facts.length > 0) {
    for (const fact of facts.slice(0, 3)) {
      citations.push({
        anchorText: trimTo(mapped.sourceLabel, 40),
        sourceType: mapped.sourceType,
        sourceLabel: mapped.sourceLabel,
        excerpt: trimTo(fact, 560),
        observedAt: item.updatedAt,
        ...(defaultHref ? { href: defaultHref } : {}),
      });
    }
  } else {
    citations.push({
      anchorText: trimTo(mapped.sourceLabel, 40),
      sourceType: mapped.sourceType,
      sourceLabel: mapped.sourceLabel,
      excerpt: trimTo(item.provenance.reason || item.summary, 560),
      observedAt: item.updatedAt,
      ...(defaultHref ? { href: defaultHref } : {}),
    });
  }

  return {
    id: `proactive:${item.id}`,
    source: item.category === 'pulse_digest' ? 'pulse_digest' : 'proactive_inbox',
    iconKind: item.category === 'pulse_digest'
      ? 'digest'
      : item.category === 'blocker'
        ? 'risk'
        : mapped.iconKind,
    title: trimTo(item.title, 180),
    teaser: trimTo(item.summary, 240),
    summary: summaryText,
    citations,
    ctaLabel: defaultProactiveCta(item, locale),
    prefillPrompt: buildProactivePrefillPrompt(item, locale, projectName),
    ...(projectId || citations.length > 0 ? {
      contextBinding: {
        ...(projectId ? { projectId } : {}),
        ...(projectName ? { projectName } : {}),
        evidenceCount: Math.max(citations.length, item.provenance.evidenceRefs.length),
      },
    } : {}),
    ...(item.proposedAction && item.category !== 'pulse_digest' ? {
      backgroundAction: {
        kind: 'approve_proactive_item',
        targetId: item.id,
        label: trimTo(
          item.proposedAction.kind === 'create_task'
            ? (locale === 'zh' ? '转为后台任务' : 'Create background task')
            : (locale === 'zh' ? '直接采纳方案' : 'Approve prepared plan'),
          60,
        ),
      },
    } : {}),
    feedbackTarget: {
      kind: 'proactive_item',
      targetId: item.id,
    },
    expiresAt: item.validUntil,
  };
}

function cardsFromProjectOperatingView(
  view: ProjectOperatingView,
  locale: 'zh' | 'en',
): MobileChatStarterCard[] {
  const project = view.project;
  const projectName = project.name;
  const cards: MobileChatStarterCard[] = [];
  const projectHref = `/projects/${encodeURIComponent(project.id)}`;

  const blocker = view.blockers[0];
  if (blocker) {
    const detail = trimTo(blocker.detail || blocker.title, 500);
    cards.push({
      id: `project-blocker:${project.id}:${normalizeDedupKey(blocker.title)}`,
      source: 'project_context',
      iconKind: 'risk',
      title: trimTo(locale === 'zh' ? `先解除「${projectName}」当前阻塞` : `Unblock ${projectName}`, 180),
      teaser: trimTo(detail, 240),
      summary: trimTo(
        locale === 'zh'
          ? `项目「${projectName}」当前存在阻塞项：${detail}。建议先定位根因并拆解解除路径。`
          : `${projectName} currently has a blocker: ${detail}. Review the root cause and map out the unblock path.`,
        800,
      ),
      citations: [{
        anchorText: projectName,
        sourceType: 'project',
        sourceLabel: locale === 'zh' ? `项目阻塞 · ${projectName}` : `Project blocker · ${projectName}`,
        excerpt: detail,
        observedAt: project.updatedAt,
        href: projectHref,
      }],
      ctaLabel: locale === 'zh' ? '排查并解除阻塞' : 'Resolve blocker',
      prefillPrompt: locale === 'zh'
        ? `针对项目「${projectName}」的当前阻塞项「${detail}」，请先梳理触发原因、影响范围和可行的解除步骤，并给出最小验证方式；在确认前不直接修改外部状态。`
        : `For project "${projectName}", investigate the blocker "${detail}". Outline the root cause, impact scope, concrete unblock steps, and minimal verification checks before making changes.`,
      contextBinding: { projectId: project.id, projectName, evidenceCount: 1 },
    });
  }

  const failedResult = view.digest.health === 'attention'
    ? view.recentResults.find(({ receipt }) => receipt.status === 'failed' || receipt.verification.status === 'failed')
    : undefined;
  if (failedResult) {
    const detail = trimTo(failedResult.receipt.failure?.recoveryAction || failedResult.receipt.summary, 500);
    cards.push({
      id: `project-failure:${project.id}:${failedResult.taskId}`,
      source: 'project_context',
      iconKind: 'risk',
      title: trimTo(
        locale === 'zh' ? `复盘任务「${failedResult.taskTitle}」执行异常` : `Review failed run in ${failedResult.taskTitle}`,
        180,
      ),
      teaser: trimTo(detail, 240),
      summary: trimTo(
        locale === 'zh'
          ? `任务「${failedResult.taskTitle}」最近一次执行未通过验证：${detail}。可先核查失败原因再决定修复或重试。`
          : `The latest run of "${failedResult.taskTitle}" did not pass verification: ${detail}. Inspect the root cause before retrying.`,
        800,
      ),
      citations: [{
        anchorText: failedResult.taskTitle,
        sourceType: 'task',
        sourceLabel: locale === 'zh' ? '任务执行回执' : 'Task receipt',
        excerpt: detail,
        observedAt: failedResult.receipt.finalizedAt,
        href: `/tasks/${encodeURIComponent(failedResult.taskId)}`,
      }],
      ctaLabel: locale === 'zh' ? '复盘并制定修复' : 'Diagnose failure',
      prefillPrompt: locale === 'zh'
        ? `针对项目「${projectName}」中任务「${failedResult.taskTitle}」的失败回执（${detail}），分析失败根因、列出修复选项与回归检查点，先不要盲目重试。`
        : `Diagnose the failed run for task "${failedResult.taskTitle}" in project "${projectName}" (${detail}). Identify root causes, repair options, and verification checks before retrying.`,
      contextBinding: { projectId: project.id, projectName, evidenceCount: 1 },
    });
  }

  if (view.digest.recommendedAction?.trim()) {
    const action = trimTo(view.digest.recommendedAction, 500);
    cards.push({
      id: `project-next:${project.id}:${normalizeDedupKey(action)}`,
      source: 'project_context',
      iconKind: 'project',
      title: trimTo(locale === 'zh' ? `推进「${projectName}」下一步` : `Advance ${projectName}`, 180),
      teaser: trimTo(action, 240),
      summary: trimTo(
        locale === 'zh'
          ? `基于项目「${projectName}」当前进展，建议优先推进：${action}。`
          : `Based on current progress in ${projectName}, the recommended next step is: ${action}.`,
        800,
      ),
      citations: [{
        anchorText: projectName,
        sourceType: 'project',
        sourceLabel: locale === 'zh' ? `项目进展 · ${projectName}` : `Project status · ${projectName}`,
        excerpt: action,
        observedAt: project.updatedAt,
        href: projectHref,
      }],
      ctaLabel: locale === 'zh' ? '细化执行方案' : 'Plan next step',
      prefillPrompt: locale === 'zh'
        ? `结合项目「${projectName}」的现有上下文与任务状态，围绕下一步建议「${action}」制定清晰的执行步骤、交付物与验收标准。`
        : `Using the current context and task state of "${projectName}", break down the next step "${action}" into concrete actions, deliverables, and acceptance criteria.`,
      contextBinding: { projectId: project.id, projectName, evidenceCount: 1 },
    });
  }

  return cards;
}

function cardsFromTaskSnapshot(
  snapshot: StarterTaskSnapshot,
  locale: 'zh' | 'en',
): MobileChatStarterCard[] {
  const cards: MobileChatStarterCard[] = [];
  const taskTitle = trimTo(snapshot.title, 120);
  const taskHref = `/tasks/${encodeURIComponent(snapshot.taskId)}`;
  const contextBinding = {
    ...(snapshot.projectId ? { projectId: snapshot.projectId } : {}),
    ...(snapshot.projectName ? { projectName: snapshot.projectName } : {}),
    evidenceCount: 1,
  };

  if (snapshot.attentionSummary?.trim()) {
    const attention = trimTo(snapshot.attentionSummary, 500);
    cards.push({
      id: `task-attention:${snapshot.taskId}:${normalizeDedupKey(attention)}`,
      source: 'task_context',
      iconKind: 'risk',
      title: trimTo(locale === 'zh' ? `处理待确认事项：${attention}` : `Respond to pending decision: ${attention}`, 180),
      teaser: trimTo(attention, 240),
      summary: trimTo(
        locale === 'zh'
          ? `任务「${taskTitle}」当前需要处理：${attention}。先明确你的决定或补充信息，再继续推进。`
          : `Task "${taskTitle}" currently needs your input: ${attention}. Confirm your decision before continuing.`,
        800,
      ),
      citations: [{
        anchorText: taskTitle,
        sourceType: 'task',
        sourceLabel: locale === 'zh' ? `等待你的决定 · ${taskTitle}` : `Waiting for you · ${taskTitle}`,
        excerpt: attention,
        ...(snapshot.updatedAt ? { observedAt: snapshot.updatedAt } : {}),
        href: taskHref,
      }],
      ctaLabel: locale === 'zh' ? '确认并继续' : 'Review & decide',
      prefillPrompt: locale === 'zh'
        ? `任务「${taskTitle}」当前需要处理：“${attention}”。请先说明需要我决定或补充什么，再继续推进。`
        : `Task "${taskTitle}" needs attention: "${attention}". Summarize what decision or input you need from me before continuing.`,
      contextBinding,
    });
  }

  if (snapshot.recentFailure?.trim()) {
    const failure = trimTo(snapshot.recentFailure, 500);
    cards.push({
      id: `task-failure:${snapshot.taskId}:${normalizeDedupKey(failure)}`,
      source: 'task_context',
      iconKind: 'risk',
      title: trimTo(locale === 'zh' ? `恢复失败的任务：${failure}` : `Recover failed run: ${failure}`, 180),
      teaser: trimTo(failure, 240),
      summary: trimTo(
        locale === 'zh'
          ? `任务「${taskTitle}」最近一次执行失败：${failure}。先定位原因并核对修复方案，再决定是否重试。`
          : `The latest run of "${taskTitle}" failed: ${failure}. Diagnose the root cause and verify the fix before retrying.`,
        800,
      ),
      citations: [{
        anchorText: taskTitle,
        sourceType: 'task',
        sourceLabel: locale === 'zh' ? `最近失败 · ${taskTitle}` : `Recent failure · ${taskTitle}`,
        excerpt: failure,
        ...(snapshot.updatedAt ? { observedAt: snapshot.updatedAt } : {}),
        href: taskHref,
      }],
      ctaLabel: locale === 'zh' ? '排查失败原因' : 'Diagnose failure',
      prefillPrompt: locale === 'zh'
        ? `任务「${taskTitle}」最近失败：“${failure}”。请分析原因，修复可恢复的问题，并给出重试前的验证结果。`
        : `Task "${taskTitle}" recently failed: "${failure}". Analyze the cause, propose a fix for recoverable issues, and outline verification checks before retrying.`,
      contextBinding,
    });
  }

  if (snapshot.status === 'completed' || snapshot.status === 'cancelled') {
    cards.push({
      id: `task-closed:${snapshot.taskId}`,
      source: 'task_context',
      iconKind: 'digest',
      title: locale === 'zh' ? '总结结果和遗留工作' : 'Summarize outcomes and follow-ups',
      teaser: locale === 'zh' ? `复盘「${taskTitle}」的交付结论与后续动作` : `Recap completed results and remaining work for ${taskTitle}`,
      summary: trimTo(
        locale === 'zh'
          ? `任务「${taskTitle}」已结束，可快速汇总交付结果、验证证据与是否需要拆分后续任务。`
          : `Task "${taskTitle}" has finished. Summarize outcomes, verification evidence, and any follow-up work worth tracking.`,
        800,
      ),
      citations: [{
        anchorText: taskTitle,
        sourceType: 'task',
        sourceLabel: locale === 'zh' ? `已完成 · ${taskTitle}` : `Completed · ${taskTitle}`,
        excerpt: locale === 'zh' ? '梳理交付摘要、验证结论与遗留项。' : 'Summarize deliverables, verification results, and follow-up items.',
        ...(snapshot.updatedAt ? { observedAt: snapshot.updatedAt } : {}),
        href: taskHref,
      }],
      ctaLabel: locale === 'zh' ? '汇总交付结论' : 'Summarize task',
      prefillPrompt: locale === 'zh'
        ? `总结任务「${taskTitle}」的完成结果、验证证据和遗留工作，并判断是否需要创建后续任务。`
        : `Summarize the completed outcomes, verification evidence, and any remaining work for "${taskTitle}", and advise whether follow-up tasks are needed.`,
      contextBinding,
    });
  }

  if (snapshot.nextAction?.trim()) {
    const nextAction = trimTo(snapshot.nextAction, 500);
    cards.push({
      id: `task-next:${snapshot.taskId}:${normalizeDedupKey(nextAction)}`,
      source: 'task_context',
      iconKind: 'project',
      title: trimTo(locale === 'zh' ? `继续下一步：${nextAction}` : `Continue next step: ${nextAction}`, 180),
      teaser: trimTo(nextAction, 240),
      summary: trimTo(
        locale === 'zh'
          ? `任务「${taskTitle}」已有明确的下一步计划：${nextAction}。核对约束后可直接推进。`
          : `Task "${taskTitle}" has an identified next step: ${nextAction}. Confirm constraints and proceed.`,
        800,
      ),
      citations: [{
        anchorText: taskTitle,
        sourceType: 'task',
        sourceLabel: locale === 'zh' ? `已明确下一步 · ${taskTitle}` : `Next step · ${taskTitle}`,
        excerpt: nextAction,
        ...(snapshot.updatedAt ? { observedAt: snapshot.updatedAt } : {}),
        href: taskHref,
      }],
      ctaLabel: locale === 'zh' ? '推进下一步' : 'Continue step',
      prefillPrompt: locale === 'zh'
        ? `继续任务「${taskTitle}」已经明确的下一步：“${nextAction}”。请核对任务约束后直接推进。`
        : `Continue the next step for "${taskTitle}": "${nextAction}". Verify task constraints before proceeding.`,
      contextBinding,
    });
  }

  return cards;
}

function buildCloudColdStartCards(readiness: WelcomeReadinessSnapshot, locale: 'zh' | 'en'): MobileChatStarterCard[] {
  const isEstablishedUser = readiness.hasConnectedTools
    && readiness.hasNotes
    && readiness.hasAutomations
    && readiness.hasProjects;
  if (isEstablishedUser) return [];

  const definitions: Array<{ unexplored: boolean; card: MobileChatStarterCard }> = [
    {
      unexplored: !readiness.hasAutomations && !readiness.hasConnectedTools,
      card: {
        id: 'cloud:day1-concierge',
        source: 'welcome_readiness',
        iconKind: 'digest',
        title: locale === 'zh' ? '1 分钟配好你的云端助手' : 'Set up your Cloud assistant in 1 minute',
        teaser: locale === 'zh' ? '点选配置首个定时简报 + 立即试跑 + 一键连接器' : 'Tap to launch your 1st daily brief + instant test-run + 1-click connector',
        summary: locale === 'zh'
          ? '不用打字，点选卡片即可配好每天准点唤醒并推送到手机的云端简报，还能一键试跑体验首份简报并免配授权 Gmail、日历或 GitHub。'
          : 'No typing needed—pick from quick cards to launch your first auto-waking daily cloud brief, run an instant live test to your phone, and connect Gmail, Calendar, or GitHub in one click.',
        citations: [],
        ctaLabel: locale === 'zh' ? '立即点选配置' : 'Start 1-min setup',
        prefillPrompt: locale === 'zh'
          ? '帮我快速配好我的云端助手：用点选方式让我选好每天准点唤醒并推送到手机的定时简报和首个要一键连接的常用工具（Gmail / 日历 / GitHub），配好后给我一张带「立即试跑一次」和「一键授权」按钮的结果卡片。'
          : 'Set up my Cloud assistant with quick tap choices: pick my 1st auto-waking daily cloud brief and my 1st everyday connector (Gmail / Calendar / GitHub), then give me an interactive card with "Run brief now" and 1-click OAuth connect.',
        feedbackTarget: { kind: 'readiness_idea', targetId: 'cloud:day1-concierge' },
      },
    },
    {
      unexplored: !readiness.hasNotes,
      card: {
        id: 'cloud:research-note',
        source: 'welcome_readiness',
        iconKind: 'research',
        title: locale === 'zh' ? '联网深度调研并沉淀笔记' : 'Deep web research saved to Notes',
        teaser: locale === 'zh' ? '内置云端搜索，无需配置 API Key' : 'Built-in cloud search, zero setup',
        summary: locale === 'zh'
          ? '云端空间已内置实时联网搜索，无需配置任何搜索引擎 Key。现在就可以让我追踪最新行业动态并自动保存为结构化笔记。'
          : 'Your Cloud workspace includes built-in live web search with zero API key setup. Ask me to research any topic and save a structured note.',
        citations: [],
        ctaLabel: locale === 'zh' ? '开始联网调研' : 'Run web research',
        prefillPrompt: locale === 'zh'
          ? '帮我联网调研本周 AI Agent 领域最值得关注的 3 个新进展，并整理成一份结构化笔记保存下来。'
          : 'Search the web for the 3 most notable AI Agent developments this week and save a clear structured summary into my notes.',
        feedbackTarget: { kind: 'readiness_idea', targetId: 'cloud:research-note' },
      },
    },
    {
      unexplored: !readiness.hasAutomations,
      card: {
        id: 'cloud:scheduled-brief',
        source: 'welcome_readiness',
        iconKind: 'digest',
        title: locale === 'zh' ? '开启 7×24 云端定时简报' : 'Create a 24/7 cloud briefing',
        teaser: locale === 'zh' ? '休眠也会准点醒来并推送到手机' : 'Wakes automatically & pushes to mobile',
        summary: locale === 'zh'
          ? '创建定时任务后，即使云端实例处于休眠状态，也会在预定时间自动唤醒执行，并把结果摘要推送到你的手机。'
          : 'Scheduled automations automatically wake your hibernated Cloud workspace on time and deliver a concise summary notification to your phone.',
        citations: [],
        ctaLabel: locale === 'zh' ? '创建定时简报' : 'Create schedule',
        prefillPrompt: locale === 'zh'
          ? '帮我创建一个云端定时任务：每天早上 9:00 自动联网搜索 AI 行业重要热点，整理成简短摘要并推送通知给我。'
          : 'Create a daily 9:00 AM cloud schedule that searches the web for top AI news and sends a concise morning brief notification to my phone.',
        feedbackTarget: { kind: 'readiness_idea', targetId: 'cloud:scheduled-brief' },
      },
    },
    {
      unexplored: !readiness.hasConnectedTools,
      card: {
        id: 'cloud:one-click-connectors',
        source: 'welcome_readiness',
        iconKind: 'integration',
        title: locale === 'zh' ? '一键免配授权 Gmail 与日历' : 'One-click OAuth for Gmail & Calendar',
        teaser: locale === 'zh' ? '托管连接器秒级授权，无需自配密钥' : 'Managed cloud connectors, zero API keys',
        summary: locale === 'zh'
          ? '云端已预置托管连接器，支持一键 OAuth 授权接入 Gmail、Google Calendar、GitHub 等常用服务，接入后可自动汇总日程与邮件线索。'
          : 'Authorize Gmail, Google Calendar, GitHub, and more in one click via managed cloud OAuth—no developer keys or MCP config needed.',
        citations: [{
          anchorText: locale === 'zh' ? '托管连接器' : 'Managed connectors',
          sourceType: 'communication',
          sourceLabel: locale === 'zh' ? '一键连接' : 'Connections',
          excerpt: locale === 'zh' ? '在连接页面选择常用服务一键完成 OAuth 授权。' : 'Pick a managed service in Connections to authorize in one click.',
          href: '/capabilities/connections',
        }],
        ctaLabel: locale === 'zh' ? '一键连接工具' : 'Connect tools',
        navigateHref: '/capabilities/connections',
        prefillPrompt: locale === 'zh'
          ? '帮我列出当前可直接一键 OAuth 授权的云端托管连接器（如 Gmail、Google Calendar、GitHub），并引导我完成首次授权。'
          : 'Show me which managed cloud connectors (like Gmail, Google Calendar, or GitHub) I can authorize in one click and guide me through connecting my first one.',
        feedbackTarget: { kind: 'readiness_idea', targetId: 'cloud:one-click-connectors' },
      },
    },
    {
      unexplored: !readiness.hasProjects,
      card: {
        id: 'cloud:image-and-browser',
        source: 'welcome_readiness',
        iconKind: 'project',
        title: locale === 'zh' ? '体验云端生图与托管浏览器' : 'Try cloud image AI & managed browser',
        teaser: locale === 'zh' ? '内置生图模型，网页操作支持实时接管' : 'Built-in image AI & live browser takeover',
        summary: locale === 'zh'
          ? '云端空间已内置生图能力与托管浏览器：可直接生成概念插画，或让我打开网页深度操作并在需要登录时由你实时接管。'
          : 'Generate visual concepts with built-in cloud image AI, or have me browse live web pages in a managed cloud browser with instant human takeover.',
        citations: [],
        ctaLabel: locale === 'zh' ? '生成概念图' : 'Generate visual',
        prefillPrompt: locale === 'zh'
          ? '帮我用内置云端生图能力创作一张极简科技风格的「AI 智能体工作台」概念插画，16:9 比例，柔和蓝灰光影。'
          : 'Use the built-in cloud image generator to create a clean minimalist tech concept illustration of an AI agent workspace (16:9, calm slate-blue lighting).',
        feedbackTarget: { kind: 'readiness_idea', targetId: 'cloud:image-and-browser' },
      },
    },
  ];

  return definitions
    .filter((item) => item.unexplored)
    .slice(0, 4)
    .map((item) => item.card);
}

function buildColdStartCards(readiness: WelcomeReadinessSnapshot, locale: 'zh' | 'en'): MobileChatStarterCard[] {
  const isEstablishedUser = readiness.hasConnectedTools
    && readiness.hasWebSearch
    && (readiness.hasProjects || readiness.hasAutomations || readiness.hasNotes);
  if (isEstablishedUser) return [];

  const candidates: MobileChatStarterCard[] = [];

  if (!readiness.hasConnectedTools) {
    candidates.push({
      id: 'readiness:connect-tools',
      source: 'welcome_readiness',
      iconKind: 'integration',
      title: locale === 'zh' ? '连接邮箱、日历或 MCP 工具' : 'Connect email, calendar, or MCP tools',
      teaser: locale === 'zh' ? '接入后可在新对话自动汇总关键线索' : 'Unlock contextual leads from your tools',
      summary: locale === 'zh'
        ? '尚未检测到已连接的外部工具或 MCP 服务。接入后，助手可以在不打扰的情况下汇总邮件、日程与代码动态。'
        : 'No connected tools or MCP services are configured yet. Connecting them lets your assistant surface timely context from mail, calendar, and repos.',
      citations: [{
        anchorText: locale === 'zh' ? 'MCP 服务' : 'MCP services',
        sourceType: 'communication',
        sourceLabel: locale === 'zh' ? '连接与工具' : 'Connections',
        excerpt: locale === 'zh' ? '在连接页面直接授权外部服务或添加 MCP 服务器。' : 'Authorize integrations or add MCP servers directly in Connections.',
        href: '/capabilities/connections',
      }],
      ctaLabel: locale === 'zh' ? '前往连接工具' : 'Open connections',
      navigateHref: '/capabilities/connections',
      prefillPrompt: locale === 'zh'
        ? '帮我检查当前已连接哪些外部工具或 MCP 服务，并指导我如何接入常用连接器。'
        : 'Check which external tools or MCP services are currently connected and walk me through connecting my first integration.',
      feedbackTarget: { kind: 'readiness_idea', targetId: 'readiness:connect-tools' },
    });
  }

  if (!readiness.hasWebSearch) {
    candidates.push({
      id: 'readiness:web-search',
      source: 'welcome_readiness',
      iconKind: 'research',
      title: locale === 'zh' ? '开启联网搜索以追踪最新进展' : 'Enable live web search',
      teaser: locale === 'zh' ? '让调研与方案评估具备实时外部依据' : 'Ground research and comparisons in live data',
      summary: locale === 'zh'
        ? '尚未配置联网搜索。开启后，新建对话中的方案评估、文档对照与竞品调研都可以自动检索实时信息。'
        : 'Live web search is not configured yet. Enabling it allows new conversations to verify docs, releases, and external facts in real time.',
      citations: [{
        anchorText: locale === 'zh' ? '联网搜索' : 'Live web search',
        sourceType: 'web_watch',
        sourceLabel: locale === 'zh' ? '联网搜索配置' : 'Web Search setup',
        excerpt: locale === 'zh' ? '可通过助手自配置或设置页添加搜索引擎服务商与 API Key。' : 'Configure a web search provider and API key directly via assistant setup or settings.',
      }],
      ctaLabel: locale === 'zh' ? '配置联网搜索' : 'Set up web search',
      prefillPrompt: locale === 'zh'
        ? '帮我检查当前的联网搜索配置状态，推荐可用的搜索服务商并引导我完成配置。'
        : 'Check my current web search configuration, recommend a supported search provider, and help me set it up.',
      feedbackTarget: { kind: 'readiness_idea', targetId: 'readiness:web-search' },
    });
  }

  if (!readiness.hasAutomations) {
    candidates.push({
      id: 'readiness:daily-briefing',
      source: 'welcome_readiness',
      iconKind: 'digest',
      title: locale === 'zh' ? '定制你的早晚关注简报' : 'Set up a daily briefing',
      teaser: locale === 'zh' ? '把重复追踪交给后台定时执行' : 'Let recurring checks run quietly in the background',
      summary: locale === 'zh'
        ? '还没有运行中的自动化规则。可以先设一个早 8 点行业或项目动态简报，只在有实质变化时提醒你。'
        : 'You have no recurring automations yet. Start with a lightweight morning briefing that stays silent unless something meaningful changes.',
      citations: [],
      ctaLabel: locale === 'zh' ? '创建关注简报' : 'Create briefing',
      prefillPrompt: locale === 'zh'
        ? '帮我设计一个低打扰的定时简报任务：先问我最想追踪的主题或信息源，再确认频率和边界后创建，不要直接启用外部推送。'
        : 'Help me design a quiet recurring briefing automation. First ask what topics or sources I want tracked, confirm the cadence and boundaries, and prepare the draft before enabling.',
      feedbackTarget: { kind: 'readiness_idea', targetId: 'readiness:daily-briefing' },
    });
  }

  if (!readiness.hasProjects) {
    candidates.push({
      id: 'readiness:start-project',
      source: 'welcome_readiness',
      iconKind: 'project',
      title: locale === 'zh' ? '围绕持续目标建立第一个项目' : 'Create your first project',
      teaser: locale === 'zh' ? '沉淀上下文、任务拆解与后续主动提醒' : 'Keep context, tasks, and follow-ups aligned',
      summary: locale === 'zh'
        ? '把长期推进的事情建成项目后，后续新建对话会自动关联项目进度、阻塞项与下一步建议。'
        : 'Organizing ongoing work into a project lets new conversations automatically surface blockers, progress, and project-scoped next steps.',
      citations: [],
      ctaLabel: locale === 'zh' ? '梳理项目目标' : 'Start a project',
      prefillPrompt: locale === 'zh'
        ? '帮我围绕一个正在持续推进的目标创建项目：先向我确认目标、关键里程碑和约束，再整理项目简介与初始任务拆解。'
        : 'Help me set up a project around an ongoing goal. Confirm the objective, key milestones, and constraints first, then draft the project brief and initial tasks.',
      feedbackTarget: { kind: 'readiness_idea', targetId: 'readiness:start-project' },
    });
  }

  return candidates.slice(0, 2);
}

export function buildMobileChatStarters(input: BuildMobileChatStartersInput): MobileChatStartersResponse {
  const limit = Math.max(1, Math.min(MAX_STARTERS_LIMIT, input.limit ?? MAX_STARTERS_LIMIT));
  const cards: MobileChatStarterCard[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (card: MobileChatStarterCard): boolean => {
    if (cards.length >= limit) return false;
    if (input.consumedKeys?.has(card.id)
      || (card.feedbackTarget && input.consumedKeys?.has(card.feedbackTarget.targetId))) {
      return false;
    }
    const dedupKey = `${card.contextBinding?.projectId ?? 'global'}:${normalizeDedupKey(card.title)}`;
    if (seenKeys.has(dedupKey)) return false;
    seenKeys.add(dedupKey);
    cards.push(card);
    return true;
  };

  const activeProactive = (input.proactiveItems ?? [])
    .filter((item) => item.tier !== 'tier_c_silent'
      && item.category !== 'pulse_digest'
      && (item.state === 'ready' || item.state === 'delivered')
      && item.validUntil > input.now)
    .sort((left, right) => right.provenance.score.netScore - left.provenance.score.netScore || right.updatedAt - left.updatedAt);

  if (input.taskId) {
    const resolvedTaskTitle = input.taskSnapshot?.title;
    const resolvedProjectId = input.taskSnapshot?.projectId ?? input.projectId;
    const resolvedProjectName = input.taskSnapshot?.projectName
      ?? input.projectName
      ?? (resolvedProjectId ? input.projectNameLookup?.(resolvedProjectId) : undefined);

    if (input.taskSnapshot) {
      for (const card of cardsFromTaskSnapshot(input.taskSnapshot, input.locale)) {
        pushUnique(card);
      }
    }

    for (const item of activeProactive) {
      if (item.provenance.matchedTaskId !== input.taskId) continue;
      pushUnique(cardFromProactiveItem(item, input.locale, input.projectNameLookup));
    }

    return MobileChatStartersResponseSchema.parse({
      greeting: {
        ...(input.greeting?.callName?.trim() ? { callName: input.greeting.callName.trim() } : {}),
        ...(input.greeting?.timezone?.trim() ? { timezone: input.greeting.timezone.trim() } : {}),
      },
      scope: {
        kind: 'task',
        taskId: input.taskId,
        ...(resolvedTaskTitle ? { taskTitle: resolvedTaskTitle } : {}),
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(resolvedProjectName ? { projectName: resolvedProjectName } : {}),
      },
      cards,
      isColdStart: false,
      generatedAt: input.now,
    });
  }

  if (input.projectId) {
    const resolvedProjectName = input.projectName || input.projectOperatingView?.project.name || input.projectNameLookup?.(input.projectId);

    if (input.projectOperatingView) {
      for (const card of cardsFromProjectOperatingView(input.projectOperatingView, input.locale)) {
        pushUnique(card);
      }
    }

    for (const item of activeProactive) {
      if (item.provenance.matchedProjectId !== input.projectId) continue;
      pushUnique(cardFromProactiveItem(item, input.locale, input.projectNameLookup));
    }

    return MobileChatStartersResponseSchema.parse({
      greeting: {
        ...(input.greeting?.callName?.trim() ? { callName: input.greeting.callName.trim() } : {}),
        ...(input.greeting?.timezone?.trim() ? { timezone: input.greeting.timezone.trim() } : {}),
      },
      scope: {
        kind: 'project',
        projectId: input.projectId,
        ...(resolvedProjectName ? { projectName: resolvedProjectName } : {}),
      },
      cards,
      isColdStart: false,
      generatedAt: input.now,
    });
  }

  let proactiveAdded = 0;
  for (const item of activeProactive) {
    if (proactiveAdded >= 2) break;
    if (pushUnique(cardFromProactiveItem(item, input.locale, input.projectNameLookup))) {
      proactiveAdded += 1;
    }
  }

  const latestDigest = (input.pulseDigests ?? [])
    .filter((digest) => digest.state !== 'acted'
      && digest.state !== 'muted'
      && digest.state !== 'expired'
      && digest.validUntil > input.now
      && input.now - digest.createdAt <= PULSE_DIGEST_WINDOW_MS)
    .sort((left, right) => right.createdAt - left.createdAt)[0];
  if (latestDigest) {
    pushUnique(cardFromProactiveItem(latestDigest, input.locale, input.projectNameLookup));
  }

  const pendingPromotion = (input.pendingPromotions ?? []).find((promo) => promo.status === 'pending');
  if (pendingPromotion) {
    pushUnique({
      id: `promotion:${pendingPromotion.id}`,
      source: 'proactive_inbox',
      iconKind: 'integration',
      title: trimTo(pendingPromotion.title, 180),
      teaser: trimTo(pendingPromotion.summary, 240),
      summary: trimTo(pendingPromotion.summary, 800),
      citations: [{
        anchorText: input.locale === 'zh' ? '安全边界' : 'Safety boundary',
        sourceType: 'user_model',
        sourceLabel: input.locale === 'zh' ? `连续采纳 ${pendingPromotion.consecutiveApprovals} 次` : `${pendingPromotion.consecutiveApprovals} consecutive approvals`,
        excerpt: pendingPromotion.safetyBoundary,
        observedAt: pendingPromotion.updatedAt,
      }],
      ctaLabel: input.locale === 'zh' ? '确认自动预备规则' : 'Review auto-prep rule',
      prefillPrompt: input.locale === 'zh'
        ? `我已连续 ${pendingPromotion.consecutiveApprovals} 次采纳「${pendingPromotion.title}」。请帮我确认这条自动预备规则的触发频率、范围与边界（${pendingPromotion.safetyBoundary}），确认后再开启。`
        : `I approved "${pendingPromotion.title}" ${pendingPromotion.consecutiveApprovals} times in a row. Help me review the cadence, scope, and safety boundary (${pendingPromotion.safetyBoundary}) before enabling automatic private drafts.`,
      ...(pendingPromotion.projectId ? {
        contextBinding: {
          projectId: pendingPromotion.projectId,
          ...(input.projectNameLookup?.(pendingPromotion.projectId) ? { projectName: input.projectNameLookup(pendingPromotion.projectId) } : {}),
          evidenceCount: 1,
        },
      } : {}),
    });
  }

function roleMatchesStarterAudience(role: string | undefined, audienceTags: readonly string[]): boolean {
  if (!role || audienceTags.length === 0) return false;
  const lower = role.toLocaleLowerCase();
  const patterns: Record<string, RegExp> = {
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
    const pattern = patterns[tag];
    return pattern ? pattern.test(lower) : lower.includes(tag.toLocaleLowerCase());
  });
}

function interpolateStarterText(
  text: string,
  locale: 'zh' | 'en',
  projectName?: string,
  callName?: string,
): string {
  return text
    .replaceAll('{{projectName}}', projectName ?? (locale === 'zh' ? '当前项目' : 'your project'))
    .replaceAll('{{callName}}', callName ?? '');
}

function isStarterCapabilityReady(
  capabilityId: string,
  readiness: WelcomeReadinessSnapshot,
  connectedCapabilities?: ReadonlySet<string>,
): boolean {
  if (connectedCapabilities?.has(capabilityId)) return true;
  switch (capabilityId) {
    case 'web_search': return readiness.hasWebSearch;
    case 'browser': return readiness.hasBrowser;
    case 'notes': return readiness.hasNotes;
    case 'projects': return readiness.hasProjects;
    case 'channels': return readiness.hasChannels;
    case 'voice': return readiness.hasVoice;
    case 'connectors': return readiness.hasConnectedTools;
    default: return false;
  }
}

function isStarterGraduated(
  flags: readonly ChatStarterGraduationFlag[],
  readiness: WelcomeReadinessSnapshot,
): boolean {
  if (flags.length === 0) return false;
  return flags.every((flag) => readiness[flag] === true);
}

function cardFromPersonalizedStarter(
  entry: PersonalizedChatStarterEntry,
  locale: 'zh' | 'en',
): MobileChatStarterCard {
  const zh = locale === 'zh';
  const sourceLabel = zh ? entry.sourceLabelZh : entry.sourceLabelEn;
  const summary = trimTo(zh ? entry.summaryZh : entry.summaryEn, 800);
  return {
    id: entry.id,
    source: 'welcome_readiness',
    iconKind: entry.iconKind,
    title: trimTo(zh ? entry.titleZh : entry.titleEn, 180),
    teaser: trimTo(zh ? entry.teaserZh : entry.teaserEn, 240),
    summary,
    citations: [{
      anchorText: trimTo(sourceLabel, 40),
      sourceType: entry.projectId ? 'project' : 'user_model',
      sourceLabel: trimTo(sourceLabel, 120),
      excerpt: trimTo(summary, 560),
      observedAt: entry.createdAt,
      ...(entry.projectId ? { href: `/projects/${encodeURIComponent(entry.projectId)}` } : {}),
    }],
    ctaLabel: trimTo(zh ? entry.ctaLabelZh : entry.ctaLabelEn, 60),
    prefillPrompt: (zh ? entry.prefillPromptZh : entry.prefillPromptEn).slice(0, 4_000),
    ...(entry.projectId ? {
      contextBinding: {
        projectId: entry.projectId,
        ...(entry.projectName ? { projectName: entry.projectName } : {}),
        evidenceCount: 1,
      },
    } : {}),
    feedbackTarget: { kind: 'readiness_idea', targetId: entry.id },
    expiresAt: entry.expiresAt,
  };
}

function cardFromCatalogEntry(
  entry: ChatStarterCatalogEntry,
  locale: 'zh' | 'en',
  projectName?: string,
  callName?: string,
): MobileChatStarterCard {
  const title = trimTo(interpolateStarterText(entry.title, locale, projectName, callName), 180);
  const teaser = trimTo(interpolateStarterText(entry.teaser, locale, projectName, callName), 240);
  const summary = trimTo(interpolateStarterText(entry.summary, locale, projectName, callName), 800);
  const prefillPrompt = interpolateStarterText(entry.prefillPrompt, locale, projectName, callName).slice(0, 4_000);
  return {
    id: entry.id,
    source: 'welcome_readiness',
    iconKind: entry.iconKind,
    title,
    teaser,
    summary,
    citations: [],
    ctaLabel: trimTo(entry.ctaLabel, 60),
    prefillPrompt,
    ...(entry.navigateHref ? { navigateHref: entry.navigateHref } : {}),
    feedbackTarget: { kind: 'readiness_idea', targetId: entry.id },
  };
}

function buildExploreCards(options: {
  locale: 'zh' | 'en';
  now: number;
  cloudCell?: boolean;
  readiness: WelcomeReadinessSnapshot;
  consumedKeys?: ReadonlySet<string>;
  storeCatalog?: readonly ChatStarterCatalogEntry[];
  personalizedStarters?: readonly PersonalizedChatStarterEntry[];
  connectedCapabilities?: ReadonlySet<string>;
  userRole?: string;
  callName?: string;
  exploreOffset?: number;
  maxCount: number;
}): { cards: MobileChatStarterCard[]; personalizedUsed: number } {
  const isConsumed = (id: string): boolean => Boolean(options.consumedKeys?.has(id));
  const personalizedCandidates: MobileChatStarterCard[] = [];
  const exploreCandidates: MobileChatStarterCard[] = [];
  const seenIds = new Set<string>();

  // 1. P2 Personalized Ada ideas (filter consumed BEFORE slicing!)
  const activePersonalized = [...(options.personalizedStarters ?? [])]
    .filter((entry) => entry.expiresAt > options.now && !isConsumed(entry.id))
    .sort((a, b) => b.score - a.score);
  for (const entry of activePersonalized) {
    if (seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);
    personalizedCandidates.push(cardFromPersonalizedStarter(entry, options.locale));
  }

  // 2. P0 Store + Built-in Explore catalog ranked locally (filter consumed BEFORE slicing!)
  const deployment = options.cloudCell ? 'cloud' : 'local';
  const rankedCatalog = [...(options.storeCatalog ?? [])]
    .filter((entry) => {
      if (entry.tier !== 'explore') return false;
      if (isConsumed(entry.id)) return false;
      if (entry.deploymentMode !== 'all' && entry.deploymentMode !== deployment) return false;
      if (isStarterGraduated(entry.graduateWhen, options.readiness)) return false;
      return entry.requiredCapabilities.every((cap) =>
        isStarterCapabilityReady(cap, options.readiness, options.connectedCapabilities));
    })
    .map((entry) => {
      let score = entry.priority;
      if (entry.origin === 'store') score += 6;
      if (roleMatchesStarterAudience(options.userRole, entry.audienceTags)) score += 10;
      if (entry.requiredCapabilities.length > 0) score += 6;
      return { entry, score };
    })
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));

  for (const { entry } of rankedCatalog) {
    if (seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);
    exploreCandidates.push(cardFromCatalogEntry(
      entry,
      options.locale,
      options.readiness.recentProject?.name,
      options.callName,
    ));
  }

  const allPool = [...personalizedCandidates, ...exploreCandidates];
  if (allPool.length === 0) return { cards: [], personalizedUsed: 0 };

  const rotation = Math.max(0, Math.floor(options.exploreOffset ?? 0));
  const cards: MobileChatStarterCard[] = [];
  if (rotation === 0) {
    // Initial view: pin up to 2 personalized ideas, fill remaining with top ranked Store/built-in explore cards
    const pinned = personalizedCandidates.slice(0, Math.min(2, options.maxCount));
    cards.push(...pinned);
    for (const card of exploreCandidates) {
      if (cards.length >= options.maxCount) break;
      cards.push(card);
    }
    for (const card of personalizedCandidates.slice(pinned.length)) {
      if (cards.length >= options.maxCount) break;
      cards.push(card);
    }
  } else if (allPool.length <= options.maxCount) {
    cards.push(...allPool);
  } else {
    const start = (rotation * options.maxCount) % allPool.length;
    for (let i = 0; i < options.maxCount; i += 1) {
      cards.push(allPool[(start + i) % allPool.length]!);
    }
  }

  const personalizedUsed = cards.filter((c) => c.id.startsWith('personalized:')).length;
  return { cards, personalizedUsed };
}

  let isColdStart = false;
  let personalizedCount = 0;
  if (cards.length === 0 && input.readiness) {
    const baseColdStart = input.cloudCell
      ? buildCloudColdStartCards(input.readiness, input.locale)
      : buildColdStartCards(input.readiness, input.locale);

    // Allow remote Store cold_start entries to override matching cold-start cards by id
    const deployment = input.cloudCell ? 'cloud' : 'local';
    const remoteColdOverrides = new Map(
      (input.storeCatalog ?? [])
        .filter((entry) =>
          entry.origin === 'store'
          && entry.tier === 'cold_start'
          && (entry.deploymentMode === 'all' || entry.deploymentMode === deployment)
          && !isStarterGraduated(entry.graduateWhen, input.readiness!)
          && entry.requiredCapabilities.every((cap) =>
            isStarterCapabilityReady(cap, input.readiness!, input.connectedCapabilities)))
        .map((entry) => [
          entry.id,
          cardFromCatalogEntry(entry, input.locale, input.readiness?.recentProject?.name, input.greeting?.callName),
        ]),
    );

    for (const card of baseColdStart) {
      pushUnique(remoteColdOverrides.get(card.id) ?? card);
    }

    if (cards.length > 0) {
      isColdStart = true;
    } else {
      // Established user with quiet inbox: surface P2 personalized + P0 Store/built-in explore ideas
      const explore = buildExploreCards({
        locale: input.locale,
        now: input.now,
        cloudCell: input.cloudCell,
        readiness: input.readiness,
        consumedKeys: input.consumedKeys,
        storeCatalog: input.storeCatalog,
        personalizedStarters: input.personalizedStarters,
        connectedCapabilities: input.connectedCapabilities,
        userRole: input.userRole,
        callName: input.greeting?.callName,
        exploreOffset: input.exploreOffset,
        maxCount: Math.min(limit, 3),
      });
      for (const card of explore.cards) {
        if (pushUnique(card) && card.id.startsWith('personalized:')) {
          personalizedCount += 1;
        }
      }
    }
  }

  return MobileChatStartersResponseSchema.parse({
    greeting: {
      ...(input.greeting?.callName?.trim() ? { callName: input.greeting.callName.trim() } : {}),
      ...(input.greeting?.timezone?.trim() ? { timezone: input.greeting.timezone.trim() } : {}),
    },
    scope: { kind: 'global' },
    cards,
    isColdStart,
    ...(input.catalogSource ? { catalogSource: input.catalogSource } : {}),
    ...(personalizedCount > 0 ? { personalizedCount } : {}),
    generatedAt: input.now,
  });
}
