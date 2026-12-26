import { getSessionInteractionPolicy } from '../session/interaction-policy-state.js';
import { commandRegistry, type CommandResult } from './command-registry.js';

export type TuiJob = Pick<CommandResult, 'id' | 'command' | 'cwd' | 'status' | 'exitCode' | 'durationMs' | 'aggregatedOutput' | 'tty' | 'cols' | 'rows' | 'outputLength'>;

function projectJob(job: CommandResult): TuiJob {
  return { id: job.id, command: job.command, cwd: job.cwd, status: job.status,
    tty: job.tty, cols: job.cols, rows: job.rows, outputLength: job.outputLength, exitCode: job.exitCode, durationMs: job.durationMs, aggregatedOutput: job.aggregatedOutput.slice(-8000) };
}

export function listTuiJobs(conversationId: string): TuiJob[] {
  return commandRegistry().list(conversationId).map(projectJob);
}

export function getTuiJob(conversationId: string, id: string): TuiJob {
  const job = commandRegistry().get(conversationId, id);
  if (!job) throw new Error('Background job not found in this conversation.');
  return projectJob(job);
}

export async function stopTuiJob(conversationId: string, id: string): Promise<void> {
  const job = await commandRegistry().cancel(conversationId, id);
  if (!job) throw new Error('Background job not found in this conversation.');
}

export function writeTuiJob(conversationId: string, id: string, text: string): void {
  const policy = getSessionInteractionPolicy(conversationId);
  if ((policy.mode === 'plan' || policy.access === 'read-only') && commandRegistry().get(conversationId, id)?.sandbox !== 'read-only') throw new Error('Process input requires a job started inside the read-only OS sandbox.');
  if (!commandRegistry().write(conversationId, id, text)) throw new Error('Background job is unavailable or its input is closed.');
}

export function resizeTuiJob(conversationId: string, id: string, cols: number, rows: number): void {
  if (!commandRegistry().resize(conversationId, id, cols, rows)) throw new Error("Terminal job is unavailable in this conversation.");
}
