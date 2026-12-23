import { Command } from 'commander';
import { isInteractiveTerminal } from '../utils/agent-cli.js';
import { formatRootHelp } from '../command-manifest.js';

import { AgentCatalogService } from '../../agent-catalog/service.js';
import { register, formatExamples, type CLIContext } from '../registry.js';
import { prepareTuiStartup, runTuiFromCliOptions, type TuiCliOptions } from './tui-runner.js';

function createTuiCommand(ctx: CLIContext): Command {
  const cmd = new Command('tui')
    .description('Interactive terminal UI (pi-tui)')
    .addHelpText(
      'after',
      formatExamples([
        'xopc                                        # Open embedded TUI (default command)',
        'xopc tui                                    # Embedded mode (default)',
        'xopc resume                                 # Choose a session to resume',
        'xopc tui --gateway                          # Force gateway mode',
        'XOPC_GATEWAY_PASSWORD=xxx xopc tui --url http://host:18790 --password-env XOPC_GATEWAY_PASSWORD',
        'xopc tui -s agent:main:tui-...              # Resume a session',
        'xopc tui --agent coder                      # Start with a specific agent',
        'xopc tui --set-default-agent coder          # Persist default agent for new TUI sessions',
        'xopc tui -m "Summarize my inbox"            # Send a message on launch',
      ]),
    )
    .option('--url <url>', 'Gateway URL (default: http://localhost:18790)')
    .option('--token <token>', 'Gateway bearer token')
    .option('--password-env <name>', 'Environment variable holding the gateway password')
    .option('-s, --session <key>', 'Session key to resume (omitted: start a fresh TUI session)')
    .option('--agent <id>', 'Agent id for a fresh TUI session')
    .option('--set-default-agent <id>', 'Persist default agent for new TUI sessions and exit')
    .option('-i, --image <files...>', 'Attach local images to the first message')
    .option('-m, --message <text>', 'Send a message on launch')
    .option('--workdir <dir>', 'Workspace directory for the new TUI session')
    .option('--no-cwd', 'Do not use the launch directory as the new TUI session workspace')
    .option('--local', 'Run in embedded mode (no gateway required)')
    .option('--gateway', 'Force gateway mode even without an explicit URL or credential')
    .option('--theme <name>', 'Theme: auto, dark, light, or custom name from ~/.xopc/themes/')
    .option('--thinking <level>', 'Thinking level override')
    .action(async (options: TuiCliOptions) => {
      prepareTuiStartup(ctx.configPath);
      if (typeof options.setDefaultAgent === 'string') {
        try {
          new AgentCatalogService().setSurfaceDefault('tui', options.setDefaultAgent);
        } catch (error) {
          console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
          process.exit(1);
        }
        console.log(`TUI default Agent set to "${options.setDefaultAgent.trim().toLowerCase()}".`);
        return;
      }
      if (!isInteractiveTerminal()) {
        console.error('Error: `xopc tui` requires an interactive terminal (TTY).');
        console.error('Next: run a non-interactive command such as `xopc agent -m "..."`, `xopc doctor --json`, or `xopc docs agents`.');
        console.error('\n' + formatRootHelp());
        process.exitCode = 1;
        return;
      }
      await runTuiFromCliOptions(options);
    });

  return cmd;
}

register({
  id: 'tui',
  name: 'tui',
  description: 'Interactive terminal UI (pi-tui)',
  factory: createTuiCommand,
  metadata: {
    category: 'runtime',
    examples: [
      'xopc',
      'xopc tui',
      'xopc tui --agent coder',
      'xopc tui --set-default-agent coder',
      'xopc tui --gateway',
      'xopc tui --url http://host:3120',
    ],
  },
});
