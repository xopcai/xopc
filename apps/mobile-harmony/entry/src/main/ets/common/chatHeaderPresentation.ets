import { XopcContextDelegatedTask, XopcContextSummary } from '../model/chat';

export interface XopcChatHeaderModelParts {
  name: string;
  suffix: string;
  fullText: string;
}

export interface XopcChatHeaderIdentity {
  primaryText: string;
  secondaryText: string;
  modelName: string;
  accessibilitySummary: string;
}

export interface XopcChatContextStrip {
  hasProject: boolean;
  projectTitle: string;
  taskText: string;
  environmentTag: string;
  needsAttention: boolean;
  isTaskActive: boolean;
  summaryText: string;
}

const ATTENTION_STATES: string[] = ['review', 'failed', 'blocked', 'needsuser', 'needs_user', 'waiting_for_user'];
const ACTIVE_STATES: string[] = ['running', 'active', 'in_progress', 'verifying', 'queued', 'allocating'];

export function shortThinkingLabel(level: string, isZh: boolean): string {
  const normalized = level.trim().toLowerCase();
  if (!normalized || normalized === 'off' || normalized === 'none') return '';
  if (normalized === 'minimal') return isZh ? '极低' : 'Min';
  if (normalized === 'low') return isZh ? '低' : 'Low';
  if (normalized === 'medium') return isZh ? '中' : 'Med';
  if (normalized === 'high') return isZh ? '高' : 'High';
  if (normalized === 'xhigh') return isZh ? '极高' : 'XHigh';
  if (normalized === 'max') return isZh ? '最高' : 'Max';
  return level.trim();
}

export function chatModelSubtitleParts(
  modelName: string,
  thinkingMode: string | undefined,
  thinkingLevel: string,
  fastEnabled: boolean,
  language: string,
): XopcChatHeaderModelParts | undefined {
  const trimmed = modelName.trim();
  if (!trimmed) return undefined;
  const isZh = language.startsWith('zh');
  let effort = '';
  if (thinkingMode === 'levels' || thinkingMode === 'toggle') {
    effort = shortThinkingLabel(thinkingLevel, isZh);
  }
  let suffix = '';
  if (effort && fastEnabled) suffix = `· ${effort} ⚡`;
  else if (effort) suffix = `· ${effort}`;
  else if (fastEnabled) suffix = '⚡';
  return {
    name: trimmed,
    suffix,
    fullText: suffix ? `${trimmed} ${suffix}` : trimmed,
  };
}

export function chatModelSubtitle(
  modelName: string,
  thinkingMode: string | undefined,
  thinkingLevel: string,
  fastEnabled: boolean,
  language: string,
): string {
  return chatModelSubtitleParts(modelName, thinkingMode, thinkingLevel, fastEnabled, language)?.fullText ?? '';
}

const OPENROUTER_TAG_RE: RegExp = /:[A-Za-z0-9_-]+$/;
const PARENTHETICAL_RE: RegExp = /\s*\([^)]*\)/g;
const BRACKETED_RE: RegExp = /\s*\[[^\]]*\]/g;
const MULTI_SPACE_RE: RegExp = /\s+/g;
const DIGIT_RE: RegExp = /\d/;
const TRAILING_MODEL_PATTERNS: RegExp[] = [
  /[\s_-]+20\d{2}(?:[-_.]?\d{2}){1,2}$/i,
  /[\s_-]+(?:0[1-9]|1[0-2])[-_](?:0[1-9]|[12]\d|3[01])$/i,
  /[\s_-]+(?:preview|latest|exp|experimental|beta|alpha|stable)$/i,
];
const VENDOR_PREFIX_RE: RegExp =
  /^(?:anthropic|openai|google|meta|xai|alibaba|moonshotai|moonshot|zhipu|bytedance)[\s-]+([A-Za-z].+)$/i;
const CLAUDE_VERSION_FAMILY_RE: RegExp =
  /^claude([\s-]+)(\d+(?:[.-]\d+)?)[\s-]+(opus|sonnet|haiku)(.*)$/i;
const CLAUDE_FAMILY_PREFIX_RE: RegExp = /^claude[\s-]+([A-Za-z].+)$/i;

export function shortModelName(raw: string): string {
  const trimmedInput = raw.trim();
  if (!trimmedInput) return '';

  const slashParts = trimmedInput.split('/');
  const postSlash = (slashParts[slashParts.length - 1] ?? '').trim();
  if (!postSlash) return '';

  let candidate = postSlash;

  const colonIndex = candidate.indexOf(':');
  if (colonIndex > 0 && colonIndex + 1 < candidate.length && candidate.charAt(colonIndex + 1) === ' ') {
    const prefix = candidate.slice(0, colonIndex).trim();
    const remainder = candidate.slice(colonIndex + 1).trim();
    if (prefix.length > 0 && prefix.length <= 24 && !DIGIT_RE.test(prefix) && remainder.length > 0) {
      candidate = remainder;
    }
  }

  const withoutTag = candidate.replace(OPENROUTER_TAG_RE, '').trim();
  if (withoutTag) candidate = withoutTag;

  candidate = candidate
    .replace(PARENTHETICAL_RE, '')
    .replace(BRACKETED_RE, '')
    .replace(MULTI_SPACE_RE, ' ')
    .trim();

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < TRAILING_MODEL_PATTERNS.length; i += 1) {
      const next = candidate.replace(TRAILING_MODEL_PATTERNS[i], '').replace(MULTI_SPACE_RE, ' ').trim();
      if (next !== candidate && next.length > 0) {
        candidate = next;
        changed = true;
      }
    }
  }

  const vendorMatch = candidate.match(VENDOR_PREFIX_RE);
  if (vendorMatch && vendorMatch[1]) {
    const stripped = vendorMatch[1].trim();
    if (stripped) candidate = stripped;
  }

  const claudeVersionMatch = candidate.match(CLAUDE_VERSION_FAMILY_RE);
  if (claudeVersionMatch) {
    const sep = claudeVersionMatch[1].includes('-') && !candidate.includes(' ') ? '-' : ' ';
    candidate = `${claudeVersionMatch[3]}${sep}${claudeVersionMatch[2]}${claudeVersionMatch[4]}`;
  } else {
    const claudePrefixMatch = candidate.match(CLAUDE_FAMILY_PREFIX_RE);
    if (claudePrefixMatch && claudePrefixMatch[1]) {
      const stripped = claudePrefixMatch[1].trim();
      if (stripped) candidate = stripped;
    }
  }

  candidate = candidate.replace(MULTI_SPACE_RE, ' ').trim();
  return candidate || postSlash;
}

export function chatHeaderIdentity(
  conversationTitle: string,
  isDraft: boolean,
  agentId: string,
  defaultAgentId: string,
  agentName: string,
  _runtimeBadge: string,
  modelParts: XopcChatHeaderModelParts | undefined,
  language: string = 'zh',
): XopcChatHeaderIdentity {
  const isZh = language.startsWith('zh');
  const shortModel = shortModelName(modelParts?.name ?? '');
  let modelDisplay = isZh ? '默认模型' : 'Default model';
  if (shortModel) {
    const suffix = (modelParts?.suffix ?? '').trim();
    modelDisplay = suffix ? `${shortModel} ${suffix}` : shortModel;
  }
  const trimmedTitle = conversationTitle.trim();
  const hasConversationTitle = !isDraft && trimmedTitle.length > 0;
  const trimmedAgent = agentName.trim();
  const normalizedAgent = agentId.trim().toLowerCase();
  const normalizedDefault = defaultAgentId.trim().toLowerCase() || 'main';
  const isDefaultAgent = !normalizedAgent || normalizedAgent === normalizedDefault;

  let primaryText = isZh ? '新对话' : 'New chat';
  if (hasConversationTitle) {
    primaryText = trimmedTitle;
  } else if (!isDefaultAgent && trimmedAgent) {
    primaryText = trimmedAgent;
  }

  const secondaryText = !isDefaultAgent && trimmedAgent && primaryText !== trimmedAgent
    ? `${trimmedAgent} · ${modelDisplay}`
    : modelDisplay;

  const summaryParts: string[] = [primaryText];
  if (secondaryText) summaryParts.push(secondaryText);
  return {
    primaryText,
    secondaryText,
    modelName: shortModel,
    accessibilitySummary: summaryParts.join('，'),
  };
}

export function localizedTaskPhase(phase: string | undefined, isZh: boolean): string {
  const normalized = (phase ?? '').trim().toLowerCase();
  if (!normalized) return '';
  if (normalized === 'review') return isZh ? '待验收' : 'Review';
  if (normalized === 'failed') return isZh ? '失败' : 'Failed';
  if (normalized === 'blocked') return isZh ? '受阻' : 'Blocked';
  if (normalized === 'needsuser' || normalized === 'needs_user' || normalized === 'waiting_for_user') {
    return isZh ? '待处理' : 'Needs you';
  }
  if (normalized === 'running' || normalized === 'active' || normalized === 'in_progress') {
    return isZh ? '进行中' : 'Active';
  }
  if (normalized === 'verifying') return isZh ? '验证中' : 'Verifying';
  if (normalized === 'queued') return isZh ? '排队中' : 'Queued';
  if (normalized === 'ready') return isZh ? '待开始' : 'Ready';
  if (normalized === 'backlog' || normalized === 'captured') return isZh ? '待规划' : 'Backlog';
  if (normalized === 'waiting') return isZh ? '等待中' : 'Waiting';
  if (normalized === 'paused') return isZh ? '已暂停' : 'Paused';
  if (normalized === 'completed' || normalized === 'done') return isZh ? '已完成' : 'Done';
  if (normalized === 'closed' || normalized === 'ended') return isZh ? '已结束' : 'Closed';
  if (normalized === 'cancelled') return isZh ? '已取消' : 'Cancelled';
  return '';
}

export function chatContextStrip(
  summary: XopcContextSummary | undefined,
  scopedProjectName: string,
  language: string,
): XopcChatContextStrip | undefined {
  const projectTitle = (summary?.work.project?.title || scopedProjectName || '').trim();
  const taskTitle = (summary?.work.task?.title || '').trim();
  const taskPhase = (summary?.work.task?.phase || '').trim();
  const delegatedTasks: XopcContextDelegatedTask[] = summary?.work.delegatedTasks ?? [];
  const delegatedCount = Math.max(summary?.work.delegatedTaskCount ?? 0, delegatedTasks.length);

  if (!projectTitle && !taskTitle && delegatedCount <= 0) {
    return undefined;
  }

  const isZh = language.startsWith('zh');
  let taskText = '';
  let needsAttention = false;
  let isTaskActive = false;

  if (taskTitle) {
    const phaseLabel = localizedTaskPhase(taskPhase, isZh);
    taskText = phaseLabel ? `${taskTitle} · ${phaseLabel}` : taskTitle;
    const lower = taskPhase.toLowerCase();
    needsAttention = ATTENTION_STATES.includes(lower);
    isTaskActive = ACTIVE_STATES.includes(lower);
  } else if (delegatedCount > 0) {
    const attentionCount = delegatedTasks.filter((item: XopcContextDelegatedTask): boolean => {
      const phaseLower = (item.phase || '').toLowerCase();
      const runLower = (item.runStatus || '').toLowerCase();
      return ATTENTION_STATES.includes(phaseLower) || ATTENTION_STATES.includes(runLower);
    }).length;
    const activeCount = delegatedTasks.filter((item: XopcContextDelegatedTask): boolean => {
      const phaseLower = (item.phase || '').toLowerCase();
      const runLower = (item.runStatus || '').toLowerCase();
      return ACTIVE_STATES.includes(phaseLower) || ACTIVE_STATES.includes(runLower);
    }).length;
    needsAttention = attentionCount > 0;
    isTaskActive = activeCount > 0;
    if (attentionCount > 0) {
      taskText = isZh
        ? `${delegatedCount} 项任务 · ${attentionCount} 待处理`
        : `${delegatedCount} tasks · ${attentionCount} needs you`;
    } else {
      taskText = isZh
        ? `${delegatedCount} 项派出任务`
        : `${delegatedCount} ${delegatedCount === 1 ? 'task' : 'tasks'}`;
    }
  }

  let environmentTag = '';
  if (!taskText && projectTitle) {
    const branch = (summary?.environment?.branch || '').trim();
    if (summary?.environment?.kind === 'managed_worktree') {
      environmentTag = branch ? `Worktree · ${branch}` : 'Worktree';
    } else if (branch) {
      environmentTag = branch;
    }
  }

  const summaryParts: string[] = [];
  if (projectTitle) summaryParts.push(projectTitle);
  if (taskText) summaryParts.push(taskText);
  if (environmentTag) summaryParts.push(environmentTag);

  return {
    hasProject: projectTitle.length > 0,
    projectTitle,
    taskText,
    environmentTag,
    needsAttention,
    isTaskActive,
    summaryText: summaryParts.join(' · '),
  };
}

export function shouldShowRuntimeBadge(agentName: string, badge: string): boolean {
  const trimmed = badge.trim();
  if (!trimmed) return false;
  return !agentName.toLowerCase().includes(trimmed.toLowerCase());
}
