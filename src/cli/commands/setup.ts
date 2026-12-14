import { Command } from 'commander';
import { existsSync } from 'fs';
import { register, formatExamples, type CLIContext } from '../registry.js';
import { FIRST_RUN_COMMAND, REPAIR_COMMAND } from '../setup-guidance.js';
import { initWorkspace } from '../utils/init-workspace.js';
import { resolveStateDir } from '../../config/paths-state.js';
import { provisionEagerRuntimes } from '../../runtime-tools/bootstrap.js';

function printRuntimeBootstrap(results: Awaited<ReturnType<typeof provisionEagerRuntimes>>): void {
  for (const result of results) {
    if (result.ok) console.log(`   ✅ ${result.runtime} ${result.resolved?.version}`);
    else console.warn(`   ⚠️  ${result.runtime}: ${result.error}`);
  }
}

function createSetupCommand(ctx: CLIContext): Command {
  const cmd = new Command('setup')
    .description('Advanced / scripting: create the config file and workspace without the model wizard')
    .addHelpText(
      'after',
      formatExamples([
        'xopc setup                    # Advanced: create config + workspace',
        'xopc setup --workspace /path  # Advanced: custom workspace path',
        `${FIRST_RUN_COMMAND}          # Main first-run path`,
      ])
    )
    .option('--workspace <path>', 'Workspace directory path', ctx.workspacePath)
    .option('--skip-runtimes', 'Skip eager Node.js/Python runtime initialization')
    .action(async (options) => {
      const workspacePath = options.workspace || ctx.workspacePath;
      const configPath = ctx.configPath;

      console.log('🔧 xopc Setup\n');
      console.log('═'.repeat(40));

      // Check current status
      const configExists = existsSync(configPath);
      const workspaceExists = existsSync(workspacePath);

      console.log('\n📊 Current Status:');
      console.log(`   Config: ${configExists ? '✅ exists' : '❌ not found'}`);
      console.log(`   Workspace: ${workspaceExists ? '✅ setup' : '❌ not found'}`);

      const result = await initWorkspace({ configPath, workspacePath });

      if (!options.skipRuntimes) {
        console.log('\n🧰 Initializing agent tool runtimes:');
        printRuntimeBootstrap(await provisionEagerRuntimes({
          stateDir: resolveStateDir(),
          config: result.config.runtimeTools,
        }));
      }

      if (result.configCreated) {
        console.log('\n📝 Created config file.');
      } else {
        console.log('\n📝 Config already present (verified).');
      }

      if (result.workspaceCreated) {
        console.log('\n📁 Created workspace.');
      } else {
        console.log('\n📁 Workspace already present (verified).');
      }

      console.log('\n' + '═'.repeat(40));
      console.log('\n✅ Setup complete!\n');

      console.log('📁 Files:');
      console.log('   Config:', configPath);
      console.log('   Workspace:', workspacePath);

      console.log('\n🚀 Next Steps:');
      console.log(`   ${FIRST_RUN_COMMAND}      # Configure a model and start locally`);
      console.log(`   ${REPAIR_COMMAND}         # Repair a missing config file or state directory`);
    });

  return cmd;
}

register({
  id: 'setup',
  name: 'setup',
  description: 'Advanced / scripting: create the config file and workspace without the model wizard',
  factory: createSetupCommand,
  metadata: {
    category: 'setup',
    examples: [
      'xopc onboard --quick',
      'xopc setup',
      'xopc setup --workspace ~/.my-workspace',
    ],
  },
});
