import {
  MobileChatStartersResponseSchema,
  type HomeAdvisor,
  type HomeEvidence,
  type HomeOpportunity,
  type MobileChatStarterCard,
  type MobileChatStarterCitation,
  type MobileChatStartersResponse,
  type ProjectOperatingView,
} from '@xopcai/gateway-contract';

import type { DailyBriefingRecord } from '../proactive-hub/daily-briefing.js';
import type { AutonomyPromotionProposal } from '../proactive-hub/graduated-autonomy.js';
import type { FollowUpMatter } from '../proactive-hub/matters.js';
import type { ProactiveItem } from '../proactive-hub/types.js';
import type { PreparedHomeDraft } from './draft-preparer.js';

export interface WelcomeReadinessSnapshot {
  hasWebSearch: boolean;
  hasConnectedTools: boolean;
  hasChannels: boolean;
  hasVoice: boolean;
  hasBrowser: boolean;
  hasComputer: boolean;
  hasCustomSkills: boolean;
  hasAutomations: boolean;
  hasNotes: boolean;
  hasLocalApps: boolean;
  hasProjects: boolean;
  agentCount: number;
  hasExternalAgents?: boolean;
  detectedExternalRuntimes?: string[];
}

export interface BuildMobileChatStartersInput {
  locale: 'zh' | 'en';
  now: number;
  limit?: number;
  projectId?: string;
  projectName?: string;
  projectOperatingView?: ProjectOperatingView;
  greeting?: {
    callName?: string;
    timezone?: string;
  };
  advisor?: HomeAdvisor;
  proactiveItems?: readonly ProactiveItem[];
  pulseDigests?: readonly ProactiveItem[];
  latestBriefing?: DailyBriefingRecord;
  preparedDrafts?: ReadonlyMap<string, PreparedHomeDraft>;
  pendingPromotions?: readonly AutonomyPromotionProposal[];
  consumedKeys?: ReadonlySet<string>;
  matters?: readonly FollowUpMatter[];
  readiness?: WelcomeReadinessSnapshot;
  projectNameLookup?: (projectId: string) => string | undefined;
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

function mapEvidenceSourceLabel(evidence: HomeEvidence, locale: 'zh' | 'en'): string {
  switch (evidence.sourceType) {
    case 'project': return locale === 'zh' ? '项目状态' : 'Project';
    case 'task': return locale === 'zh' ? '任务进度' : 'Task';
    case 'conversation': return locale === 'zh' ? '近期对话' : 'Recent chat';
    case 'calendar': return locale === 'zh' ? '日程安排' : 'Calendar';
    case 'mail': return locale === 'zh' ? '邮件通知' : 'Mail';
    case 'communication': return locale === 'zh' ? '消息协作' : 'Messages';
    case 'file': return locale === 'zh' ? '本地文件' : 'File';
    case 'user_model': return locale === 'zh' ? '个人记忆' : 'Memory';
  }
}

function mapOpportunityIcon(kind: HomeOpportunity['kind']): MobileChatStarterCard['iconKind'] {
  switch (kind) {
    case 'meeting_prep': return 'calendar';
    case 'delivery_risk': return 'risk';
    case 'commitment_follow_up': return 'mail';
    case 'automation_candidate': return 'integration';
    case 'project_next_step': return 'project';
  }
}

function defaultOpportunityCta(kind: HomeOpportunity['kind'], locale: 'zh' | 'en'): string {
  if (locale === 'zh') {
    switch (kind) {
      case 'meeting_prep': return '准备会议议程';
      case 'delivery_risk': return '排查交付风险';
      case 'commitment_follow_up': return '核实跟进方案';
      case 'automation_candidate': return '评估自动化方案';
      case 'project_next_step': return '推进下一步';
    }
  }
  switch (kind) {
    case 'meeting_prep': return 'Prep meeting agenda';
    case 'delivery_risk': return 'Review delivery risk';
    case 'commitment_follow_up': return 'Draft follow-up';
    case 'automation_candidate': return 'Review automation';
    case 'project_next_step': return 'Plan next step';
  }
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
  const facts = item.preparedPayload?.verifiedFacts ?? [];
  const citations: MobileChatStarterCitation[] = [];

  if (facts.length > 0) {
    for (const fact of facts.slice(0, 3)) {
      citations.push({
        anchorText: trimTo(mapped.sourceLabel, 40),
        sourceType: mapped.sourceType,
        sourceLabel: mapped.sourceLabel,
        excerpt: trimTo(fact, 560),
        observedAt: item.updatedAt,
        ...(projectId ? { href: `/projects/${encodeURIComponent(projectId)}` } : {}),
      });
    }
  } else {
    citations.push({
      anchorText: trimTo(mapped.sourceLabel, 40),
      sourceType: mapped.sourceType,
      sourceLabel: mapped.sourceLabel,
      excerpt: trimTo(item.provenance.reason || item.summary, 560),
      observedAt: item.updatedAt,
      ...(projectId ? { href: `/projects/${encodeURIComponent(projectId)}` } : {}),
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
    summary: trimTo(item.summary, 800),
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

function cardFromMatter(
  matter: FollowUpMatter,
  locale: 'zh' | 'en',
  projectNameLookup?: (projectId: string) => string | undefined,
): MobileChatStarterCard {
  const projectBinding = matter.bindings.find((binding) => binding.kind === 'project');
  const projectId = projectBinding?.kind === 'project' ? projectBinding.projectId : undefined;
  const projectName = projectId ? projectNameLookup?.(projectId) : undefined;
  const latestProgress = matter.progressLog[0];
  const summary = matter.lastSummary?.trim() || latestProgress?.summary?.trim() || matter.goal;
  const sourceLabel = locale === 'zh' ? '持续跟进事项' : 'Tracked follow-up';
  const prefillPrompt = locale === 'zh'
    ? `跟进「${matter.title}」的最新进展。\n\n目标：${matter.goal}\n最新状态：${summary}\n提醒条件：${matter.notifyWhen}\n\n请基于最新线索整理当前结论，给出下一步建议；先不做破坏性修改或外部发送。`
    : `Review the latest update for "${matter.title}".\n\nGoal: ${matter.goal}\nLatest update: ${summary}\nNotify when: ${matter.notifyWhen}\n\nSynthesize what changed and recommend the next step without making external writes or repository changes yet.`;

  return {
    id: `matter:${matter.id}`,
    source: 'follow_up_matter',
    iconKind: matter.status === 'waiting_user' ? 'risk' : 'research',
    title: trimTo(matter.title, 180),
    teaser: trimTo(summary, 240),
    summary: trimTo(summary, 800),
    citations: [{
      anchorText: sourceLabel,
      sourceType: projectId ? 'project' : 'user_model',
      sourceLabel,
      excerpt: trimTo(summary, 560),
      observedAt: matter.updatedAt,
      ...(projectId ? { href: `/projects/${encodeURIComponent(projectId)}` } : {}),
    }],
    ctaLabel: locale === 'zh' ? '核实最新进展' : 'Review update',
    prefillPrompt: prefillPrompt.slice(0, 4_000),
    contextBinding: {
      ...(projectId ? { projectId } : {}),
      ...(projectName ? { projectName } : {}),
      evidenceCount: Math.max(1, matter.bindings.length),
    },
    feedbackTarget: {
      kind: 'follow_up_matter',
      targetId: matter.id,
      expectedRevision: matter.revision,
    },
    ...(matter.deadlineAt ? { expiresAt: matter.deadlineAt } : {}),
  };
}

function extractAnchorInSummary(summary: string, evidence: HomeEvidence, fallbackLabel: string): string {
  const observationHead = evidence.observation.split(/[：:|\n]/u)[0]?.trim() ?? '';
  if (observationHead.length >= 2 && observationHead.length <= 48 && summary.includes(observationHead)) {
    return observationHead;
  }
  return fallbackLabel;
}

function cardFromOpportunity(
  opportunity: HomeOpportunity,
  locale: 'zh' | 'en',
  projectNameLookup?: (projectId: string) => string | undefined,
  preparedDraft?: PreparedHomeDraft,
): MobileChatStarterCard {
  const projectName = opportunity.projectId ? projectNameLookup?.(opportunity.projectId) : undefined;
  const summary = trimTo(opportunity.rationale || opportunity.outcome, 800);
  const evidenceById = new Map(opportunity.evidence.map((entry) => [entry.id, entry]));

  const citations: MobileChatStarterCitation[] = [];
  if (opportunity.evidencePresentation?.groups.length) {
    for (const group of opportunity.evidencePresentation.groups.slice(0, 4)) {
      const firstEvidence = group.evidenceIds
        .map((id) => evidenceById.get(id))
        .find((entry): entry is HomeEvidence => Boolean(entry));
      const label = firstEvidence ? mapEvidenceSourceLabel(firstEvidence, locale) : (locale === 'zh' ? '关联依据' : 'Evidence');
      citations.push({
        anchorText: firstEvidence ? extractAnchorInSummary(summary, firstEvidence, label) : label,
        sourceType: firstEvidence?.sourceType ?? 'user_model',
        sourceLabel: label,
        excerpt: trimTo(group.summary, 560),
        ...(firstEvidence ? { observedAt: firstEvidence.observedAt } : {}),
        ...(firstEvidence?.href ? { href: firstEvidence.href } : {}),
      });
    }
  } else {
    for (const entry of opportunity.evidence.slice(0, 4)) {
      const label = mapEvidenceSourceLabel(entry, locale);
      citations.push({
        anchorText: extractAnchorInSummary(summary, entry, label),
        sourceType: entry.sourceType,
        sourceLabel: label,
        excerpt: trimTo(entry.observation, 560),
        observedAt: entry.observedAt,
        ...(entry.href ? { href: entry.href } : {}),
      });
    }
  }

  const prompt = preparedDraft
    ? (locale === 'zh'
        ? `我已为你提前整理好一份私人草稿（尚未发送或执行外部修改），请先审阅或指出需要调整的部分：\n\n${preparedDraft.draftMarkdown.slice(0, 2_800)}\n\n原始目标：${opportunity.actionPrompt.slice(0, 800)}`
        : `I prepared a private draft below (nothing sent or applied externally). Review it or tell me what to adjust:\n\n${preparedDraft.draftMarkdown.slice(0, 2_800)}\n\nOriginal goal: ${opportunity.actionPrompt.slice(0, 800)}`)
    : opportunity.actionPrompt.trim();
  const canBackgroundStart = opportunity.actions.canStart && opportunity.risk !== 'external_write';

  return {
    id: `opportunity:${opportunity.id}`,
    source: 'home_opportunity',
    iconKind: mapOpportunityIcon(opportunity.kind),
    title: trimTo(opportunity.title, 180),
    teaser: trimTo(preparedDraft ? `${preparedDraft.safetyNotice} · ${opportunity.outcome || summary}` : (opportunity.outcome || summary), 240),
    summary,
    citations,
    ctaLabel: trimTo(preparedDraft?.ctaLabel || opportunity.ctaLabel || defaultOpportunityCta(opportunity.kind, locale), 60),
    prefillPrompt: prompt.slice(0, 4_000),
    contextBinding: {
      ...(opportunity.projectId ? { projectId: opportunity.projectId } : {}),
      ...(projectName ? { projectName } : {}),
      evidenceCount: opportunity.evidence.length,
    },
    ...(canBackgroundStart ? {
      backgroundAction: {
        kind: 'start_opportunity',
        targetId: opportunity.id,
        expectedRevision: opportunity.revision,
        label: locale === 'zh' ? '交给后台直接推进' : 'Start in background',
      },
    } : {}),
    feedbackTarget: {
      kind: 'home_opportunity',
      targetId: opportunity.id,
      expectedRevision: opportunity.revision,
    },
    expiresAt: opportunity.expiresAt,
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
        href: `/tasks?task=${encodeURIComponent(failedResult.taskId)}`,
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

function buildColdStartCards(readiness: WelcomeReadinessSnapshot, locale: 'zh' | 'en'): MobileChatStarterCard[] {
  // Established users with core capabilities configured stay quiet when there are no fresh leads.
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
        anchorText: locale === 'zh' ? '工具与连接器' : 'Connectors',
        sourceType: 'communication',
        sourceLabel: locale === 'zh' ? '连接器设置页' : 'Connectors page',
        excerpt: locale === 'zh' ? '在连接器页面直接授权或添加 MCP 服务。' : 'Authorize integrations or add MCP servers directly on the Connectors page.',
        href: '/capabilities/connectors',
      }],
      ctaLabel: locale === 'zh' ? '前往连接工具' : 'Open connectors',
      prefillPrompt: locale === 'zh'
        ? '帮我看看当前已连接哪些外部工具或 MCP 服务，并直接给出连接器设置页链接，方便我在页面里完成授权。'
        : 'Check which external tools or MCP services are currently connected and give me the direct link to the Connectors page so I can authorize them there.',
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
        anchorText: locale === 'zh' ? '联网搜索设置' : 'Web Search settings',
        sourceType: 'web_watch',
        sourceLabel: locale === 'zh' ? '搜索设置页' : 'Search settings',
        excerpt: locale === 'zh' ? '在联网搜索设置页直接配置搜索服务商或 API Key。' : 'Configure search providers and API keys directly on the Web Search settings page.',
        href: '/settings/capabilities/search',
      }],
      ctaLabel: locale === 'zh' ? '前往配置搜索' : 'Open search settings',
      prefillPrompt: locale === 'zh'
        ? '帮我检查当前的联网搜索状态，并直接给出联网搜索设置页链接，方便我在页面里完成配置。'
        : 'Check my current web search status and give me the direct link to the Web Search settings page so I can configure it there.',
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

  const readyOpportunities: HomeOpportunity[] = input.advisor?.state === 'ready'
    ? [input.advisor.primary, ...input.advisor.alternatives].filter((opp) => opp.expiresAt > input.now)
    : [];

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

    for (const matter of input.matters ?? []) {
      if (matter.status !== 'waiting_user' && matter.status !== 'active') continue;
      const matchesProject = matter.bindings.some((binding) => binding.kind === 'project' && binding.projectId === input.projectId);
      if (!matchesProject) continue;
      pushUnique(cardFromMatter(matter, input.locale, input.projectNameLookup));
    }

    for (const opp of readyOpportunities) {
      if (opp.projectId !== input.projectId) continue;
      pushUnique(cardFromOpportunity(opp, input.locale, input.projectNameLookup, input.preparedDrafts?.get(opp.id)));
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

  // Global new-chat feed: P1 Proactive signals (max 2) + P1b waiting matters (max 1) + P2 HomeAdvisor (up to 3) + P3 Pulse Digest (max 1).
  let proactiveAdded = 0;
  for (const item of activeProactive) {
    if (proactiveAdded >= 2) break;
    if (pushUnique(cardFromProactiveItem(item, input.locale, input.projectNameLookup))) {
      proactiveAdded += 1;
    }
  }

  let mattersAdded = 0;
  for (const matter of (input.matters ?? []).filter((m) => m.status === 'waiting_user')) {
    if (mattersAdded >= 1) break;
    if (pushUnique(cardFromMatter(matter, input.locale, input.projectNameLookup))) {
      mattersAdded += 1;
    }
  }

  for (const opp of readyOpportunities) {
    pushUnique(cardFromOpportunity(opp, input.locale, input.projectNameLookup, input.preparedDrafts?.get(opp.id)));
  }

  if (input.latestBriefing && input.latestBriefing.expiresAt > input.now) {
    const briefing = input.latestBriefing;
    pushUnique({
      id: `briefing:${briefing.id}`,
      source: 'pulse_digest',
      iconKind: 'digest',
      title: trimTo(briefing.headline, 180),
      teaser: trimTo(briefing.summary, 240),
      summary: trimTo(briefing.summary, 800),
      citations: briefing.sections.slice(0, 3).map((sec) => ({
        anchorText: trimTo(sec.heading, 40),
        sourceType: sec.kind === 'schedule' ? 'calendar' : sec.kind === 'attention' ? 'task' : 'user_model',
        sourceLabel: sec.heading,
        excerpt: trimTo(sec.items.map((item) => `${item.title}：${item.detail}`).join('；'), 560),
        observedAt: briefing.createdAt,
      })),
      ctaLabel: briefing.ctaLabel,
      prefillPrompt: briefing.prefillPrompt,
      expiresAt: briefing.expiresAt,
    });
  } else {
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
  }

  const pendingPromotion = (input.pendingPromotions ?? []).find((promo) => promo.status === 'pending');
  if (pendingPromotion) {
    pushUnique({
      id: `promotion:${pendingPromotion.id}`,
      source: 'home_opportunity',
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

  const clarification = input.advisor?.state === 'clarification' && input.advisor.expiresAt > input.now
    ? input.advisor.question
    : undefined;

  let isColdStart = false;
  if (cards.length === 0 && !clarification && input.readiness) {
    const coldStartCards = buildColdStartCards(input.readiness, input.locale);
    for (const card of coldStartCards) {
      pushUnique(card);
    }
    isColdStart = cards.length > 0;
  }

  return MobileChatStartersResponseSchema.parse({
    greeting: {
      ...(input.greeting?.callName?.trim() ? { callName: input.greeting.callName.trim() } : {}),
      ...(input.greeting?.timezone?.trim() ? { timezone: input.greeting.timezone.trim() } : {}),
    },
    scope: { kind: 'global' },
    cards,
    ...(clarification ? { clarification } : {}),
    isColdStart,
    generatedAt: input.now,
  });
}
