import { randomUUID } from 'node:crypto';
import type {
  BrowserActivityDriver,
  BrowserTakeoverKind,
  BrowserTakeoverPhase,
  BrowserTakeoverView,
} from '@xopcai/gateway-contract';

import { DurableState } from '../storage/sqlite/durable-state.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { findSessionInputByRunId, getSessionInputById, getSessionInputState, insertSessionInput, type SessionInput } from '../storage/sqlite/session-input-repository.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';

import { browserSubagentRegistry } from './subagent-registry.js';
import type { BrowserAssistanceCategory, BrowserLoginFormHints } from './takeover-detection.js';
import { stagedVaultSaves } from './vault/staged-save.js';

export interface BrowserAssistanceCheckpoint {
  resumeId?: string;
  browserTarget?: 'builtin' | 'chrome';
  toolSurface?: 'browser' | 'browser_use' | 'mcp';
  browserSessionId: string;
  category?: BrowserAssistanceCategory;
  kind?: BrowserTakeoverKind;
  title?: string;
  amountText?: string;
  driver?: BrowserActivityDriver;
  reason: string;
  url: string;
  titlePage?: string;
  formHints?: BrowserLoginFormHints;
  extensionTab?: { endpointId: string; tabId: number; origin: string };
}

export interface BrowserAssistance {
  id: string;
  conversationId: string;
  transcriptId: string;
  originRunId: string;
  toolCallId: string;
  checkpoint: BrowserAssistanceCheckpoint;
  phase?: BrowserTakeoverPhase;
  version: number;
  createdAt: number;
  updatedAt?: number;
  /** Soft pin deadline until which the live browser session stays pinned while waiting for human takeover. */
  pinDeadlineAt?: number;
  /** Hard expiry timestamp after which an unhandled open wait is automatically cancelled. */
  hardExpiresAt?: number;
  status: 'open' | 'queued' | 'resuming' | 'completed' | 'cancelled';
  queuedInputId?: string;
  taskRunId?: string;
  objectiveInputId?: string;
}

const DEFAULT_ASSISTANCE_PIN_TTL_MS = 10 * 60_000;
const DEFAULT_ASSISTANCE_HARD_TTL_MS = 2 * 60 * 60_000;

export function resolveBrowserAssistancePinTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.XOPC_BROWSER_ASSISTANCE_PIN_TTL_MS);
  if (Number.isFinite(raw) && raw >= 60_000 && raw <= 60 * 60_000) return Math.floor(raw);
  return DEFAULT_ASSISTANCE_PIN_TTL_MS;
}

export function resolveBrowserAssistanceHardTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const pinTtlMs = resolveBrowserAssistancePinTtlMs(env);
  const raw = Number(env.XOPC_BROWSER_ASSISTANCE_HARD_TTL_MS);
  if (Number.isFinite(raw) && raw >= 5 * 60_000 && raw <= 24 * 60 * 60_000) {
    return Math.max(pinTtlMs, Math.floor(raw));
  }
  return Math.max(pinTtlMs, DEFAULT_ASSISTANCE_HARD_TTL_MS);
}

export function resolveBrowserAssistanceHardExpiresAt(
  wait: Pick<BrowserAssistance, 'createdAt' | 'hardExpiresAt'>,
): number {
  return wait.hardExpiresAt ?? (wait.createdAt + resolveBrowserAssistanceHardTtlMs());
}

export class BrowserAssistanceError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
    this.name = 'BrowserAssistanceError';
  }
}

const waits = new DurableState<BrowserAssistance>('browser.assistance');
const notificationIntents = new DurableState<string>('browser.assistance.notifications');
const dismissalIntents = new DurableState<{ waitId: string; conversationId: string; settledAt: number }>('browser.assistance.dismissals');

export function pendingBrowserAssistanceNotifications(): Array<[string, string]> {
  return notificationIntents.entries();
}

export function settleBrowserAssistanceNotification(conversationId: string): void {
  notificationIntents.delete(conversationId);
}

export function pendingBrowserAssistanceDismissals(): Array<[string, { waitId: string; conversationId: string; settledAt: number }]> {
  return dismissalIntents.entries();
}

export function settleBrowserAssistanceDismissal(waitId: string): void {
  dismissalIntents.delete(waitId);
}

export function rebindBrowserAssistanceSession(
  conversationId: string,
  waitId: string,
  browserSessionId: string,
  updates?: { url?: string; title?: string; pinTtlMs?: number },
): BrowserAssistance | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  return runSqliteWriteTransaction(() => {
    const wait = browserAssistance(conversationId);
    if (!wait || wait.id !== waitId || wait.status !== 'open') return undefined;
    const now = Date.now();
    const hardExpiresAt = resolveBrowserAssistanceHardExpiresAt(wait);
    if (now >= hardExpiresAt) return undefined;
    const next: BrowserAssistance = {
      ...wait,
      checkpoint: {
        ...wait.checkpoint,
        browserSessionId,
        ...(updates?.url ? { url: updates.url } : {}),
        ...(updates?.title ? { title: updates.title } : {}),
      },
      pinDeadlineAt: Math.min(now + (updates?.pinTtlMs ?? resolveBrowserAssistancePinTtlMs()), hardExpiresAt),
      hardExpiresAt,
      updatedAt: Math.max(now, (wait.updatedAt ?? wait.createdAt) + 1),
      version: wait.version + 1,
    };
    waits.set(conversationId, next);
    return next;
  });
}

function markTaskWaiting(wait: BrowserAssistance): void {
  if (!wait.taskRunId) return;
  const runs = new TaskRunRepository();
  const run = runs.get(wait.taskRunId);
  if (run?.status !== 'running') return;
  if (!runs.listActiveWaits(run.taskId).some(item => item.taskRunId === run.id && item.condition.browserAssistanceId === wait.id)) {
    runs.createWait({
      taskId: run.taskId,
      taskRunId: run.id,
      kind: 'user_input',
      reason: wait.checkpoint.reason || 'Browser requires manual operation',
      condition: { browserAssistanceId: wait.id, browserSessionId: wait.checkpoint.browserSessionId },
    });
  }
  runs.setStatus({ runId: run.id, expectedVersion: run.version, from: ['running'], to: 'waiting', actor: { kind: 'system' } });
}

export function toBrowserTakeoverView(wait: BrowserAssistance, nowMs = Date.now()): BrowserTakeoverView {
  let site: string | undefined;
  try {
    if (wait.checkpoint.url) site = new URL(wait.checkpoint.url).hostname.replace(/^www\./, '');
  } catch {
    site = undefined;
  }
  const kind: BrowserTakeoverKind = wait.checkpoint.kind
    ?? (wait.checkpoint.category === 'captcha' ? 'captcha'
      : wait.checkpoint.category === 'payment' ? 'payment'
        : wait.checkpoint.category === 'login' || wait.checkpoint.category === 'mfa' ? 'login'
          : 'other');
  const expiresAt = resolveBrowserAssistanceHardExpiresAt(wait);
  let phase: BrowserTakeoverPhase;
  if (wait.status === 'completed' || wait.status === 'queued' || wait.status === 'resuming') {
    phase = 'completed';
  } else if (wait.status === 'cancelled' || (wait.status === 'open' && nowMs >= expiresAt)) {
    phase = 'expired';
  } else {
    phase = wait.phase ?? 'pending';
  }
  const title = wait.checkpoint.title?.trim()
    || (kind === 'captcha' ? '完成人机验证'
      : kind === 'payment' ? '确认订单支付'
        : kind === 'login' ? `登录 ${site ?? '网站'}`
          : `在浏览器中完成操作`);
  return {
    assistanceId: wait.id,
    conversationId: wait.conversationId,
    runId: wait.originRunId,
    toolCallId: wait.toolCallId,
    revision: wait.version,
    kind,
    title,
    message: wait.checkpoint.reason,
    ...(wait.checkpoint.amountText ? { amountText: wait.checkpoint.amountText } : {}),
    phase,
    ...(site ? { site } : {}),
    ...(wait.checkpoint.url ? { url: wait.checkpoint.url } : {}),
    ...(wait.checkpoint.driver ? { driver: wait.checkpoint.driver } : {}),
    browserSessionId: wait.checkpoint.browserSessionId,
    expiresAt,
    createdAt: wait.createdAt,
    updatedAt: wait.updatedAt ?? wait.createdAt,
  };
}

export function refreshBrowserAssistancePin(
  conversationId: string,
  assistanceId?: string,
  nowMs = Date.now(),
): BrowserAssistance | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  return runSqliteWriteTransaction(() => {
    const wait = browserAssistance(conversationId);
    if (!wait || wait.status !== 'open' || (assistanceId && wait.id !== assistanceId)) return undefined;
    const hardExpiresAt = resolveBrowserAssistanceHardExpiresAt(wait);
    if (nowMs >= hardExpiresAt) return undefined;
    const nextPinDeadlineAt = Math.min(nowMs + resolveBrowserAssistancePinTtlMs(), hardExpiresAt);
    if (wait.pinDeadlineAt !== undefined && wait.pinDeadlineAt >= nextPinDeadlineAt) return wait;
    const next: BrowserAssistance = {
      ...wait,
      pinDeadlineAt: nextPinDeadlineAt,
      hardExpiresAt,
      updatedAt: Math.max(nowMs, (wait.updatedAt ?? wait.createdAt) + 1),
    };
    waits.set(conversationId, next);
    return next;
  });
}

function finalizeExpiredTaskRun(wait: BrowserAssistance): void {
  if (!wait.taskRunId) return;
  const runs = new TaskRunRepository();
  const run = runs.get(wait.taskRunId);
  if (!run || !['queued', 'running', 'waiting', 'verifying'].includes(run.status)) return;
  for (const item of runs.listActiveWaits(run.taskId)) {
    if (item.condition.browserAssistanceId === wait.id) {
      runs.resolveWait({ waitId: item.id, actor: { kind: 'system' }, resolution: { expired: true } });
    }
  }
  runs.finalize({
    runId: run.id,
    expectedVersion: run.version,
    actor: { kind: 'system' },
    terminalCode: 'browser_assistance_expired',
    receipt: {
      status: 'cancelled',
      summary: 'Browser assistance timed out',
      changes: [],
      evidence: [],
      verification: { status: 'unverified', checks: [] },
      remainingWork: [],
      needsUser: false,
      completionVerdict: 'not_achieved',
    },
  });
}

function expireOpenWaitInTransaction(wait: BrowserAssistance, nowMs: number): BrowserAssistance {
  stagedVaultSaves.clear(wait.conversationId);
  finalizeExpiredTaskRun(wait);
  dismissalIntents.set(wait.id, { waitId: wait.id, conversationId: wait.conversationId, settledAt: nowMs });
  const next: BrowserAssistance = {
    ...wait,
    status: 'cancelled',
    updatedAt: Math.max(nowMs, (wait.updatedAt ?? wait.createdAt) + 1),
    version: wait.version + 1,
  };
  waits.set(wait.conversationId, next);
  return next;
}

export function expireBrowserAssistanceIfNeeded(
  conversationId: string,
  nowMs = Date.now(),
): BrowserAssistance | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  return runSqliteWriteTransaction(() => {
    const wait = browserAssistance(conversationId);
    if (!wait || wait.status !== 'open') return undefined;
    if (nowMs < resolveBrowserAssistanceHardExpiresAt(wait)) return undefined;
    return expireOpenWaitInTransaction(wait, nowMs);
  });
}

export function sweepExpiredBrowserAssistance(
  nowMs = Date.now(),
  shouldSkip?: (conversationId: string) => boolean,
): BrowserAssistance[] {
  if (!isXopcDatabaseOpen()) return [];
  const expired: BrowserAssistance[] = [];
  runSqliteWriteTransaction(() => {
    for (const wait of [...waits.values()]) {
      if (wait.status !== 'open') continue;
      if (shouldSkip?.(wait.conversationId)) continue;
      if (browserAssistance(wait.conversationId)?.id !== wait.id) continue;
      if (nowMs < resolveBrowserAssistanceHardExpiresAt(wait)) continue;
      expired.push(expireOpenWaitInTransaction(wait, nowMs));
    }
  });
  return expired;
}

export function updateBrowserAssistancePhase(
  conversationId: string,
  assistanceId: string,
  phase: 'pending' | 'controlling' | 'in_progress',
): BrowserAssistance | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  return runSqliteWriteTransaction(() => {
    const wait = browserAssistance(conversationId);
    if (!wait || wait.id !== assistanceId || wait.status !== 'open') return undefined;
    const now = Date.now();
    const next: BrowserAssistance = {
      ...wait,
      phase,
      updatedAt: Math.max(now, (wait.updatedAt ?? wait.createdAt) + 1),
      version: wait.version + 1,
    };
    waits.set(conversationId, next);
    return next;
  });
}

export function browserAssistance(conversationId: string): BrowserAssistance | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const wait = waits.get(conversationId);
  if (wait && readCurrentTranscriptId(getSqliteDatabase(), conversationId) !== wait.transcriptId) {
    waits.delete(conversationId);
    return undefined;
  }
  return wait;
}

export function isBrowserAssistanceSuspended(conversationId: string, runId: string): boolean {
  const wait = browserAssistance(conversationId);
  return Boolean(wait && wait.originRunId === runId && ['open', 'queued', 'resuming'].includes(wait.status));
}

export function getBrowserResumeInput(conversationId: string, runId: string): SessionInput | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const state = getSessionInputState(conversationId);
  if (state.activeRunId !== runId || !state.activeInputId) return undefined;
  const input = getSessionInputById(conversationId, state.activeInputId);
  return input?.kind === 'browser_resume' ? input : undefined;
}

export function requireBrowserAssistance(
  conversationId: string,
  runId: string,
  toolCallId: string,
  checkpoint: BrowserAssistanceCheckpoint,
  notifyUser = true,
): BrowserAssistance {
  if (!isXopcDatabaseOpen()) {
    throw new BrowserAssistanceError('BROWSER_ASSISTANCE_UNAVAILABLE', 'Database is unavailable for browser assistance.', 503);
  }
  return runSqliteWriteTransaction(db => {
    const transcriptId = readCurrentTranscriptId(db, conversationId);
    if (!transcriptId) {
      throw new BrowserAssistanceError('BROWSER_CONVERSATION_NOT_FOUND', 'Browser assistance requires a saved conversation.', 409);
    }
    const current = browserAssistance(conversationId);
    if (current?.originRunId === runId && current.toolCallId === toolCallId && current.status === 'open') return current;
    const origin = findSessionInputByRunId(conversationId, runId);
    const now = Date.now();
    const wait: BrowserAssistance = {
      id: randomUUID(),
      conversationId,
      transcriptId,
      originRunId: runId,
      toolCallId,
      checkpoint,
      phase: 'pending',
      status: 'open',
      version: (current?.version ?? 0) + 1,
      createdAt: now,
      updatedAt: now,
      pinDeadlineAt: now + resolveBrowserAssistancePinTtlMs(),
      hardExpiresAt: now + resolveBrowserAssistanceHardTtlMs(),
      taskRunId: origin?.taskRunId,
      objectiveInputId: current?.queuedInputId === origin?.id ? current?.objectiveInputId : origin?.id,
    };
    markTaskWaiting(wait);
    waits.set(conversationId, wait);
    if (notifyUser) notificationIntents.set(conversationId, wait.id);
    return wait;
  });
}

export function cancelBrowserAssistance(conversationId: string): void {
  stagedVaultSaves.clear(conversationId);
  if (!isXopcDatabaseOpen()) return;
  runSqliteWriteTransaction(() => {
    const wait = isXopcDatabaseOpen() ? waits.get(conversationId) : undefined;
    if (!wait || ['completed', 'cancelled'].includes(wait.status)) return;
    if (wait.taskRunId && ['open', 'queued', 'resuming'].includes(wait.status)) {
      const runs = new TaskRunRepository();
      const run = runs.get(wait.taskRunId);
      if (run && ['queued', 'running', 'waiting', 'verifying'].includes(run.status)) {
        for (const item of runs.listActiveWaits(run.taskId)) {
          if (item.condition.browserAssistanceId === wait.id) {
            runs.resolveWait({ waitId: item.id, actor: { kind: 'user' }, resolution: { cancelled: true } });
          }
        }
        runs.finalize({
          runId: run.id,
          expectedVersion: run.version,
          actor: { kind: 'user' },
          terminalCode: 'cancelled_by_user',
          receipt: {
            status: 'cancelled',
            summary: 'Browser task cancelled',
            changes: [],
            evidence: [],
            verification: { status: 'unverified', checks: [] },
            remainingWork: [],
            needsUser: false,
            completionVerdict: 'not_achieved',
          },
        });
      }
    }
    if (wait.status === 'open') {
      dismissalIntents.set(wait.id, { waitId: wait.id, conversationId, settledAt: Date.now() });
    }
    waits.set(conversationId, { ...wait, status: 'cancelled', version: wait.version + 1 });
  });
}

export function queueBrowserAssistance(
  conversationId: string,
  waitId: string,
  options?: { resumeNote?: string },
): BrowserAssistance {
  return runSqliteWriteTransaction(() => {
    const wait = browserAssistance(conversationId);
    if (!wait || wait.id !== waitId || wait.status === 'cancelled') {
      throw new BrowserAssistanceError('BROWSER_ASSISTANCE_CHANGED', 'The browser task changed. Refresh before continuing.', 409);
    }
    if (wait.status !== 'open') return wait;
    const original = (wait.objectiveInputId ? getSessionInputById(conversationId, wait.objectiveInputId) : undefined)
      ?? findSessionInputByRunId(conversationId, wait.originRunId);
    const resumeId = wait.checkpoint.resumeId;
    const resume = resumeId && browserSubagentRegistry.get(resumeId, conversationId);
    const target = wait.checkpoint.browserTarget ? `, browserTarget: "${wait.checkpoint.browserTarget}"` : '';
    const observeHint = resume
      ? `使用 delegate_subagent(mode="browser", resumeId="${resume.resumeId}"${target}) 恢复原浏览器任务，先观察当前页面，避免重复执行已完成的操作。`
      : wait.checkpoint.toolSurface === 'mcp'
      ? `请先调用 xopc_browser_read({}) 读取当前最新页面状态，不要重复用户已经完成的登录或表单操作，然后继续完成原任务。`
      : `请先调用 browser({ code: "return await page.observe()"${target} }) 读取当前最新页面状态，不要重复用户已经完成的登录或表单操作，然后继续完成原任务。`;
    const resumePrefix = options?.resumeNote?.trim()
      ? options.resumeNote.trim()
      : '用户已完成浏览器上的人工操作并交还控制权，请继续原任务。';
    const input = insertSessionInput({
      id: randomUUID(),
      conversationId,
      expectedTranscriptId: wait.transcriptId,
      clientMessageId: `browser-assistance:${wait.id}`,
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      kind: 'browser_resume',
      content: `${resumePrefix}原请求时间：${new Date(original?.createdAtMs ?? wait.createdAt).toISOString()}；原目标：${original?.content ?? wait.checkpoint.reason}。${observeHint}`,
      origin: { type: 'system', source: 'internal' },
      thinking: original?.thinking,
      taskRunId: original?.taskRunId,
      contextRefs: original?.contextRefs,
      contextSnapshots: original?.contextSnapshots,
    });
    if (input.kind !== 'browser_resume' || input.origin.type !== 'system' || input.origin.source !== 'internal' || input.status !== 'queued') {
      throw new BrowserAssistanceError('BROWSER_ASSISTANCE_CHANGED', 'The continuation request changed. Refresh before continuing.', 409);
    }
    const next: BrowserAssistance = {
      ...wait,
      status: 'queued',
      queuedInputId: input.id,
      version: wait.version + 1,
    };
    dismissalIntents.set(wait.id, { waitId: wait.id, conversationId, settledAt: Date.now() });
    waits.set(conversationId, next);
    return next;
  });
}

export function consumeBrowserAssistance(input: SessionInput): boolean {
  if (input.clientMessageId.startsWith('browser-input:')) return true;
  if (input.kind !== 'browser_resume' && !input.clientMessageId.startsWith('browser-assistance:')) return true;
  return runSqliteWriteTransaction(() => {
    const wait = browserAssistance(input.conversationId);
    if (!wait || wait.queuedInputId !== input.id || wait.status !== 'queued'
      || input.origin.type !== 'system' || input.origin.source !== 'internal') return false;
    if (wait.taskRunId) {
      const runs = new TaskRunRepository();
      const run = runs.get(wait.taskRunId);
      if (!run || run.status !== 'waiting') return false;
      const active = runs.listActiveWaits(run.taskId).filter(item => item.taskRunId === run.id);
      if (active.some(item => item.condition.browserAssistanceId !== wait.id)) return false;
      for (const item of active) {
        runs.resolveWait({ waitId: item.id, actor: { kind: 'system' }, resolution: { browserAssistanceId: wait.id } });
      }
      runs.setStatus({ runId: run.id, expectedVersion: run.version, from: ['waiting'], to: 'running', actor: { kind: 'system' } });
    }
    waits.set(input.conversationId, { ...wait, status: 'resuming', version: wait.version + 1 });
    return true;
  });
}

export type BrowserAssistanceFinishOutcome =
  | boolean
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'suspended'
  | 'interrupted';

export function finishBrowserAssistance(input: SessionInput, outcome: BrowserAssistanceFinishOutcome): void {
  if (!isXopcDatabaseOpen()) return;
  const resolvedOutcome = outcome === true ? 'completed' : outcome === false ? 'failed' : outcome;
  runSqliteWriteTransaction(() => {
    const wait = browserAssistance(input.conversationId);
    if (!wait || wait.queuedInputId !== input.id || !['queued', 'resuming'].includes(wait.status)) return;
    if (resolvedOutcome === 'completed' || resolvedOutcome === 'suspended') {
      waits.set(input.conversationId, {
        ...wait,
        status: 'completed',
        version: wait.version + 1,
      });
      return;
    }
    if (resolvedOutcome === 'cancelled') {
      waits.set(input.conversationId, {
        ...wait,
        status: 'cancelled',
        version: wait.version + 1,
      });
      return;
    }
    const now = Date.now();
    const next: BrowserAssistance = {
      ...wait,
      status: 'open',
      id: randomUUID(),
      queuedInputId: undefined,
      pinDeadlineAt: now + resolveBrowserAssistancePinTtlMs(),
      hardExpiresAt: now + resolveBrowserAssistanceHardTtlMs(),
      version: wait.version + 1,
    };
    markTaskWaiting(next);
    waits.set(input.conversationId, next);
  });
}

export function reconcileBrowserAssistance(): string[] {
  if (!isXopcDatabaseOpen()) return [];
  const conversations: string[] = [];
  runSqliteWriteTransaction(() => {
    const now = Date.now();
    for (const wait of [...waits.values()]) {
      if (browserAssistance(wait.conversationId)?.id !== wait.id) continue;
      const input = wait.queuedInputId ? getSessionInputById(wait.conversationId, wait.queuedInputId) : undefined;
      if (wait.status === 'resuming' || (wait.status === 'queued' && input?.status !== 'queued')) {
        if (input?.status === 'completed' || input?.status === 'suspended') {
          waits.set(wait.conversationId, { ...wait, status: 'completed', version: wait.version + 1 });
          continue;
        }
        if (input?.status === 'cancelled') {
          waits.set(wait.conversationId, { ...wait, status: 'cancelled', version: wait.version + 1 });
          continue;
        }
        const next: BrowserAssistance = {
          ...wait,
          status: 'open',
          queuedInputId: undefined,
          id: randomUUID(),
          pinDeadlineAt: now + resolveBrowserAssistancePinTtlMs(),
          hardExpiresAt: now + resolveBrowserAssistanceHardTtlMs(),
          version: wait.version + 1,
        };
        markTaskWaiting(next);
        waits.set(wait.conversationId, next);
      } else if (wait.status === 'queued') {
        conversations.push(wait.conversationId);
      }
    }
  });
  return conversations;
}
