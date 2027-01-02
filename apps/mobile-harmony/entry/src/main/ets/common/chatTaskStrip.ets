import { XopcProductDelivery } from '../model/chat';

export type XopcTaskStripTone = 'accent' | 'success' | 'warning' | 'danger';
export type XopcTaskStripIconKind = 'clock' | 'check' | 'info' | 'alert' | 'list';

export interface XopcTaskStripPresentation {
  tone: XopcTaskStripTone;
  iconKind: XopcTaskStripIconKind;
  statusText: string;
  detailText: string;
}

export function resolveChatTaskStrip(delivery: XopcProductDelivery, zh: boolean): XopcTaskStripPresentation {
  const rawStatus = (delivery.primary?.status || '').trim().toLowerCase();
  const rawOperation = (delivery.operation || '').trim().toLowerCase();
  const key = rawStatus.length > 0 ? rawStatus : rawOperation;

  let tone: XopcTaskStripTone = 'accent';
  let iconKind: XopcTaskStripIconKind = 'list';
  let statusText: string = zh ? '查看任务' : 'View task';

  if (key === 'completed' || key === 'done' || key === 'succeeded') {
    tone = 'success';
    iconKind = 'check';
    statusText = zh ? '已完成' : 'Completed';
  } else if (key === 'failed' || key === 'error') {
    tone = 'danger';
    iconKind = 'alert';
    statusText = zh ? '执行失败' : 'Failed';
  } else if (key === 'cancelled' || key === 'canceled') {
    tone = 'danger';
    iconKind = 'alert';
    statusText = zh ? '已取消' : 'Cancelled';
  } else if (
    key === 'waiting_user' || key === 'needs_review' || key === 'review'
    || key === 'pending_review' || key === 'needs_attention'
  ) {
    tone = 'warning';
    iconKind = 'info';
    statusText = zh ? '需要你处理' : 'Needs you';
  } else if (key === 'waiting' || key === 'blocked' || key === 'paused') {
    tone = 'warning';
    iconKind = 'info';
    statusText = zh ? '等待条件' : 'Waiting';
  } else if (key === 'inbox') {
    tone = 'warning';
    iconKind = 'info';
    statusText = zh ? '收件箱' : 'Inbox';
  } else if (key === 'queued') {
    tone = 'accent';
    iconKind = 'clock';
    statusText = zh ? '排队中' : 'Queued';
  } else if (key === 'verifying') {
    tone = 'accent';
    iconKind = 'clock';
    statusText = zh ? '验证中' : 'Verifying';
  } else if (
    key === 'running' || key === 'in_progress' || key === 'active'
    || key === 'started' || key === 'created' || key === 'updated'
  ) {
    tone = 'accent';
    iconKind = 'clock';
    statusText = zh ? '进行中' : 'In progress';
  }

  const projectTitle = (delivery.primary?.projectTitle || '').trim();
  const summary = (delivery.primary?.summary || '').trim();
  const detailText = projectTitle.length > 0
    ? projectTitle
    : (summary.length > 0 ? summary : (zh ? '任务' : 'Task'));

  return {
    tone,
    iconKind,
    statusText,
    detailText,
  };
}
