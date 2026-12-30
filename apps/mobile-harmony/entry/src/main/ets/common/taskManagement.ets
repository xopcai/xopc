import type {
  XopcWorkspaceItem, XopcMobileTaskRun, XopcMobileTaskWait,
  XopcTaskCommand, XopcTaskPatch, XopcTaskWaitInput, XopcMobileTaskDetailResult
} from '../model/workspace';

export function isTerminalTaskStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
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
