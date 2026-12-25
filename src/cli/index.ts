#!/usr/bin/env node
/** Command wiring and `program.parse`; executable entry is `bin.ts` (log preset before logger init). */
import { Command } from 'commander';
import { ROOT_COMMAND_DESCRIPTION } from './command-manifest.js';
import pkg from '../../package.json' with { type: 'json' };
import { resolveCommandName, tryLoadCommand, loadAllCommands } from './command-loaders.js';
import { isHelpOrVersionInvocation } from './argv.js';
import { bootstrapApplicationStateSync } from '../agent-catalog/bootstrap/application-state.js';
import { DatabaseSchemaTooOldError } from '../storage/sqlite/schema-errors.js';
import type { CLIContext } from './registry.js';

// Lazy logger flush so that pure parameter-parsing paths (--help, --version,
// `<unknown>`) never load the logger barrel. Imports `logger/shutdown.js`
// directly to bypass `logger/index.ts` (pino + 8 sub-modules) on the cold path
// — when an action did log, that import is already cached.
async function flushLoggerAndExit(code: number): Promise<never> {
  const { flushAndClose } = await import('../utils/logger/shutdown.js');
  await flushAndClose();
  process.exit(code);
}

import { parsedOpts, getContextWithOpts } from './context.js';

// Commands whose action never resolves until an external shutdown signal.
// `tui` is intentionally omitted: `await runTui()` completes when the user exits
// the TUI and the process must call `process.exit` (interactive stdin stays open).
const LONG_RUNNING_COMMANDS = new Set(['gateway', 'agent']);

export function argvWithDefaultCommand(argv: string[], defaultCommand = 'tui'): string[] {
  const target = resolveCommandName(argv);
  if (target || isHelpOrVersionInvocation(argv)) {
    return argv;
  }
  return [...argv, defaultCommand];
}

function isExtensionsDevCommand(command: Command): boolean {
  return command.name() === 'dev' && command.parent?.name() === 'extensions';
}

function buildProgram(ctx: CLIContext): Command {
  const program = new Command()
    .name('xopc')
    .description(ROOT_COMMAND_DESCRIPTION)
    .version(pkg.version)
    .showSuggestionAfterError(true)
    .option('--verbose', 'Enable verbose logging', false)
    .option('--config <path>', 'Config file path')
    .option('--workspace <path>', 'Workspace directory');

  // Hook to capture parsed options before each command runs. Mutate the
  // shared object in place — `parsedOpts` is a `const` import from
  // `./context.js` so command modules see updates through the same reference.
  program.hook('preAction', (hookOwner, actionCommand) => {
    const next = hookOwner.opts() as Record<string, unknown>;
    for (const k of Object.keys(parsedOpts)) {
      delete (parsedOpts as Record<string, unknown>)[k];
    }
    Object.assign(parsedOpts, next);
    // MCP ingress commands use their own grant storage without initializing the Agent catalog.
    const action = actionCommand?.name() ?? '';
    const parent = actionCommand?.parent?.name();
    const localMcp = parent === 'mcp' && ['serve', 'grant', 'revoke', 'setup', 'toolsets', 'list-grants'].includes(action);
    const remoteMcp = parent === 'remote' && actionCommand?.parent?.parent?.name() === 'mcp';
    const configOnlyGateway = parent === 'gateway' && (action === 'token' || action === 'status');
    if (localMcp || remoteMcp || configOnlyGateway || ['backup', 'device-host', 'sandbox-host'].includes(action) || parent === 'backup' || parent === 'app' || parent === 'docs' || action === 'docs') return;
    try {
      bootstrapApplicationStateSync();
    } catch (error) {
      const isDiagnostic = actionCommand?.name() === 'doctor' || actionCommand?.parent?.name() === 'support';
      if (!isDiagnostic || !(error instanceof DatabaseSchemaTooOldError)) throw error;
    }
  });

  // Hook to ensure process exits after command completion.
  // Second arg is the command whose action ran; the first is the ancestor that
  // registered the hook (often the root program), so using only the first arg
  // mis-detects the subcommand as "xopc".
  program.hook('postAction', async (_hookOwner, actionCommand) => {
    const cmd = actionCommand ?? program;
    const args = cmd.args;
    const subCommandName = args.length > 0 ? args[0] : cmd.name();

    if (LONG_RUNNING_COMMANDS.has(subCommandName) || isExtensionsDevCommand(cmd)) {
      if (subCommandName === 'agent') {
        const hasInteractiveFlag = process.argv.includes('-i') || process.argv.includes('--interactive');
        if (!hasInteractiveFlag) {
          await flushLoggerAndExit(0);
        }
      }
      return;
    }
    await flushLoggerAndExit(typeof process.exitCode === 'number' ? process.exitCode : 0);
  });

  return program;
}

export async function runCli(argv: string[] = process.argv): Promise<void> {
  const ctx = getContextWithOpts(argv);
  const program = buildProgram(ctx);

  // Filter out standalone '--' separator (passed by pnpm run -- <cmd>).
  // npm removes it automatically, pnpm passes it through. Keep '--' if it's a
  // script argument (index < 2), drop it only when it sits between the script
  // name and the actual command.
  const filteredArgv = argv.filter((arg, index) => {
    if (arg !== '--') return true;
    return index < 2;
  });

  const argvToParse = argvWithDefaultCommand(filteredArgv);
  const target = resolveCommandName(argvToParse);
  let loaded = false;
  if (target) {
    loaded = await tryLoadCommand(program, ctx, target, getContextWithOpts);
  }
  if (!loaded) {
    // Unknown command, no command, or commander needs the full set (e.g. for
    // root help fallback). Load every command so commander can dispatch
    // properly.
    await loadAllCommands(program, ctx, getContextWithOpts);
  }

  program.parse(argvToParse);
}
