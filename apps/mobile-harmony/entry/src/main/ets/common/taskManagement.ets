import type {
  XopcWorkspaceItem, XopcMobileTaskRun, XopcMobileTaskWait, XopcMobileTaskReceipt,
  XopcTaskCommand, XopcTaskPatch, XopcTaskWaitInput, XopcMobileTaskDetailResult
} from '../model/workspace';

export type XopcTaskFilterGroup = 'attention' | 'in_progress' | 'completed' | 'all';

export interface XopcTaskTrayState {
  status: string;
  tone: 'accent' | 'attention' | 'danger' | 'success' | 'neutral';
  title: string;
  actionKind: 'cancel' | 'resume' | 'resolve_wait' | 'retry' | 'reopen' | 'detail' | '';
  actionLabel: string;
  waitId: string;
}

export interface XopcTaskQuickListAction {
  kind: 'resume' | 'open_chat';
  tone: 'danger' | 'attention';
}

export function isTerminalTaskStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

export function effectiveTaskStatus(item: XopcWorkspaceItem): string {
  return (item.displayStatus || item.status || '').trim().toLowerCase();
}

export function taskFilterGroup(item: XopcWorkspaceItem): XopcTaskFilterGroup {
  const status = effectiveTaskStatus(item);
  if (status === 'waiting_user' || status === 'failed') return 'attention';
  if (status === 'running' || status === 'queued') return 'in_progress';
  if (status === 'completed' || status === 'cancelled') return 'completed';
  if (item.needsAttention === true) return 'attention';
  return isTerminalTaskStatus(status) ? 'completed' : 'in_progress';
}

export function matchesTaskFilterGroup(item: XopcWorkspaceItem, filter: string): boolean {
  if (filter === 'all') return true;
  const group = taskFilterGroup(item);
  if (filter === 'attention') return group === 'attention';
  if (filter === 'in_progress' || filter === 'primary') return group === 'in_progress';
  if (filter === 'completed' || filter === 'secondary') return group === 'completed';
  return true;
}

export function taskQuickListAction(item: XopcWorkspaceItem): XopcTaskQuickListAction | undefined {
  const status = effectiveTaskStatus(item);
  if (status === 'failed') {
    return { kind: item.actions.includes('resume') ? 'resume' : 'open_chat', tone: 'danger' };
  }
  if (status === 'waiting_user') {
    return { kind: 'open_chat', tone: 'attention' };
  }
  return undefined;
}

export function taskActiveWait(item: XopcWorkspaceItem | undefined): XopcMobileTaskWait | undefined {
  const waits = item?.taskDetail?.waits ?? [];
  const interactive = waits.find((entry: XopcMobileTaskWait): boolean =>
    entry.status === 'active' && entry.kind !== 'paused');
  if (interactive) return interactive;
  return waits.find((entry: XopcMobileTaskWait): boolean => entry.status === 'active');
}

export function taskPausedWaitId(item: XopcWorkspaceItem): string {
  const wait = (item.taskDetail?.waits ?? []).find((entry: XopcMobileTaskWait): boolean =>
    entry.status === 'active' && entry.kind === 'paused');
  return wait?.id ?? '';
}

export function taskActiveRootRun(item: XopcWorkspaceItem): XopcMobileTaskRun | undefined {
  return (item.taskDetail?.runs ?? []).find((run: XopcMobileTaskRun): boolean =>
    !run.parentRunId && ['queued', 'running', 'waiting', 'verifying'].includes(run.status ?? ''));
}

function latestReceiptSummary(item: XopcWorkspaceItem | undefined): string {
  const receipts = item?.taskDetail?.receipts ?? [];
  let latest: XopcMobileTaskReceipt | undefined = undefined;
  for (let i = 0; i < receipts.length; i++) {
    const entry = receipts[i];
    if (!latest || entry.finalizedAt > latest.finalizedAt) latest = entry;
  }
  return (latest?.summary ?? '').trim();
}

export function resolveTaskTrayState(
  item: XopcWorkspaceItem | undefined,
  fallbackStatus: string | undefined,
  isZh: boolean,
): XopcTaskTrayState {
  const status = (item ? effectiveTaskStatus(item) : (fallbackStatus ?? '').trim().toLowerCase());
  const actions = item?.actions ?? [];
  const wait = taskActiveWait(item);
  const attentionSummary = (item?.taskDetail?.attention?.[0]?.summary ?? '').trim();
  const reason = (item?.taskDetail?.presentation?.reason || item?.statusReason || '').trim();

  if (status === 'running' || status === 'queued') {
    const liveLabel = status === 'queued'
      ? (isZh ? '排队中' : 'Queued')
      : (isZh ? '进行中' : 'Running');
    const title = reason ? `${liveLabel} · ${reason}` : liveLabel;
    const canCancel = actions.includes('cancel');
    return {
      status,
      tone: 'accent',
      title,
      actionKind: canCancel ? 'cancel' : 'detail',
      actionLabel: canCancel ? (isZh ? '停止' : 'Stop') : (isZh ? '查看详情' : 'Details'),
      waitId: '',
    };
  }

  if (status === 'waiting_user') {
    const waitReason = (wait?.reason ?? '').trim() || attentionSummary || reason
      || (isZh ? '等待你的确认' : 'Waiting for your input');
    if (wait?.id && actions.includes('resolve_wait') && wait.kind === 'paused') {
      return {
        status,
        tone: 'attention',
        title: waitReason,
        actionKind: 'resolve_wait',
        actionLabel: isZh ? '继续执行' : 'Resume',
        waitId: wait.id,
      };
    }
    if (actions.includes('resume')) {
      return {
        status,
        tone: 'attention',
        title: waitReason,
        actionKind: 'resume',
        actionLabel: isZh ? '继续执行' : 'Continue',
        waitId: wait?.id ?? '',
      };
    }
    return {
      status,
      tone: 'attention',
      title: waitReason,
      actionKind: 'detail',
      actionLabel: isZh ? '立即处理' : 'Review',
      waitId: wait?.id ?? '',
    };
  }

  if (status === 'failed') {
    const failureText = reason || attentionSummary || latestReceiptSummary(item)
      || (isZh ? '任务执行失败' : 'Task failed');
    const primaryAction = item?.taskDetail?.presentation?.primaryAction;
    if (actions.includes('resume')) {
      return {
        status,
        tone: 'danger',
        title: failureText,
        actionKind: 'resume',
        actionLabel: isZh ? '断点续跑' : 'Resume',
        waitId: '',
      };
    }
    if (primaryAction?.type === 'retry_run' && primaryAction.runId) {
      return {
        status,
        tone: 'danger',
        title: failureText,
        actionKind: 'retry',
        actionLabel: isZh ? '断点续跑' : 'Resume',
        waitId: '',
      };
    }
    if (actions.includes('reopen')) {
      return {
        status,
        tone: 'danger',
        title: failureText,
        actionKind: 'reopen',
        actionLabel: isZh ? '重新打开' : 'Reopen',
        waitId: '',
      };
    }
    return {
      status,
      tone: 'danger',
      title: failureText,
      actionKind: 'detail',
      actionLabel: isZh ? '查看详情' : 'Details',
      waitId: '',
    };
  }

  if (status === 'completed') {
    return {
      status,
      tone: 'success',
      title: isZh ? '已完成' : 'Completed',
      actionKind: 'detail',
      actionLabel: isZh ? '查看详情' : 'View details',
      waitId: '',
    };
  }

  if (status === 'cancelled') {
    const canReopen = actions.includes('reopen');
    return {
      status,
      tone: 'neutral',
      title: isZh ? '已取消' : 'Cancelled',
      actionKind: canReopen ? 'reopen' : 'detail',
      actionLabel: canReopen ? (isZh ? '重新打开' : 'Reopen') : (isZh ? '查看详情' : 'View details'),
      waitId: '',
    };
  }

  return {
    status,
    tone: 'neutral',
    title: isZh ? '任务详情' : 'Task details',
    actionKind: 'detail',
    actionLabel: isZh ? '查看详情' : 'View details',
    waitId: '',
  };
}

export function taskCommand(item: XopcWorkspaceItem, action: string, agentId: string): XopcTaskCommand {
  const parts = action.split(':');
  const kind = parts[0] === 'cancel_task' ? 'cancel'
    : parts[0] === 'pause_task' ? 'add_wait'
      : parts[0] === 'resume_task' ? (item.actions.includes('resume') ? 'resume' : 'resolve_wait')
        : parts[0];
  if (!item.actions.includes(kind)) throw new Error('INVALID_ACTION');
  const command: XopcTaskCommand = { type: kind };
  if (kind === 'start') {
    if (!agentId.trim()) throw new Error('AGENT_REQUIRED');
    command.executor = { kind: 'agent', agentId: agentId.trim() };
  } else if (kind === 'reopen') {
    if (!isTerminalTaskStatus(item.status)) throw new Error('INVALID_ACTION');
  } else if (kind === 'add_wait') {
    const condition: Record<string, string> = {};
    const wait: XopcTaskWaitInput = { kind: 'paused', reason: 'Paused from mobile', condition };
    command.wait = wait;
  } else if (kind === 'resolve_wait') {
    const waitId = parts[1] || taskPausedWaitId(item);
    if (!waitId) throw new Error('INVALID_ACTION');
    command.waitId = waitId;
  } else if (!['complete', 'cancel', 'resume'].includes(kind)) {
    throw new Error('INVALID_ACTION');
  }
  return command;
}

export function taskRetryRunId(detail: XopcMobileTaskDetailResult): string {
  const action = detail.presentation?.primaryAction;
  if (!action || action.type !== 'retry_run' || !action.runId) throw new Error('TASK_RETRY_UNAVAILABLE');
  return action.runId;
}

export function taskPatch(item: XopcWorkspaceItem): XopcTaskPatch {
  return { expectedVersion: item.version, title: item.title.trim(), body: item.body,
    projectId: item.projectId?.trim() || null, priority: item.priority || 'normal', dueAt: item.dueAt ?? null };
}
