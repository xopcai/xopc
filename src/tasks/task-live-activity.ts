import type { ToolActivity } from '@xopcai/gateway-contract';

import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

export interface TaskLiveBudgetSnapshot {
  spentTokens: number;
  spentCostMicrousd: number;
  unknownCostCalls: number;
  elapsedMs: number;
  toolCalls: number;
  maxPercent: number;
  handoffRequested: boolean;
  costAvailable: boolean;
}

export interface TaskLiveRecentAction {
  tool: string;
  summary: string;
  status: 'running' | 'completed';
  at: number;
}

export interface TaskLiveActivitySnapshot {
  taskId: string;
  runId: string;
  executorKind?: string;
  stage: 'starting' | 'tool_running' | 'tool_completed' | 'responding' | 'waiting_hitl' | 'parked';
  toolName?: string;
  stepCount: number;
  summary: string;
  planCompleted?: number;
  planTotal?: number;
  modifiedFilesCount?: number;
  recentActions?: TaskLiveRecentAction[];
  lastActivityAt?: number;
  lastProgressAt?: number;
  possiblyStalled?: boolean;
  budget?: TaskLiveBudgetSnapshot;
  updatedAt: number;
}

export interface TaskLiveActivityTelemetry extends TaskLiveActivitySnapshot {
  elapsedMs: number;
  idleMs: number;
  progressIdleMs: number;
}

const PERSIST_THROTTLE_MS = 3_000;
const MAX_RECENT_ACTIONS = 5;
const liveActivities = new Map<string, TaskLiveActivitySnapshot>();
const lastPersistByTask = new Map<string, { stage: string; at: number }>();

function describeToolAction(toolName: string, activity: ToolActivity | undefined, zh: boolean): string {
  if (toolName === 'web_search' || activity?.category === 'web' && activity.action === 'search') {
    return zh ? '正在搜索网页资料' : 'Searching the web';
  }
  if (toolName === 'web_fetch' || toolName === 'web_extract' || activity?.category === 'web') {
    return zh ? '正在读取网页内容' : 'Reading web page';
  }
  if (toolName === 'browser' || activity?.category === 'navigation') {
    return zh ? '正在操作浏览器页面' : 'Interacting with browser';
  }
  if (toolName === 'exec_command' || activity?.category === 'command') {
    return zh ? '正在运行命令或脚本' : 'Running command or script';
  }
  if (toolName === 'write_file' || toolName === 'apply_patch' || activity?.action === 'write' || activity?.action === 'edit') {
    return zh ? '正在编写或更新文件' : 'Writing or updating files';
  }
  if (toolName === 'publish_artifacts') {
    return zh ? '正在整理并发布交付物' : 'Publishing deliverables';
  }
  if (toolName === 'image_generation' || toolName === 'image_generate') {
    return zh ? '正在生成图像' : 'Generating image';
  }
  if (toolName === 'read_file' || toolName === 'read_media' || activity?.category === 'file') {
    return zh ? '正在读取文件资料' : 'Reading file inputs';
  }
  if (toolName === 'grep' || toolName === 'find' || activity?.category === 'code') {
    return zh ? '正在检索工作区内容' : 'Searching workspace';
  }
  if (toolName === 'xopc_tool_execute' || toolName === 'tool_search' || toolName === 'xopc_tool_describe') {
    return zh ? '正在访问已连接应用数据' : 'Querying connected app';
  }
  if (toolName === 'task_collaboration') {
    return zh ? '正在同步任务上下文' : 'Syncing task context';
  }
  return zh ? `正在执行 ${toolName}` : `Running ${toolName}`;
}

function formatSummary(actionText: string, stepCount: number, zh: boolean): string {
  if (stepCount <= 1) return actionText;
  return zh ? `${actionText}（第 ${stepCount} 步）` : `${actionText} (step ${stepCount})`;
}

function persistLiveState(snapshot: TaskLiveActivitySnapshot, force = false): void {
  if (!isXopcDatabaseOpen()) return;
  const last = lastPersistByTask.get(snapshot.taskId);
  if (!force && last && last.stage === snapshot.stage && snapshot.updatedAt - last.at < PERSIST_THROTTLE_MS) {
    return;
  }
  try {
    getSqliteDatabase().prepare(`
      INSERT INTO task_run_live_state (
        task_id, task_run_id, executor_kind, stage, current_tool, activity_summary,
        recent_actions_json, step_count, plan_completed, plan_total, modified_files_count,
        last_activity_at, last_progress_at, possibly_stalled, budget_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET
        task_run_id = excluded.task_run_id,
        executor_kind = excluded.executor_kind,
        stage = excluded.stage,
        current_tool = excluded.current_tool,
        activity_summary = excluded.activity_summary,
        recent_actions_json = excluded.recent_actions_json,
        step_count = excluded.step_count,
        plan_completed = excluded.plan_completed,
        plan_total = excluded.plan_total,
        modified_files_count = excluded.modified_files_count,
        last_activity_at = excluded.last_activity_at,
        last_progress_at = excluded.last_progress_at,
        possibly_stalled = excluded.possibly_stalled,
        budget_json = excluded.budget_json,
        updated_at = excluded.updated_at
    `).run(
      snapshot.taskId,
      snapshot.runId,
      snapshot.executorKind ?? 'internal',
      snapshot.stage,
      snapshot.toolName ?? null,
      snapshot.summary,
      JSON.stringify(snapshot.recentActions ?? []),
      snapshot.stepCount,
      snapshot.planCompleted ?? 0,
      snapshot.planTotal ?? 0,
      snapshot.modifiedFilesCount ?? 0,
      snapshot.lastActivityAt ?? snapshot.updatedAt,
      snapshot.lastProgressAt ?? snapshot.updatedAt,
      snapshot.possiblyStalled ? 1 : 0,
      snapshot.budget ? JSON.stringify(snapshot.budget) : null,
      snapshot.updatedAt,
    );
    lastPersistByTask.set(snapshot.taskId, { stage: snapshot.stage, at: snapshot.updatedAt });
  } catch {
    // Non-fatal when task row does not exist in isolated unit tests.
  }
}

function readPersistedLiveState(taskId: string): TaskLiveActivitySnapshot | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  try {
    const row = getSqliteDatabase().prepare(`
      SELECT task_id, task_run_id, executor_kind, stage, current_tool, activity_summary,
             recent_actions_json, step_count, plan_completed, plan_total, modified_files_count,
             last_activity_at, last_progress_at, possibly_stalled, budget_json, updated_at
      FROM task_run_live_state
      WHERE task_id = ?
    `).get(taskId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    let recentActions: TaskLiveRecentAction[] = [];
    try {
      const parsed = JSON.parse(String(row.recent_actions_json ?? '[]'));
      if (Array.isArray(parsed)) recentActions = parsed as TaskLiveRecentAction[];
    } catch { /* ignore */ }
    let budget: TaskLiveBudgetSnapshot | undefined;
    try {
      if (typeof row.budget_json === 'string' && row.budget_json) {
        budget = JSON.parse(row.budget_json) as TaskLiveBudgetSnapshot;
      }
    } catch { /* ignore */ }
    return {
      taskId: String(row.task_id),
      runId: String(row.task_run_id),
      executorKind: typeof row.executor_kind === 'string' ? row.executor_kind : 'internal',
      stage: row.stage as TaskLiveActivitySnapshot['stage'],
      ...(typeof row.current_tool === 'string' && row.current_tool ? { toolName: row.current_tool } : {}),
      stepCount: Number(row.step_count ?? 0),
      summary: String(row.activity_summary ?? ''),
      planCompleted: Number(row.plan_completed ?? 0),
      planTotal: Number(row.plan_total ?? 0),
      modifiedFilesCount: Number(row.modified_files_count ?? 0),
      recentActions,
      lastActivityAt: Number(row.last_activity_at ?? row.updated_at ?? Date.now()),
      lastProgressAt: Number(row.last_progress_at ?? row.updated_at ?? Date.now()),
      possiblyStalled: Number(row.possibly_stalled ?? 0) === 1,
      ...(budget ? { budget } : {}),
      updatedAt: Number(row.updated_at ?? Date.now()),
    };
  } catch {
    return undefined;
  }
}

function saveLiveState(snapshot: TaskLiveActivitySnapshot, forcePersist = false): void {
  liveActivities.set(snapshot.taskId, snapshot);
  persistLiveState(snapshot, forcePersist);
}

export function recordTaskLiveStart(taskId: string, runId: string, zh: boolean, executorKind = 'internal'): void {
  const now = Date.now();
  saveLiveState({
    taskId,
    runId,
    executorKind,
    stage: 'starting',
    stepCount: 0,
    summary: zh ? '已启动执行，正在准备上下文' : 'Started execution; preparing context',
    planCompleted: 0,
    planTotal: 0,
    modifiedFilesCount: 0,
    recentActions: [],
    lastActivityAt: now,
    lastProgressAt: now,
    possiblyStalled: false,
    updatedAt: now,
  }, true);
}

export function recordTaskLiveToolStart(
  taskId: string,
  runId: string,
  toolName: string,
  activity: ToolActivity | undefined,
  zh: boolean,
): void {
  const now = Date.now();
  const prev = liveActivities.get(taskId) ?? readPersistedLiveState(taskId);
  const sameRun = prev?.runId === runId;
  const stepCount = (sameRun ? prev.stepCount : 0) + 1;
  const actionText = describeToolAction(toolName, activity, zh);
  const prevActions = sameRun ? (prev.recentActions ?? []) : [];
  const nextActions: TaskLiveRecentAction[] = [
    ...prevActions.slice(-(MAX_RECENT_ACTIONS - 1)),
    { tool: toolName, summary: actionText, status: 'running', at: now },
  ];
  const isFileEdit = toolName === 'write_file' || toolName === 'apply_patch'
    || activity?.action === 'write' || activity?.action === 'edit';
  saveLiveState({
    taskId,
    runId,
    executorKind: sameRun ? prev.executorKind : 'internal',
    stage: 'tool_running',
    toolName,
    stepCount,
    summary: formatSummary(actionText, stepCount, zh),
    planCompleted: sameRun ? (prev.planCompleted ?? 0) : 0,
    planTotal: sameRun ? (prev.planTotal ?? 0) : 0,
    modifiedFilesCount: (sameRun ? (prev.modifiedFilesCount ?? 0) : 0) + (isFileEdit ? 1 : 0),
    recentActions: nextActions,
    lastActivityAt: now,
    lastProgressAt: now,
    possiblyStalled: false,
    ...(sameRun && prev.budget ? { budget: prev.budget } : {}),
    updatedAt: now,
  });
}

export function recordTaskLiveToolEnd(
  taskId: string,
  runId: string,
  toolName: string,
  zh: boolean,
): void {
  const now = Date.now();
  const prev = liveActivities.get(taskId) ?? readPersistedLiveState(taskId);
  if (prev && prev.runId !== runId) return;
  const stepCount = prev?.stepCount ?? 1;
  const recentActions = [...(prev?.recentActions ?? [])];
  for (let i = recentActions.length - 1; i >= 0; i -= 1) {
    if (recentActions[i]!.tool === toolName && recentActions[i]!.status === 'running') {
      recentActions[i] = { ...recentActions[i]!, status: 'completed', at: now };
      break;
    }
  }
  saveLiveState({
    ...prev,
    taskId,
    runId,
    stage: 'tool_completed',
    toolName,
    stepCount,
    summary: zh ? `已完成 ${stepCount} 步工具操作，正在继续分析` : `Completed ${stepCount} tool steps; analyzing`,
    recentActions,
    lastActivityAt: now,
    lastProgressAt: now,
    possiblyStalled: false,
    updatedAt: now,
  }, true);
}

export function recordTaskLivePlan(
  taskId: string,
  runId: string,
  items: ReadonlyArray<{ status: string }>,
): void {
  const now = Date.now();
  const prev = liveActivities.get(taskId) ?? readPersistedLiveState(taskId);
  if (prev && prev.runId !== runId) return;
  const planTotal = items.length;
  const planCompleted = items.filter((item) => item.status === 'completed').length;
  saveLiveState({
    ...prev,
    taskId,
    runId,
    stage: prev?.stage ?? 'tool_running',
    stepCount: prev?.stepCount ?? 0,
    summary: prev?.summary ?? 'Executing plan',
    planCompleted,
    planTotal,
    lastActivityAt: now,
    lastProgressAt: now,
    possiblyStalled: false,
    updatedAt: now,
  }, true);
}

export function recordTaskLiveHitlStage(
  taskId: string,
  runId: string,
  stage: 'waiting_hitl' | 'parked' | 'starting',
  summary: string,
): void {
  const now = Date.now();
  const prev = liveActivities.get(taskId) ?? readPersistedLiveState(taskId);
  if (prev && prev.runId !== runId) return;
  saveLiveState({
    ...prev,
    taskId,
    runId,
    stage,
    stepCount: prev?.stepCount ?? 0,
    summary,
    lastActivityAt: now,
    ...(stage === 'starting' ? { lastProgressAt: now } : {}),
    possiblyStalled: false,
    updatedAt: now,
  }, true);
}

export function recordTaskLiveResponding(taskId: string, runId: string, zh: boolean): void {
  const now = Date.now();
  const prev = liveActivities.get(taskId) ?? readPersistedLiveState(taskId);
  if (prev && prev.runId !== runId) return;
  const stepCount = prev?.stepCount ?? 0;
  saveLiveState({
    ...prev,
    taskId,
    runId,
    stage: 'responding',
    stepCount,
    summary: stepCount > 0
      ? (zh ? `正在汇总最终结果（已完成 ${stepCount} 步操作）` : `Composing result (${stepCount} steps completed)`)
      : (zh ? '正在生成结果' : 'Generating response'),
    lastActivityAt: now,
    lastProgressAt: now,
    possiblyStalled: false,
    updatedAt: now,
  }, true);
}

export function recordTaskLiveBudget(
  taskId: string,
  runId: string,
  budget: TaskLiveBudgetSnapshot,
): void {
  const now = Date.now();
  const prev = liveActivities.get(taskId) ?? readPersistedLiveState(taskId);
  if (prev && prev.runId !== runId) return;
  saveLiveState({
    ...prev,
    taskId,
    runId,
    stage: prev?.stage ?? 'starting',
    stepCount: prev?.stepCount ?? 0,
    summary: prev?.summary ?? 'Running task',
    budget,
    lastActivityAt: now,
    updatedAt: now,
  });
}

export function clearTaskLiveActivity(taskId: string, runId?: string): void {
  const current = liveActivities.get(taskId);
  if (current && (!runId || current.runId === runId)) {
    liveActivities.delete(taskId);
    lastPersistByTask.delete(taskId);
  }
  if (!isXopcDatabaseOpen()) return;
  try {
    if (runId) {
      getSqliteDatabase().prepare('DELETE FROM task_run_live_state WHERE task_id = ? AND task_run_id = ?').run(taskId, runId);
    } else {
      getSqliteDatabase().prepare('DELETE FROM task_run_live_state WHERE task_id = ?').run(taskId);
    }
  } catch { /* ignore */ }
}

export function getTaskLiveActivity(taskId: string, runId?: string): TaskLiveActivitySnapshot | undefined {
  const current = liveActivities.get(taskId) ?? readPersistedLiveState(taskId);
  if (!current) return undefined;
  if (runId && current.runId !== runId) return undefined;
  if (!liveActivities.has(taskId)) {
    liveActivities.set(taskId, current);
  }
  return current;
}

export function getTaskLiveActivityWithTelemetry(
  taskId: string,
  now = Date.now(),
  runStartedAt?: number,
): TaskLiveActivityTelemetry | undefined {
  const snapshot = getTaskLiveActivity(taskId);
  if (!snapshot) return undefined;
  const lastActivityAt = snapshot.lastActivityAt ?? snapshot.updatedAt;
  const lastProgressAt = snapshot.lastProgressAt ?? snapshot.updatedAt;
  return {
    ...snapshot,
    elapsedMs: runStartedAt ? Math.max(0, now - runStartedAt) : Math.max(0, now - lastProgressAt),
    idleMs: Math.max(0, now - lastActivityAt),
    progressIdleMs: Math.max(0, now - lastProgressAt),
  };
}

/**
 * Dual-clock stall scan: marks active non-waiting runs as `possiblyStalled` when
 * both `progressIdleMs >= stallProgressIdleMs` and `idleMs >= minIdleMs`.
 */
export function scanAndMarkStalledTaskRuns(
  now = Date.now(),
  stallProgressIdleMs = 180_000,
  minIdleMs = 90_000,
): Array<{ taskId: string; runId: string; progressIdleMs: number; idleMs: number }> {
  if (!isXopcDatabaseOpen()) return [];
  const stalled: Array<{ taskId: string; runId: string; progressIdleMs: number; idleMs: number }> = [];
  try {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT task_id, task_run_id, stage, last_activity_at, last_progress_at, possibly_stalled
      FROM task_run_live_state
      WHERE stage NOT IN ('waiting_hitl', 'parked')
    `).all() as Array<{
      task_id: string;
      task_run_id: string;
      stage: string;
      last_activity_at: number;
      last_progress_at: number;
      possibly_stalled: number;
    }>;
    for (const row of rows) {
      const idleMs = Math.max(0, now - row.last_activity_at);
      const progressIdleMs = Math.max(0, now - row.last_progress_at);
      if (progressIdleMs >= stallProgressIdleMs && idleMs >= minIdleMs) {
        if (row.possibly_stalled !== 1) {
          db.prepare('UPDATE task_run_live_state SET possibly_stalled = 1, updated_at = ? WHERE task_id = ?')
            .run(now, row.task_id);
          const cached = liveActivities.get(row.task_id);
          if (cached && cached.runId === row.task_run_id) {
            liveActivities.set(row.task_id, { ...cached, possiblyStalled: true, updatedAt: now });
          }
          stalled.push({ taskId: row.task_id, runId: row.task_run_id, progressIdleMs, idleMs });
        }
      }
    }
  } catch { /* ignore */ }
  return stalled;
}
