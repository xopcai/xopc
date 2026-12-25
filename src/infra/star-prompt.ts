/**
 * One-time GitHub star hint.
 *
 * Printed when the user leaves the TUI or interactive chat after at least
 * three completed conversation turns. The hint is local: it never checks
 * whether the repo is already starred, and chat replies never ask for a star.
 */

import { readFileSync } from 'node:fs';

import { resolveStarPromptPath } from '../config/paths-state.js';
import { createLogger } from '../utils/logger.js';
import { writeTextAtomicSync } from './write-file-atomic.js';

const log = createLogger('StarPrompt');

export const STAR_PROMPT_MIN_COMPLETED_TURNS = 3;

const REPO_URL = 'https://github.com/xopcai/xopc';

export type StarPromptState = {
  /** ISO time recorded the moment the hint is printed. Presence means "never again". */
  shownAt?: string;
  /** Completed user-to-assistant turns observed by the TUI and interactive chat. */
  completedTurns: number;
};

export type StarPromptOutput = {
  isTTY?: boolean;
  write: (chunk: string) => void;
};

type LoadedStarPrompt =
  | { status: 'ready'; state: StarPromptState }
  | { status: 'unreadable' };

export function formatStarPrompt(): string {
  return [
    `⭐ Enjoying xopc? A GitHub star helps others find it: ${REPO_URL}`,
    '   (shown once · disable with XOPC_NO_STAR_PROMPT=1)',
  ].join('\n');
}

/** `CI` suppresses the hint when it is set to any non-empty value. */
export function isCiEnvSet(env: NodeJS.ProcessEnv): boolean {
  const value = env.CI;
  return typeof value === 'string' && value.trim() !== '';
}

export function isStarPromptDisabled(env: NodeJS.ProcessEnv): boolean {
  return env.XOPC_NO_STAR_PROMPT === '1';
}

export function shouldShowStarPrompt(input: {
  stdoutIsTTY: boolean;
  env: NodeJS.ProcessEnv;
  state: StarPromptState;
}): boolean {
  if (!input.stdoutIsTTY) return false;
  if (isCiEnvSet(input.env)) return false;
  if (isStarPromptDisabled(input.env)) return false;
  if (input.state.shownAt) return false;
  return input.state.completedTurns >= STAR_PROMPT_MIN_COMPLETED_TURNS;
}

export function readStarPromptState(env: NodeJS.ProcessEnv = process.env): StarPromptState {
  const loaded = loadStarPromptState(env);
  return loaded.status === 'ready' ? loaded.state : { completedTurns: 0 };
}

/**
 * Count one finished assistant reply toward the lifetime total.
 * Turns still count when the hint is suppressed; they stop once it has been shown.
 */
export function recordCompletedConversationTurn(env: NodeJS.ProcessEnv = process.env): number {
  const loaded = loadStarPromptState(env);
  if (loaded.status === 'unreadable') return 0;
  if (loaded.state.shownAt) return loaded.state.completedTurns;

  const next: StarPromptState = {
    ...loaded.state,
    completedTurns: loaded.state.completedTurns + 1,
  };
  if (!persistStarPromptState(next, env)) return loaded.state.completedTurns;
  return next.completedTurns;
}

/**
 * Print the hint and record `shownAt` when every condition is met.
 * Returns whether the hint was printed. Failures stay on the exit path.
 */
export function maybePrintStarPrompt(options?: {
  env?: NodeJS.ProcessEnv;
  stdout?: StarPromptOutput;
  now?: Date;
}): boolean {
  const env = options?.env ?? process.env;
  const stdout = options?.stdout ?? process.stdout;
  const loaded = loadStarPromptState(env);
  if (loaded.status === 'unreadable') return false;
  if (!shouldShowStarPrompt({ stdoutIsTTY: stdout.isTTY === true, env, state: loaded.state })) {
    return false;
  }

  try {
    stdout.write(`\n${formatStarPrompt()}\n`);
  } catch (err) {
    log.warn({ err }, 'Star prompt could not be printed');
    return false;
  }

  const shownAt = (options?.now ?? new Date()).toISOString();
  persistStarPromptState({ ...loaded.state, shownAt }, env);
  return true;
}

function loadStarPromptState(env: NodeJS.ProcessEnv): LoadedStarPrompt {
  const filePath = resolveStarPromptPath(env);
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    const code = err instanceof Error ? (err as NodeJS.ErrnoException).code : undefined;
    if (code === 'ENOENT') return { status: 'ready', state: { completedTurns: 0 } };
    log.warn({ err, path: filePath }, 'Star prompt state could not be read');
    return { status: 'unreadable' };
  }

  try {
    return { status: 'ready', state: normalizeStarPromptState(JSON.parse(raw) as unknown) };
  } catch (err) {
    log.warn({ err, path: filePath }, 'Star prompt state file is not valid JSON; starting over');
    return { status: 'ready', state: { completedTurns: 0 } };
  }
}

function normalizeStarPromptState(value: unknown): StarPromptState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { completedTurns: 0 };
  }
  const record = value as { shownAt?: unknown; completedTurns?: unknown };
  const state: StarPromptState = { completedTurns: normalizeCompletedTurns(record.completedTurns) };
  const shownAt = normalizeShownAt(record.shownAt);
  if (shownAt) state.shownAt = shownAt;
  return state;
}

function normalizeCompletedTurns(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function normalizeShownAt(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function persistStarPromptState(state: StarPromptState, env: NodeJS.ProcessEnv): boolean {
  const filePath = resolveStarPromptPath(env);
  const payload: StarPromptState = { completedTurns: state.completedTurns };
  if (state.shownAt) payload.shownAt = state.shownAt;
  try {
    writeTextAtomicSync(filePath, `${JSON.stringify(payload, null, 2)}\n`);
    return true;
  } catch (err) {
    log.warn({ err, path: filePath }, 'Star prompt state could not be saved');
    return false;
  }
}
