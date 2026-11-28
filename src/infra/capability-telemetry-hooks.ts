import type { TaskRunReceipt } from '@xopcai/gateway-contract';

export interface CapabilityTelemetryObserver {
  onTaskOutcome?: (taskRunId: string, receipt: Pick<TaskRunReceipt, 'status' | 'completionVerdict' | 'verification'>) => void;
  onTaskRevision?: (taskRunId: string) => void;
  onSkillRead?: (name: string, path: string, markdown: string) => void;
}

const observers = new Set<CapabilityTelemetryObserver>();

export function registerCapabilityTelemetryObserver(observer: CapabilityTelemetryObserver): () => void {
  observers.add(observer);
  return () => { observers.delete(observer); };
}

export function emitCapabilityTaskOutcome(
  taskRunId: string,
  receipt: Pick<TaskRunReceipt, 'status' | 'completionVerdict' | 'verification'>,
): void {
  for (const observer of observers) observer.onTaskOutcome?.(taskRunId, receipt);
}

export function emitCapabilityTaskRevision(taskRunId: string): void {
  for (const observer of observers) observer.onTaskRevision?.(taskRunId);
}

export function emitCapabilitySkillRead(name: string, path: string, markdown: string): void {
  for (const observer of observers) observer.onSkillRead?.(name, path, markdown);
}
