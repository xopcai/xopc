import type {
  XopcTaskResult, XopcMobileTaskDetailResult, XopcProject, XopcAutomation, XopcAutomationRun, XopcWorkspaceItem,
  XopcTaskCreate, XopcAutomationWrite, XopcTrigger, XopcAutomationAction
} from '../model/workspace';
import type { XopcChatRow } from '../model/chat';

export function taskItem(result: XopcTaskResult): XopcWorkspaceItem {
  const task = result.task;
  if (!task?.id || typeof task.title !== 'string' || !Number.isInteger(task.version)) throw new Error('INVALID_TASK');
  const status = result.status || task.status;
  const displayStatus = result.presentation?.status || status;
  const needsAttention = (result.attention?.length ?? 0) > 0
    || displayStatus === 'waiting_user' || displayStatus === 'failed';
  return { id: task.id, title: task.title, body: task.body ?? '', status, version: task.version,
    displayStatus, statusReason: result.presentation?.reason, needsAttention,
    projectId: task.projectId, priority: task.priority, dueAt: task.dueAt, updatedAt: task.updatedAt,
    editable: true, actions: result.allowedCommands ?? [] };
}
export function taskDetailItem(result: XopcMobileTaskDetailResult): XopcWorkspaceItem {
  const item = taskItem(result);
  item.taskDetail = {
    contract: result.task.contract, latestContractVersion: result.task.latestContractVersion ?? 0,
    waits: result.waits ?? [],
    attention: result.attention ?? [], presentation: result.presentation,
    receipts: result.receipts ?? [], deliverables: result.deliverables ?? [], context: result.context ?? [], sessions: result.sessions ?? [],
    runs: result.runs ?? [],
    activeConversationId: result.conversation?.activeConversationId ?? result.activeConversationId
  };
  return item;
}
export function projectItem(project: XopcProject): XopcWorkspaceItem {
  if (!project?.id || typeof project.name !== 'string') throw new Error('INVALID_PROJECT');
  const resolvedDescription = project.description?.trim() ? project.description : (project.brief ?? '');
  return { id: project.id, title: project.name, body: resolvedDescription, status: project.status,
    version: 0, brief: project.brief, outcome: project.outcome, editable: true,
    actions: ['pin', 'unpin', project.status === 'archived' ? 'activate' : 'archive'] };
}
export interface XopcAutomationScheduleLabel {
  cadence: string;
  time?: string;
  value?: number;
}

export function automationCronLabel(expression: string): XopcAutomationScheduleLabel {
  const minuteInterval = /^\*\/([1-9]|[1-5]\d)\s+\*\s+\*\s+\*\s+\*$/.exec(expression.trim());
  if (minuteInterval && 60 % Number(minuteInterval[1]) === 0) return { cadence: 'minutes', value: Number(minuteInterval[1]) };
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5 || !/^([0-5]?\d)$/.test(fields[0]) || fields[3] !== '*') return { cadence: 'custom' };
  if (fields[0] === '0' && /^\*\/([1-9]|1\d|2[0-3])$/.test(fields[1]) && fields[2] === '*' && fields[4] === '*') {
    const interval = Number(fields[1].slice(2));
    if (24 % interval === 0) return { cadence: 'hours', value: interval };
  }
  if (!/^([01]?\d|2[0-3])$/.test(fields[1])) return { cadence: 'custom' };
  const time = fields[1].padStart(2, '0') + ':' + fields[0].padStart(2, '0');
  if (fields[2] === '*' && fields[4] === '*') return { cadence: 'daily', time };
  if (fields[2] === '*' && fields[4] === '1-5') return { cadence: 'workdays', time };
  if (fields[2] === '*' && /^[0-7]$/.test(fields[4])) return { cadence: 'weekday', time, value: Number(fields[4]) % 7 };
  if (/^([1-9]|[12]\d|3[01])$/.test(fields[2]) && fields[4] === '*') return { cadence: 'monthly', time, value: Number(fields[2]) };
  return { cadence: 'custom' };
}

export type XopcAutomationFrequencyCategory = 'daily' | 'weekly' | 'workdays' | 'monthly' | 'once' | 'custom';

function cleanAutomationPreviewText(raw: string | undefined): string {
  if (!raw) return '';
  let text = raw;
  // Remove complete <..._context>...</..._context> XML blocks (including <page_automation_context>, system-reminder, metadata).
  text = text.replace(/<([a-zA-Z][a-zA-Z0-9_-]*(?:_context|-reminder|_metadata))(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, ' ');
  // Remove unclosed leading or stray internal context XML tags.
  text = text.replace(/^\s*<[a-zA-Z][a-zA-Z0-9_-]*(?:_context|-reminder|_metadata)(?:\s[^>]*)?>\s*/i, '');
  text = text.replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:_context|-reminder|_metadata)(?:\s[^>]*)?>/gi, ' ');
  // Strip markdown code fences and leading heading/blockquote markers.
  text = text.replace(/(^|\n)\s*```[^\n]*(?=\n|$)/g, '$1');
  text = text.replace(/(^|\n)\s*(?:#{1,6}\s+|>\s*)+/g, '$1');
  return text.replace(/\s+/g, ' ').trim();
}

export function sanitizeAutomationPreview(description: string | undefined, instruction: string | undefined): string {
  const fromDescription = cleanAutomationPreviewText(description);
  if (fromDescription.length > 0) return fromDescription;
  return cleanAutomationPreviewText(instruction);
}

export function automationFrequencyCategory(automation: XopcAutomation): XopcAutomationFrequencyCategory {
  if (automation.trigger.kind !== 'schedule') return 'custom';
  const schedule = automation.trigger.schedule;
  if (!schedule) return 'custom';
  if (schedule.kind === 'once') return 'once';
  if (schedule.kind === 'interval') {
    if (schedule.everyMs === 86_400_000) return 'daily';
    if (schedule.everyMs === 604_800_000) return 'weekly';
    return 'custom';
  }
  if (schedule.kind === 'cron' && schedule.expr) {
    const label = automationCronLabel(schedule.expr);
    if (label.cadence === 'daily') return 'daily';
    if (label.cadence === 'workdays') return 'workdays';
    if (label.cadence === 'weekday') return 'weekly';
    if (label.cadence === 'monthly') return 'monthly';
  }
  return 'custom';
}

export function isSystemManagedAutomation(automation?: XopcAutomation): boolean {
  if (!automation) return false;
  return automation.action?.kind === 'system'
    || (automation.management !== undefined && automation.management.owner !== 'observation');
}

export function automationNeedsAttention(automation?: XopcAutomation): boolean {
  const status = automation?.state?.lastRunStatus;
  return status === 'failed' || status === 'timeout' || status === 'timed_out';
}

export function automationIsRunning(automation?: XopcAutomation): boolean {
  return !!(automation?.state?.runningRunId && automation.state.runningRunId.trim().length > 0);
}

export function isCompletedOneTimeAutomation(automation?: XopcAutomation): boolean {
  if (!automation || automation.enabled) return false;
  if (automation.trigger.kind !== 'schedule' || automation.trigger.schedule?.kind !== 'once') return false;
  if (automationIsRunning(automation)) return false;
  if (automation.state?.lastRunStatus !== 'succeeded') return false;
  const scheduledAt = automation.trigger.schedule.at ? Date.parse(automation.trigger.schedule.at) : Number.NaN;
  if (!Number.isFinite(scheduledAt)) return true;
  return (automation.state?.lastRunAtMs ?? 0) >= scheduledAt;
}

export function isAutomationRunActive(status: string): boolean {
  return status === 'queued' || status === 'running' || status === 'cancelling';
}

export function isAutomationRunProblem(status: string): boolean {
  return status === 'failed' || status === 'timeout' || status === 'timed_out';
}

export function isValidAutomationCron(expression: string): boolean {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  for (let i = 0; i < fields.length; i++) {
    if (!/^[0-9*,\/-]+$/.test(fields[i])) return false;
  }
  return true;
}

export function isAutomationConfigForbiddenError(status: number, message: string): boolean {
  if (status === 403) return true;
  const normalized = message.trim().toLowerCase();
  return normalized === 'http_403' || normalized.includes('forbidden');
}

export interface XopcAutomationTimelineEntry {
  key: string;
  kind: 'run' | 'chat';
  timestampMs: number;
  order: number;
  run?: XopcAutomationRun;
  chatRow?: XopcChatRow;
}

/** Merge newest-first runs and chronological chat rows into a stable ascending timeline. */
export function buildAutomationTimeline(
  runs: XopcAutomationRun[],
  chatRows: XopcChatRow[],
  fallbackLiveTimestampMs: number = Date.now(),
): XopcAutomationTimelineEntry[] {
  const entries: XopcAutomationTimelineEntry[] = [];
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const ts = run.startedAtMs ?? run.createdAtMs ?? 0;
    entries.push({
      key: 'run:' + run.id,
      kind: 'run',
      timestampMs: ts,
      // Runs arrive newest-first from the gateway; reverse index keeps older runs first on ties.
      order: runs.length - 1 - i,
      run,
    });
  }
  let lastChatTs = 0;
  for (let i = 0; i < chatRows.length; i++) {
    const row = chatRows[i];
    let ts: number;
    if (row.timestampMs !== undefined && Number.isFinite(row.timestampMs)) {
      ts = row.timestampMs;
      lastChatTs = ts;
    } else if (lastChatTs > 0) {
      ts = lastChatTs;
    } else if (row.live === true) {
      ts = fallbackLiveTimestampMs;
      lastChatTs = ts;
    } else {
      ts = 0;
    }
    entries.push({
      key: 'chat:' + row.id,
      kind: 'chat',
      timestampMs: ts,
      order: i,
      chatRow: row,
    });
  }
  entries.sort((left: XopcAutomationTimelineEntry, right: XopcAutomationTimelineEntry): number => {
    if (left.timestampMs !== right.timestampMs) return left.timestampMs - right.timestampMs;
    if (left.kind !== right.kind) return left.kind === 'run' ? -1 : 1;
    return left.order - right.order;
  });
  return entries;
}

export function formatAutomationTimestamp(timestamp?: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const pad = (part: number): string => part.toString().padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function automationMatchesSearch(item: XopcWorkspaceItem, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  if (item.title.toLowerCase().includes(query)) return true;
  const preview = sanitizeAutomationPreview(item.automation?.description, item.automation?.action.instruction ?? item.body);
  if (preview.toLowerCase().includes(query)) return true;
  if (item.body.toLowerCase().includes(query)) return true;
  return false;
}

export function automationItem(automation: XopcAutomation): XopcWorkspaceItem {
  if (!automation?.id || !automation.trigger || !automation.action) throw new Error('INVALID_AUTOMATION');
  const actions: string[] = [];
  if (automation.management?.runnable !== false) actions.push('run');
  if (!automation.management || automation.management.editable.includes('enabled')) actions.push(automation.enabled ? 'pause' : 'resume');
  if (automation.management?.deletable !== false) actions.push('delete');
  return {
    id: automation.id,
    title: automation.name,
    body: automation.action.instruction ?? '',
    status: automation.enabled ? 'enabled' : 'paused',
    needsAttention: automationNeedsAttention(automation),
    version: automation.updatedAtMs ?? 0,
    enabled: automation.enabled,
    projectId: automation.projectId,
    cron: automation.trigger.schedule?.expr ?? '',
    automationTimeZone: automation.trigger.schedule?.tz,
    editable: !automation.management && automation.trigger.kind === 'schedule'
      && automation.trigger.schedule?.kind === 'cron' && automation.action.kind === 'agent',
    actions,
    automation,
  };
}
export function newTask(title: string, body: string, idempotencyKey: string, projectId?: string): XopcTaskCreate {
  return { title: title.trim(), body, idempotencyKey, projectId,
    contract: { objective: body.trim() || title.trim(), expectedOutputs: [], constraints: [], outputDestinations: [] },
    activation: { mode: 'capture' } };
}
function clonePlainValue(value: Object | null | undefined): Object | null | undefined {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const items = value as (Object | null | undefined)[];
    const copy: (Object | null | undefined)[] = [];
    for (let i = 0; i < items.length; i++) copy.push(clonePlainValue(items[i]));
    return copy;
  }
  const src = value as Record<string, Object | null | undefined>;
  const out: Record<string, Object | null | undefined> = {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    out[key] = clonePlainValue(src[key]);
  }
  return out;
}

export function scheduledAutomationPatch(title: string, body: string, cron: string, existing: XopcAutomation,
  timeZone?: string): XopcAutomationWrite {
  // Preserve server-owned fields on trigger/action without mutating the loaded record.
  const trigger = clonePlainValue(existing.trigger) as XopcTrigger;
  const action = clonePlainValue(existing.action) as XopcAutomationAction;
  const schedule = trigger.schedule;
  if (trigger.kind !== 'schedule' || schedule?.kind !== 'cron' || action.kind !== 'agent') {
    throw new Error('AUTOMATION_NOT_MOBILE_EDITABLE');
  }
  schedule.expr = cron.trim();
  if (timeZone !== undefined) schedule.tz = timeZone.trim() || undefined;
  action.instruction = body.trim();
  return { name: title.trim(), expectedRevision: existing.updatedAtMs, trigger, action };
}
