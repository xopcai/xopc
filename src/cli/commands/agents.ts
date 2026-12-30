/**
 * `agents` CLI: SQLite is the source of truth for Agent definitions and defaults.
 */

import { Command } from 'commander';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { AgentCatalogService } from '../../agent-catalog/service.js';
import { AgentStoreService } from '../../agent-catalog/store-service.js';
import {
  normalizeAgentId,
  resolveAgentDir,
  resolveAgentWorkspaceDir,
  resolveDefaultAgentId,
  validateAgentIdForNewAgent,
} from '../../agent/agent-scope.js';
import { AutomationService } from '../../automations/index.js';
import { resolveEffectiveAgentConfigForAgent } from '../../config/agent-profile.js';
import { loadConfig } from '../../config/index.js';
import { colors } from '../utils/colors.js';
import { CLI_EXIT, emitCliError, requireDestructiveConfirmation } from '../utils/agent-cli.js';

export function registerAgentsCli(program: Command): void {
  const agents = program
    .command('agents')
    .description('Manage agents');

  agents
    .command('list')
    .description('List configured agents')
    .option('--json', 'Output JSON')
    .action(async (opts: { json?: boolean }) => {
      const rows = new AgentCatalogRepository().snapshot().agents.map((a) => ({
        id: normalizeAgentId(a.id),
        enabled: a.enabled !== false,
        workspace: a.workspace,
        model: resolveEffectiveAgentConfigForAgent(a.id).config.models.chat.primary,
      }));
      const def = resolveDefaultAgentId();
      if (opts.json) {
        console.log(JSON.stringify({ defaultAgentId: def, agents: rows }, null, 2));
        return;
      }
      console.log(colors.cyan(`Default agent id: ${def}`));
      if (rows.length === 0) {
        console.log('No configured Agents.');
        return;
      }
      for (const r of rows) {
        const mark = r.id === def ? ' (default routing)' : '';
        console.log(`- ${r.id}${mark}`);
      }
    });

  agents
    .command('add')
    .description('Create an Agent and its workspace / state directories')
    .argument('<name>', 'Agent display name / id seed')
    .option('--workspace <dir>', 'Workspace directory for this agent')
    .option('--model <id>', 'Model id (e.g. anthropic/claude-sonnet-4-5)')
    .option('--if-not-exists', 'Return the existing Agent instead of failing when it already exists', false)
    .option('--json', 'Output JSON summary')
    .action(
      async (
        name: string,
        opts: { workspace?: string; model?: string; ifNotExists?: boolean; json?: boolean },
      ) => {
        const idRes = validateAgentIdForNewAgent(undefined, name);
        if (idRes.ok === false) {
          emitCliError(idRes.error, {
            code: 'INVALID_INPUT',
            exitCode: CLI_EXIT.INVALID_INPUT,
            json: opts.json,
          });
          return;
        }
        const agentId = idRes.agentId;

        const existing = new AgentCatalogRepository()
          .snapshot()
          .agents.find((a) => normalizeAgentId(a.id) === agentId);
        if (existing) {
          if (opts.ifNotExists) {
            const wsPath = resolveAgentWorkspaceDir(agentId);
            const adPath = resolveAgentDir(agentId);
            const payload = {
              agentId,
              workspace: wsPath,
              agentDir: adPath,
              model: resolveEffectiveAgentConfigForAgent(agentId).config.models.chat.primary,
              action: 'noop',
              alreadyExists: true,
            };
            if (opts.json) {
              console.log(JSON.stringify(payload, null, 2));
            } else {
              console.log(colors.green('✓'), `Agent "${agentId}" already exists (no-op)`);
              console.log(`  Workspace:  ${wsPath}`);
              console.log(`  Agent dir:  ${adPath}`);
            }
            return;
          }
          emitCliError(`Agent "${agentId}" already exists`, {
            code: 'CONFLICT',
            exitCode: CLI_EXIT.CONFLICT,
            nextCommand: `xopc agents add ${JSON.stringify(name)} --if-not-exists`,
            json: opts.json,
          });
          return;
        }

        const workspace = opts.workspace?.trim();
        await new AgentCatalogService().create({
          id: agentId,
          enabled: true,
          ...(workspace ? { workspace } : {}),
          profile: { name: name.trim() },
          ...(opts.model?.trim()
            ? { models: { chat: { primary: opts.model.trim(), fallbacks: [] } } }
            : {}),
        });

        const wsPath = resolveAgentWorkspaceDir(agentId);
        const adPath = resolveAgentDir(agentId);

        const payload = { agentId, workspace: wsPath, agentDir: adPath, model: opts.model, action: 'created' };
        if (opts.json) {
          console.log(JSON.stringify(payload, null, 2));
        } else {
          console.log(colors.green('✓'), `Configured agent "${agentId}"`);
          console.log(`  Workspace:  ${wsPath}`);
          console.log(`  Agent dir:  ${adPath}`);
        }
      },
    );

  agents
    .command('default')
    .description('Show or set the default Agent for new Sessions')
    .argument('[id]', 'Agent id')
    .option('--json', 'Output JSON')
    .action((id: string | undefined, opts: { json?: boolean }) => {
      const defaultAgentId = id
        ? new AgentCatalogService().setDefault(id).defaultAgentId
        : resolveDefaultAgentId();
      if (opts.json) {
        console.log(JSON.stringify({ defaultAgentId }, null, 2));
      } else {
        console.log(colors.green('✓'), `Default Agent: ${defaultAgentId}`);
      }
    });

  agents
    .command('delete')
    .description('Remove an Agent from the catalog (optional on-disk cleanup)')
    .argument('<id>', 'Agent id')
    .option('--purge', 'Also delete workspace and ~/.xopc/agents/<id> data', false)
    .option('-y, --yes', 'Skip confirmation prompt (required for --purge in non-interactive shells)', false)
    .option('--json', 'Output JSON summary')
    .action(async (id: string, opts: { purge?: boolean; yes?: boolean; json?: boolean }) => {
      const purged = opts.purge === true;
      if (purged) {
        const check = await requireDestructiveConfirmation({
          action: `delete agent "${id}" and purge on-disk workspace/state`,
          message: `Permanently delete agent "${id}" and its on-disk workspace/state?`,
          confirmed: opts.yes === true,
          confirmFlag: '--yes',
          json: opts.json === true,
        });
        if (!check.confirmed) return;
      }
      let removedBindings: number;
      try {
        ({ removedBindings } = await new AgentCatalogService().delete(id, { purge: purged }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const isNotFound = /not found|does not exist|unknown agent/i.test(message);
        const isConflict = /default|last agent|cannot delete|cannot be modified or deleted|read-only baseline|in use/i.test(message);
        emitCliError(message, {
          code: isNotFound ? 'NOT_FOUND' : isConflict ? 'CONFLICT' : 'INVALID_INPUT',
          exitCode: isNotFound ? CLI_EXIT.NOT_FOUND : isConflict ? CLI_EXIT.CONFLICT : CLI_EXIT.INVALID_INPUT,
          ...(isNotFound ? { nextCommand: 'xopc agents list' } : {}),
          json: opts.json,
        });
        return;
      }
      const payload = { deleted: id, removedBindings, purged };
      if (opts.json) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        console.log(colors.green('✓'), `Removed Agent "${id}"`);
        if (removedBindings > 0) {
          console.log(`  Stripped ${removedBindings} routing binding(s).`);
        }
        if (purged) {
          console.log('  On-disk workspace/state removed.');
        }
      }
    });

  agents
    .command('search')
    .description('Browse and search Agent blueprints on xopc-store')
    .argument('[query]', 'Search query')
    .option('--category <category>', 'Filter by team/category id')
    .option('--sort <sort>', 'Sort order: downloads | newest', 'downloads')
    .option('--json', 'Output JSON')
    .action(async (query: string | undefined, opts: { category?: string; sort?: string; json?: boolean }) => {
      try {
        const store = new AgentStoreService({ getConfig: () => loadConfig() });
        const result = await store.listStoreAgents({
          q: query,
          category: opts.category,
          sort: opts.sort === 'newest' ? 'newest' : 'downloads',
          pageSize: 50,
        });
        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(colors.cyan(`xopc-store Agents (${result.meta.total}) — ${result.storeBaseUrl}`));
        if (result.items.length === 0) {
          console.log('No matching Agents found.');
          return;
        }
        for (const item of result.items) {
          const title = item.localizations?.['zh-CN']?.displayName ?? item.localizations?.en?.displayName ?? item.name;
          const badge = item.installed ? colors.green(' [installed]') : '';
          const cat = item.category ? colors.gray(` [${item.category}]`) : '';
          console.log(`- ${colors.bold(item.name)} (${title})${cat}${badge}`);
          console.log(`  ${item.description}`);
        }
      } catch (error) {
        console.error(colors.red('Error:'), error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  agents
    .command('install')
    .description('Install an Agent blueprint from xopc-store')
    .argument('<slug>', 'Agent package slug on xopc-store')
    .option('--version <semver>', 'Install a specific version')
    .option('--id <agentId>', 'Custom local Agent id')
    .option('--remix', 'Install a fresh editable copy even if already installed', false)
    .option('--no-routines', 'Skip creating bundled disabled-by-default automations')
    .option('--json', 'Output JSON summary')
    .action(
      async (
        slug: string,
        opts: { version?: string; id?: string; remix?: boolean; routines?: boolean; json?: boolean },
      ) => {
        try {
          const store = new AgentStoreService({
            getConfig: () => loadConfig(),
            automationService: new AutomationService(),
          });
          const result = await store.installFromStore({
            packageName: slug,
            version: opts.version,
            agentId: opts.id,
            remix: opts.remix,
            includeRoutines: opts.routines !== false,
          });
          if (opts.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
          const verb = result.alreadyInstalled ? 'Already installed' : 'Installed';
          console.log(colors.green('✓'), `${verb} Agent "${result.agent.id}" (${result.agent.profile?.name ?? slug}) v${result.agent.storeVersion ?? '1.0.0'}`);
          if (result.createdRoutineIds.length > 0) {
            console.log(`  Created ${result.createdRoutineIds.length} routine(s) (disabled by default — enable in Automations).`);
          }
          const missingDeps = result.dependencyStatus.filter((d) => d.status !== 'installed');
          if (missingDeps.length > 0) {
            console.log(colors.yellow('  Optional / recommended capabilities to connect:'));
            for (const dep of missingDeps) {
              console.log(`    - [${dep.kind}] ${dep.displayName ?? dep.name} (${dep.status})`);
            }
          }
        } catch (error) {
          console.error(colors.red('Error:'), error instanceof Error ? error.message : String(error));
          process.exit(1);
        }
      },
    );

  agents
    .command('upgrade')
    .description('Upgrade an uncustomized Store Agent to the latest version')
    .argument('<id>', 'Local Agent id')
    .option('--version <semver>', 'Target version')
    .option('--json', 'Output JSON summary')
    .action(async (id: string, opts: { version?: string; json?: boolean }) => {
      try {
        const store = new AgentStoreService({ getConfig: () => loadConfig() });
        const updated = await store.upgradeFromStore(id, { version: opts.version });
        if (opts.json) {
          console.log(JSON.stringify({ agent: updated }, null, 2));
          return;
        }
        console.log(colors.green('✓'), `Upgraded Agent "${updated.id}" to v${updated.storeVersion ?? 'latest'}`);
      } catch (error) {
        console.error(colors.red('Error:'), error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });
}
