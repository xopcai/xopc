/**
 * Agent-friendly CLI conventions:
 * - Semantic exit codes
 * - Non-TTY fail-closed confirmation for destructive actions
 * - Pure stdout in `--json` mode (notices and errors on stderr)
 */

export const CLI_EXIT = {
  OK: 0,
  INVALID_INPUT: 1,
  AUTH: 2,
  CANCELLED: 2,
  NOT_FOUND: 3,
  CONFLICT: 4,
  TIMEOUT: 5,
  UNAVAILABLE: 6,
  RATE_LIMITED: 7,
} as const;

export type CliExitCode = (typeof CLI_EXIT)[keyof typeof CLI_EXIT];

export interface DestructiveConfirmOptions {
  /** Short human/machine description of the action, e.g. `delete agent "foo" (with --purge)` */
  action: string;
  /** Prompt shown in an interactive terminal */
  message: string;
  /** Whether the user already passed `--yes` or `--force` */
  confirmed?: boolean;
  /** Flag name to instruct agents to pass after getting user approval (default: `--yes`) */
  confirmFlag?: string;
  /** Emit structured JSON error on stderr when failing closed */
  json?: boolean;
}

export interface DestructiveConfirmResult {
  confirmed: boolean;
  reason?: 'non_interactive' | 'declined';
}

export function isInteractiveTerminal(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export function isJsonOutputArgv(argv: readonly string[]): boolean {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === '--json' || arg === '--format=json') return true;
    if (arg === '--format' && argv[i + 1] === 'json') return true;
  }
  return false;
}

export function parseCliIntFlag(
  raw: string | number | undefined,
  options: { name: string; min?: number; max?: number; defaultValue?: number },
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined || raw === '') {
    if (options.defaultValue !== undefined) return { ok: true, value: options.defaultValue };
    return { ok: false, error: `${options.name} is required` };
  }
  const str = String(raw).trim();
  if (!/^-?\d+$/.test(str)) {
    return { ok: false, error: `${options.name} must be an integer, got "${str}"` };
  }
  const parsed = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(parsed)) {
    return { ok: false, error: `${options.name} is out of range` };
  }
  if (options.min !== undefined && parsed < options.min) {
    return { ok: false, error: `${options.name} must be >= ${options.min}, got ${parsed}` };
  }
  if (options.max !== undefined && parsed > options.max) {
    return { ok: false, error: `${options.name} must be <= ${options.max}, got ${parsed}` };
  }
  return { ok: true, value: parsed };
}

/**
 * Guard destructive CLI operations:
 * - If `confirmed` (`--yes` / `--force`) is true, proceeds immediately.
 * - If running without an interactive terminal (e.g. coding agent / CI / piped stdin),
 *   FAILS CLOSED with a clear instruction to confirm with the user and re-run with `--yes`.
 *   Agents cannot bypass this by piping `"y\n"` into stdin.
 * - In an interactive terminal, prompts with `@inquirer/prompts` (`default: false`).
 */
export async function requireDestructiveConfirmation(
  options: DestructiveConfirmOptions,
): Promise<DestructiveConfirmResult> {
  if (options.confirmed) {
    return { confirmed: true };
  }

  const flag = options.confirmFlag ?? '--yes';

  if (!isInteractiveTerminal()) {
    const hint = `Refusing destructive action (${options.action}) without an interactive terminal. Ask the user to confirm before re-running with ${flag}.`;
    if (options.json) {
      console.error(
        JSON.stringify({
          ok: false,
          code: 'CONFIRMATION_REQUIRED',
          error: hint,
          nextStep: `Confirm with the user, then re-run with ${flag}`,
        }),
      );
    } else {
      console.error(`Error: ${hint}`);
    }
    process.exitCode = CLI_EXIT.INVALID_INPUT;
    return { confirmed: false, reason: 'non_interactive' };
  }

  const { confirm } = await import('@inquirer/prompts');
  let ok = false;
  try {
    ok = await confirm({
      message: options.message,
      default: false,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'ExitPromptError') {
      ok = false;
    } else {
      throw err;
    }
  }

  if (!ok) {
    if (!options.json) {
      console.error('Cancelled.');
    }
    process.exitCode = CLI_EXIT.CANCELLED;
    return { confirmed: false, reason: 'declined' };
  }

  return { confirmed: true };
}

export interface CliNotice {
  notice: string;
  reason?: string;
  nextCommand?: string;
  [key: string]: unknown;
}

/**
 * Emit a non-fatal notice (e.g. truncation, default time window, multiple profiles)
 * to stderr so stdout remains pure parseable data in `--json` / piped mode.
 */
export function emitCliNotice(payload: CliNotice, options: { json?: boolean } = {}): void {
  if (options.json) {
    console.error(JSON.stringify(payload));
    return;
  }
  const suffix = payload.nextCommand ? ` Next: ${payload.nextCommand}` : '';
  console.error(`Note: ${payload.notice}${suffix}`);
}

export function emitCliError(
  message: string,
  options: {
    code?: string;
    exitCode?: CliExitCode;
    nextCommand?: string;
    json?: boolean;
  } = {},
): void {
  const exitCode = options.exitCode ?? CLI_EXIT.INVALID_INPUT;
  process.exitCode = exitCode;
  if (options.json) {
    console.error(
      JSON.stringify({
        ok: false,
        ...(options.code ? { code: options.code } : {}),
        error: message,
        ...(options.nextCommand ? { nextCommand: options.nextCommand } : {}),
      }),
    );
    return;
  }
  console.error(`Error: ${message}`);
  if (options.nextCommand) {
    console.error(`Next: ${options.nextCommand}`);
  }
}
