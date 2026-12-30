import { taskRunResultKind } from '@xopcai/gateway-contract';

import type { TaskDetail } from './home-api';
import { taskCopy } from './task-copy';
import { summarizeTaskResult } from './task-detail-summary';

export function TaskResultStatus({ detail, language }: { detail: TaskDetail; language: 'zh' | 'en' }) {
  const result = summarizeTaskResult(detail);
  const zh = language === 'zh';
  const receiptLabel = result.receipt
    ? taskCopy(language).resultStatuses[taskRunResultKind(result.receipt)]
    : zh ? '尚无本版任务的执行结果' : 'No run result for this task version';
  const isTerminal = detail.status === 'completed' || detail.status === 'cancelled';
  return (
    <div className="mt-3 space-y-1 border-t border-edge-subtle pt-3 text-xs leading-5 text-fg-muted" aria-label={zh ? '执行与交付' : 'Execution and delivery'}>
      <p>{receiptLabel}{!isTerminal ? (zh ? '；任务仍未结束' : '; task remains open') : ''}</p>
      <p>
        {result.deliverables > 0
          ? (zh ? `已关联交付物：${result.deliverables} 项` : `Linked deliverables: ${result.deliverables}`)
          : (zh ? '尚无独立交付附件' : 'No standalone deliverables attached')}
      </p>
    </div>
  );
}
