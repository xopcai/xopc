import type { ExternalAgentExecution } from '../../agent-config/schema.js';
import {
  getCachedExternalRuntimeProbe,
  getExternalAgentDriver,
  probeExternalAgentRuntimeCached,
} from './registry.js';
import type { ExternalRuntimeCommand } from './types.js';

const LEADING_SLASH_COMMAND_RE = /^\/([^/\s@]+)(?:@[^/\s]+)?(?:\s+([\s\S]*))?$/;

const HOST_RESET_NAMES = new Set(['new', 'reset', 'restart']);
const HOST_ABORT_NAMES = new Set(['abort', 'stop', 'cancel']);
const HOST_WATCH_NAMES = new Set(['watch', 'schedule']);

export type ExternalHostSlashAction = 'reset' | 'abort' | 'compact' | 'watch';

export type ExternalSlashCommandDisposition =
  | { owner: 'none' }
  | { owner: 'external'; commandName: string; args: string; nativeDeclared: boolean }
  | { owner: 'host'; action: ExternalHostSlashAction; commandName: string; args: string };

/**
 * Parse a leading `/command` token from user input, ignoring filesystem paths like `/Users/...`.
 */
export function parseExternalLeadingSlashCommand(
  content: string,
): { name: string; args: string } | null {
  const trimmed = content.trim();
  const match = LEADING_SLASH_COMMAND_RE.exec(trimmed);
  if (!match) return null;
  return {
    name: match[1]!.toLowerCase(),
    args: match[2]?.trim() ?? '',
  };
}

/**
 * True when `content` begins with a slash command token (not a filesystem path).
 * External drivers must preserve leading slash commands at offset 0 so native runtimes parse them.
 */
export function isExternalLeadingSlashCommand(content: string): boolean {
  return parseExternalLeadingSlashCommand(content) !== null;
}

function collectNativeCommandNames(
  commands: ReadonlyArray<ExternalRuntimeCommand> | undefined,
): Set<string> {
  const names = new Set<string>();
  if (!commands) return names;
  for (const cmd of commands) {
    const normalized = cmd.name.trim().replace(/^\/+/, '').toLowerCase();
    if (normalized) names.add(normalized);
  }
  return names;
}

/**
 * Resolve slash-command ownership for an external agent session with **external native commands first**:
 *
 * 1. If the external runtime natively advertises the command, the external agent always owns it.
 * 2. Otherwise, only external-compatible xopc host commands (`new`/`reset`/`restart`, `abort`/`stop`/`cancel`,
 *    and `compact` when the driver implements `compactSession`) are handled by xopc.
 * 3. Every other `/command` passes straight through to the external runtime (covering project-local custom
 *    commands that were not discovered during `tmpdir()` probe).
 */
export function resolveExternalSlashCommandDispositionFromCommands(
  content: string,
  options: {
    nativeCommands?: ReadonlyArray<ExternalRuntimeCommand>;
    supportsCompact: boolean;
  },
): ExternalSlashCommandDisposition {
  const parsed = parseExternalLeadingSlashCommand(content);
  if (!parsed) return { owner: 'none' };

  const nativeNames = collectNativeCommandNames(options.nativeCommands);
  if (nativeNames.has(parsed.name)) {
    return {
      owner: 'external',
      commandName: parsed.name,
      args: parsed.args,
      nativeDeclared: true,
    };
  }

  if (HOST_RESET_NAMES.has(parsed.name)) {
    return {
      owner: 'host',
      action: 'reset',
      commandName: parsed.name,
      args: parsed.args,
    };
  }

  if (HOST_ABORT_NAMES.has(parsed.name)) {
    return {
      owner: 'host',
      action: 'abort',
      commandName: parsed.name,
      args: parsed.args,
    };
  }

  if (parsed.name === 'compact' && options.supportsCompact) {
    return {
      owner: 'host',
      action: 'compact',
      commandName: parsed.name,
      args: parsed.args,
    };
  }

  if (HOST_WATCH_NAMES.has(parsed.name)) {
    return {
      owner: 'host',
      action: 'watch',
      commandName: parsed.name,
      args: parsed.args,
    };
  }

  return {
    owner: 'external',
    commandName: parsed.name,
    args: parsed.args,
    nativeDeclared: false,
  };
}

export function resolveExternalSlashCommandDisposition(
  execution: ExternalAgentExecution,
  content: string,
): ExternalSlashCommandDisposition {
  const driver = getExternalAgentDriver(execution.kind);
  const cached = getCachedExternalRuntimeProbe(execution);
  return resolveExternalSlashCommandDispositionFromCommands(content, {
    nativeCommands: cached?.commands,
    supportsCompact: Boolean(driver.compactSession),
  });
}

export async function resolveExternalSlashCommandDispositionAsync(
  execution: ExternalAgentExecution,
  content: string,
): Promise<ExternalSlashCommandDisposition> {
  const parsed = parseExternalLeadingSlashCommand(content);
  if (!parsed) return { owner: 'none' };

  const driver = getExternalAgentDriver(execution.kind);
  let probe = getCachedExternalRuntimeProbe(execution);
  if (!probe) {
    try {
      probe = await probeExternalAgentRuntimeCached(execution);
    } catch {
      // Best-effort probe; fall back to driver capability defaults.
    }
  }
  return resolveExternalSlashCommandDispositionFromCommands(content, {
    nativeCommands: probe?.commands,
    supportsCompact: Boolean(driver.compactSession),
  });
}
