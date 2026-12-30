import type {
  XopcVoiceCallSummary,
  XopcVoiceCallSummaryApproval,
  XopcVoiceCallSummaryArtifact,
  XopcVoiceCallSummaryTask,
} from '../model/chat';

const VALID_TASK_STATUSES: string[] = ['running', 'completed', 'failed', 'cancelled', 'suspended'];
const VALID_APPROVAL_DECISIONS: string[] = ['approved', 'rejected', 'expired', 'pending'];
const VALID_RISK_LEVELS: string[] = ['low', 'medium', 'high'];
const UUID_PATTERN: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RAW_TASK_ID_PATTERN: RegExp = /^(?:task|tsk|run|call|req|tool|artifact|job)[_-][a-z0-9_-]{6,}$/i;
const RAW_TOOL_ID_PATTERN: RegExp = /^[a-z][a-z0-9]*(?:[_./:-][a-z0-9]+)+$/;

function asObjectRecord(raw: Object | undefined | null): Record<string, Object | undefined> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return raw as Record<string, Object | undefined>;
}

export function isOpaqueTaskIdentifier(title: string, taskId: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return true;
  if (trimmed === taskId.trim()) return true;
  if (UUID_PATTERN.test(trimmed)) return true;
  if (RAW_TASK_ID_PATTERN.test(trimmed)) return true;
  if (!trimmed.includes(' ') && RAW_TOOL_ID_PATTERN.test(trimmed)) return true;
  return false;
}

export function parseVoiceCallSummary(raw: Object | undefined | null): XopcVoiceCallSummary | undefined {
  const rec = asObjectRecord(raw);
  if (!rec) return undefined;
  const callId = typeof rec['callId'] === 'string' ? (rec['callId'] as string).trim() : '';
  const durationMs = typeof rec['durationMs'] === 'number' ? (rec['durationMs'] as number) : -1;
  if (!callId || !Number.isFinite(durationMs) || durationMs < 0) return undefined;

  const languageRaw = rec['language'];
  const language = languageRaw === 'zh' || languageRaw === 'en' ? (languageRaw as string) : undefined;

  const tasks: XopcVoiceCallSummaryTask[] = [];
  const rawTasks = rec['tasks'];
  if (Array.isArray(rawTasks)) {
    for (let i = 0; i < rawTasks.length; i++) {
      const entry = asObjectRecord(rawTasks[i] as Object | undefined);
      if (!entry) continue;
      const taskId = typeof entry['taskId'] === 'string' ? (entry['taskId'] as string).trim() : '';
      const status = typeof entry['status'] === 'string' ? (entry['status'] as string).trim() : '';
      if (!taskId || !VALID_TASK_STATUSES.includes(status)) continue;
      const rawTitle = typeof entry['title'] === 'string' ? (entry['title'] as string).trim() : '';
      const cleanTitle = rawTitle && !isOpaqueTaskIdentifier(rawTitle, taskId) ? rawTitle : undefined;
      const rawTools = entry['tools'];
      let tools: string[] | undefined = undefined;
      if (Array.isArray(rawTools)) {
        const toolList = rawTools as Array<Object | undefined>;
        const filtered: string[] = [];
        for (let j = 0; j < toolList.length; j++) {
          const tool = toolList[j];
          if (typeof tool === 'string' && tool.trim()) filtered.push(tool.trim());
        }
        if (filtered.length > 0) tools = filtered;
      }
      const item: XopcVoiceCallSummaryTask = { taskId, status };
      if (cleanTitle) item.title = cleanTitle;
      if (tools) item.tools = tools;
      tasks.push(item);
    }
  }

  const approvals: XopcVoiceCallSummaryApproval[] = [];
  const rawApprovals = rec['approvals'];
  if (Array.isArray(rawApprovals)) {
    for (let i = 0; i < rawApprovals.length; i++) {
      const entry = asObjectRecord(rawApprovals[i] as Object | undefined);
      if (!entry) continue;
      const requestId = typeof entry['requestId'] === 'string' ? (entry['requestId'] as string).trim() : '';
      const title = typeof entry['title'] === 'string' ? (entry['title'] as string).trim() : '';
      const decision = typeof entry['decision'] === 'string' ? (entry['decision'] as string).trim() : '';
      if (!requestId || !title || !VALID_APPROVAL_DECISIONS.includes(decision)) continue;
      const riskRaw = typeof entry['riskLevel'] === 'string' ? (entry['riskLevel'] as string).trim() : '';
      const item: XopcVoiceCallSummaryApproval = { requestId, title, decision };
      if (VALID_RISK_LEVELS.includes(riskRaw)) item.riskLevel = riskRaw;
      approvals.push(item);
    }
  }

  const artifacts: XopcVoiceCallSummaryArtifact[] = [];
  const rawArtifacts = rec['artifacts'];
  if (Array.isArray(rawArtifacts)) {
    for (let i = 0; i < rawArtifacts.length; i++) {
      const entry = asObjectRecord(rawArtifacts[i] as Object | undefined);
      if (!entry) continue;
      const artifactId = typeof entry['artifactId'] === 'string' ? (entry['artifactId'] as string).trim() : '';
      const title = typeof entry['title'] === 'string' ? (entry['title'] as string).trim() : '';
      if (!artifactId || !title) continue;
      const kind = typeof entry['kind'] === 'string' && (entry['kind'] as string).trim()
        ? (entry['kind'] as string).trim() : 'summary';
      artifacts.push({ artifactId, kind, title });
    }
  }

  const rawAttachments = rec['attachmentsCount'];
  const attachmentsCount = typeof rawAttachments === 'number' && Number.isFinite(rawAttachments) && rawAttachments > 0
    ? Math.floor(rawAttachments)
    : 0;

  const summary: XopcVoiceCallSummary = {
    callId,
    durationMs,
    tasks,
    approvals,
    artifacts,
    attachmentsCount,
  };
  if (language) summary.language = language;
  return summary;
}

export function formatVoiceCallDuration(durationMs: number, zh: boolean): string {
  const totalSec = Math.max(0, Math.round(durationMs / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (zh) {
    if (hours > 0) return mins > 0 ? `${hours}小时${mins}分` : `${hours}小时`;
    if (mins > 0) return secs > 0 ? `${mins}分${secs}秒` : `${mins}分钟`;
    return `${secs}秒`;
  }
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  return `${secs}s`;
}

export function isVoiceCallSummaryZh(summary: XopcVoiceCallSummary, appLanguage: string): boolean {
  if (summary.language === 'zh') return true;
  if (summary.language === 'en') return false;
  return appLanguage.toLowerCase().startsWith('zh');
}

export function voiceCallSummaryHeaderText(summary: XopcVoiceCallSummary, appLanguage: string): string {
  const zh = isVoiceCallSummaryZh(summary, appLanguage);
  const duration = formatVoiceCallDuration(summary.durationMs, zh);
  return zh ? `语音通话 · ${duration}` : `Voice call · ${duration}`;
}

export function voiceCallTaskDisplayTitle(
  task: XopcVoiceCallSummaryTask,
  index: number,
  total: number,
  zh: boolean,
): string {
  const candidate = (task.title ?? '').trim();
  if (candidate && !isOpaqueTaskIdentifier(candidate, task.taskId)) {
    return candidate;
  }
  if (zh) {
    return total > 1 ? `后台任务 ${index + 1}` : '后台任务';
  }
  return total > 1 ? `Background task ${index + 1}` : 'Background task';
}

export function voiceCallTaskStatusLabel(status: string, zh: boolean): string {
  if (status === 'running') return zh ? '后台处理中' : 'Running';
  if (status === 'completed') return zh ? '已完成' : 'Completed';
  if (status === 'suspended') return zh ? '等待确认' : 'Needs input';
  if (status === 'failed') return zh ? '未完成' : 'Failed';
  if (status === 'cancelled') return zh ? '已取消' : 'Cancelled';
  return status;
}

export function voiceCallApprovalDecisionLabel(decision: string, zh: boolean): string {
  if (decision === 'approved') return zh ? '已同意' : 'Approved';
  if (decision === 'rejected') return zh ? '已拒绝' : 'Rejected';
  if (decision === 'expired') return zh ? '已过期' : 'Expired';
  if (decision === 'pending') return zh ? '待确认' : 'Pending';
  return decision;
}

export function cleanVoiceCallArtifactTitle(title: string): string {
  return title.replace(/^[#>*\-\s]+/, '').trim() || title.trim();
}
