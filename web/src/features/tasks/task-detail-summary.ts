import type { TaskPresentation } from '@xopcai/gateway-contract';

import type { TaskDetail } from './home-api';
import { taskStatusBadgeTone } from './task-status';

/** Read the newest receipt for the current task contract, never an older objective. */
export function currentTaskReceipt(detail: TaskDetail) {
  const runIds = new Set(
    detail.runs
      .filter((run) => !run.parentRunId && run.contractVersion === detail.task.latestContractVersion)
      .map((run) => run.id),
  );
  return detail.receipts
    .filter((receipt) => runIds.has(receipt.runId))
    .sort((a, b) => b.finalizedAt - a.finalizedAt)[0];
}

export function summarizeTaskResult(detail: TaskDetail) {
  const receipt = currentTaskReceipt(detail);
  return {
    receipt,
    deliverables: detail.context.filter((item) => item.role === 'deliverable').length
      + (detail.deliverables?.length ?? 0),
  };
}

export type DetailStatusKey = TaskPresentation['status'];

export function detailStatusKey(detail: TaskDetail): DetailStatusKey {
  return detail.presentation.status;
}

export function detailStatusTone(status: DetailStatusKey): string {
  return taskStatusBadgeTone(status);
}
