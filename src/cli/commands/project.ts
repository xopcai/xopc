import { homedir } from 'node:os';
import { resolve as resolvePath } from 'node:path';
import { Command } from 'commander';

import { loadConfig } from '../../config/loader.js';
import {
  isValidProjectAgentId,
  normalizeProjectAgentId,
  ProjectService,
  type Project,
  type ProjectStatus,
} from '../../projects/index.js';
import {
  closeXopcDatabase,
  getSessionMetadata,
  isXopcDatabaseOpen,
  openXopcDatabase,
} from '../../storage/sqlite/index.js';
import { TaskRepository } from '../../tasks/index.js';
import { register, formatExamples, type CLIContext } from '../registry.js';
import { CLI_EXIT, emitCliError, emitCliNotice, parseCliIntFlag } from '../utils/agent-cli.js';

function canonicalizeWorkspaceArg(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const expanded = trimmed === '~'
    ? homedir()
    : trimmed.startsWith('~/')
      ? `${homedir()}/${trimmed.slice(2)}`
      : trimmed;
  return resolvePath(expanded);
}

function parseStatus(raw: string | undefined): ProjectStatus | undefined {
  return raw === 'active' || raw === 'paused' || raw === 'archived' ? raw : undefined;
}

async function withProjects<T>(_ctx: CLIContext, fn: (projects: ProjectService) => Promise<T> | T): Promise<T> {
  const wasOpen = isXopcDatabaseOpen();
  if (!wasOpen) openXopcDatabase();
  try {
    return await fn(new ProjectService());
  } finally {
    if (!wasOpen) closeXopcDatabase();
  }
}

function resolveProject(projects: ProjectService, ref: string): Project | null {
  return projects.get(ref) ?? projects.getBySlug(ref);
}

function formatProject(project: Project & { sessionCount?: number; taskCount?: number; activeTaskCount?: number }): string {
  const counts = [
    project.sessionCount != null ? `sessions ${project.sessionCount}` : undefined,
    project.taskCount != null ? `tasks ${project.taskCount}` : undefined,
    project.activeTaskCount != null ? `active tasks ${project.activeTaskCount}` : undefined,
  ].filter(Boolean).join(' | ');
  const lines = [
    `${project.id} [${project.status}] ${project.name}`,
    `  Slug: ${project.slug}`,
    project.defaultAgentId ? `  Default agent: ${project.defaultAgentId}` : '  Default agent: global default',
    project.description ? `  Description: ${project.description}` : undefined,
    project.workspaceRoot ? `  Workspace: ${project.workspaceRoot}` : undefined,
    counts ? `  ${counts}` : undefined,
    `  Updated: ${new Date(project.updatedAt).toISOString()}`,
  ];
  return lines.filter(Boolean).join('\n');
}

function createProjectCommand(ctx: CLIContext): Command {
  const cmd = new Command('project')
    .description('Manage long-running projects')
    .addHelpText(
      'after',
      formatExamples([
        'xopc project list',
        'xopc project new xopc --workspace ~/develop/github/xopc',
        'xopc project show xopc',
        'xopc project attach-session <session-key> xopc',
      ]),
    );

  cmd.addCommand(
    new Command('list')
      .description('List projects')
      .option('--status <status>', 'active, paused, or archived')
      .option('--search <query>', 'Search by name, slug, or description')
      .option('--limit <n>', 'Maximum rows', '20')
      .option('--offset <n>', 'Pagination offset', '0')
      .option('--json', 'Output JSON')
      .action(async (options) => {
        const limitRes = parseCliIntFlag(options.limit, { name: '--limit', min: 1, max: 500, defaultValue: 20 });
        if (!limitRes.ok) {
          emitCliError(limitRes.error, { code: 'INVALID_INPUT', json: options.json });
          return;
        }
        const offsetRes = parseCliIntFlag(options.offset, { name: '--offset', min: 0, defaultValue: 0 });
        if (!offsetRes.ok) {
          emitCliError(offsetRes.error, { code: 'INVALID_INPUT', json: options.json });
          return;
        }
        const limit = limitRes.value;
        const offset = offsetRes.value;
        await withProjects(ctx, (projects) => {
          const result = projects.list({
            status: parseStatus(options.status),
            search: options.search,
            limit,
            offset,
          });
          const buildNextCommand = (withJson: boolean) => {
            const parts = ['xopc project list'];
            if (options.status) parts.push(`--status ${JSON.stringify(options.status)}`);
            if (options.search) parts.push(`--search ${JSON.stringify(options.search)}`);
            parts.push(`--offset ${offset + result.items.length}`, `--limit ${limit}`);
            if (withJson) parts.push('--json');
            return parts.join(' ');
          };
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
            if (result.hasMore) {
              emitCliNotice(
                {
                  notice: `Showing ${result.items.length} of ${result.total} projects (offset=${offset}, limit=${limit})`,
                  reason: 'limit_reached',
                  nextCommand: buildNextCommand(true),
                },
                { json: true },
              );
            }
            return;
          }
          if (!result.items.length) {
            console.log('No projects.');
            return;
          }
          console.log(`Projects (${result.items.length} of ${result.total}):\n`);
          for (const project of result.items) {
            console.log(`${formatProject(project)}\n`);
          }
          if (result.hasMore) {
            emitCliNotice({
              notice: `Showing ${result.items.length} of ${result.total} projects.`,
              nextCommand: buildNextCommand(false),
            });
          }
        });
      }),
  );

  cmd.addCommand(
    new Command('new')
      .alias('create')
      .description('Create a project')
      .argument('<name>', 'Project name')
      .option('--description <text>', 'Project description')
      .option('--default-agent <id>', 'Default agent id for new project sessions and tasks')
      .option('--workspace <path>', 'Project workspace root')
      .option('--brief <text>', 'Project brief')
      .option('--instructions <text>', 'Project instructions')
      .option('--if-not-exists', 'Return the existing project matching the same name or workspace instead of creating a duplicate', false)
      .option('--json', 'Output JSON')
      .action(async (name, options) => {
        const cfg = loadConfig(ctx.configPath);
        const defaultAgentId = normalizeProjectAgentId(options.defaultAgent);
        if (!isValidProjectAgentId(cfg, defaultAgentId)) {
          emitCliError(`Agent not found: ${options.defaultAgent}`, {
            code: 'NOT_FOUND',
            exitCode: CLI_EXIT.NOT_FOUND,
            nextCommand: 'xopc agents list --json',
            json: options.json,
          });
          return;
        }
        await withProjects(ctx, (projects) => {
          if (options.ifNotExists) {
            const normalizedName = String(name).trim().toLowerCase();
            const normalizedWorkspace = canonicalizeWorkspaceArg(
              typeof options.workspace === 'string' ? options.workspace : undefined,
            );
            const existing = projects
              .list({ limit: 500 })
              .items.find(
                (item) =>
                  (normalizedWorkspace && canonicalizeWorkspaceArg(item.workspaceRoot) === normalizedWorkspace) ||
                  item.name.trim().toLowerCase() === normalizedName ||
                  item.slug.toLowerCase() === normalizedName,
              );
            if (existing) {
              if (options.json) {
                console.log(JSON.stringify({ ...existing, action: 'noop', alreadyExists: true }, null, 2));
                return;
              }
              console.log(`Project already exists: ${existing.id}`);
              console.log(`  ${existing.name} (${existing.slug})`);
              return;
            }
          }
          const project = projects.create({
            name,
            description: options.description,
            defaultAgentId,
            workspaceRoot: options.workspace,
            brief: options.brief,
            instructions: options.instructions,
          });
          if (options.json) {
            console.log(JSON.stringify({ ...project, action: 'created' }, null, 2));
            return;
          }
          console.log(`Created project ${project.id}`);
          console.log(`  ${project.name} (${project.slug})`);
        });
      }),
  );

  cmd.addCommand(
    new Command('show')
      .description('Show project details')
      .argument('<project>', 'Project id or slug')
      .option('--json', 'Output JSON')
      .action(async (projectRef, options) => {
        await withProjects(ctx, (projects) => {
          const project = resolveProject(projects, projectRef);
          const detailed = project ? projects.getWithDetails(project.id) : null;
          if (!detailed) {
            emitCliError(`Project not found: ${projectRef}`, {
              code: 'NOT_FOUND',
              exitCode: CLI_EXIT.NOT_FOUND,
              nextCommand: 'xopc project list --json',
              json: options.json,
            });
            return;
          }
          if (options.json) {
            console.log(JSON.stringify(detailed, null, 2));
            return;
          }
          console.log(formatProject(detailed));
          if (detailed.brief) console.log(`\nBrief:\n${detailed.brief}`);
          if (detailed.instructions) console.log(`\nInstructions:\n${detailed.instructions}`);
        });
      }),
  );

  cmd.addCommand(
    new Command('update')
      .description('Update a project')
      .argument('<project>', 'Project id or slug')
      .option('--name <name>', 'New name')
      .option('--description <text>', 'Project description')
      .option('--default-agent <id>', 'Default agent id for new project sessions and tasks')
      .option('--clear-default-agent', 'Clear project default agent')
      .option('--status <status>', 'active, paused, or archived')
      .option('--workspace <path>', 'Project workspace root')
      .option('--brief <text>', 'Project brief')
      .option('--instructions <text>', 'Project instructions')
      .action(async (projectRef, options) => {
        const cfg = loadConfig(ctx.configPath);
        const defaultAgentId = options.clearDefaultAgent ? null : normalizeProjectAgentId(options.defaultAgent);
        if (defaultAgentId && !isValidProjectAgentId(cfg, defaultAgentId)) {
          console.error(`Agent not found: ${options.defaultAgent}`);
          process.exit(1);
        }
        await withProjects(ctx, (projects) => {
          const project = resolveProject(projects, projectRef);
          if (!project) {
            console.error(`Project not found: ${projectRef}`);
            process.exit(1);
          }
          const updated = projects.update(project.id, {
            name: options.name,
            description: options.description,
            ...(options.clearDefaultAgent || options.defaultAgent !== undefined ? { defaultAgentId } : {}),
            status: parseStatus(options.status),
            workspaceRoot: options.workspace,
            brief: options.brief,
            instructions: options.instructions,
          });
          console.log(`Updated project ${updated.id}`);
        });
      }),
  );

  cmd.addCommand(
    new Command('archive')
      .description('Archive a project')
      .argument('<project>', 'Project id or slug')
      .action(async (projectRef) => {
        await withProjects(ctx, (projects) => {
          const project = resolveProject(projects, projectRef);
          if (!project) {
            console.error(`Project not found: ${projectRef}`);
            process.exit(1);
          }
          projects.update(project.id, { status: 'archived' });
          console.log(`Archived project ${project.name}`);
        });
      }),
  );

  cmd.addCommand(
    new Command('attach-session')
      .description('Attach a session to a project')
      .argument('<session-key>', 'Session key')
      .argument('<project>', 'Project id or slug')
      .action(async (conversationId, projectRef) => {
        await withProjects(ctx, (projects) => {
          const project = resolveProject(projects, projectRef);
          if (!project) {
            console.error(`Project not found: ${projectRef}`);
            process.exit(1);
          }
          projects.attachSession(conversationId, project.id);
          console.log(`Attached session to ${project.name}`);
        });
      }),
  );

  cmd.addCommand(
    new Command('detach-session')
      .description('Detach a session from its project')
      .argument('<session-key>', 'Session key')
      .action(async (conversationId) => {
        await withProjects(ctx, (projects) => {
          projects.detachSession(conversationId);
          console.log('Detached session from project.');
        });
      }),
  );

  cmd.addCommand(
    new Command('sessions')
      .description('List sessions in a project')
      .argument('<project>', 'Project id or slug')
      .option('--limit <n>', 'Maximum rows', '20')
      .action(async (projectRef, options) => {
        await withProjects(ctx, (projects) => {
          const project = resolveProject(projects, projectRef);
          if (!project) {
            console.error(`Project not found: ${projectRef}`);
            process.exit(1);
          }
          const keys = projects.listConversationIds(project.id, Number(options.limit) || 20);
          if (!keys.length) {
            console.log('No sessions.');
            return;
          }
          for (const key of keys) {
            const session = getSessionMetadata(key);
            const label = session?.name ? ` - ${session.name}` : '';
            console.log(`${key}${label}`);
          }
        });
      }),
  );

  cmd.addCommand(
    new Command('tasks')
      .description('List tasks in a project')
      .argument('<project>', 'Project id or slug')
      .option('--limit <n>', 'Maximum rows', '20')
      .action(async (projectRef, options) => {
        await withProjects(ctx, (projects) => {
          const project = resolveProject(projects, projectRef);
          if (!project) {
            console.error(`Project not found: ${projectRef}`);
            process.exit(1);
          }
          const tasks = new TaskRepository().listByProject(project.id, Number(options.limit) || 20);
          if (!tasks.length) {
            console.log('No tasks.');
            return;
          }
          for (const task of tasks) {
            console.log(`${task.id} [${task.status}] ${task.title}`);
          }
        });
      }),
  );

  cmd.addCommand(
    new Command('overview')
      .description('Single-call project overview (details, milestones, updates, tasks, sessions)')
      .argument('<project>', 'Project id or slug')
      .option('--limit <n>', 'Maximum items per section', '10')
      .option('--json', 'Output JSON', false)
      .action(async (projectRef, options) => {
        await withProjects(ctx, (projects) => {
          const project = resolveProject(projects, projectRef);
          const detailed = project ? projects.getWithDetails(project.id) : null;
          if (!detailed) {
            emitCliError(`Project not found: ${projectRef}`, {
              code: 'NOT_FOUND',
              exitCode: CLI_EXIT.NOT_FOUND,
              nextCommand: 'xopc project list --json',
              json: options.json,
            });
            return;
          }
          const limitRes = parseCliIntFlag(options.limit, { name: '--limit', min: 1, max: 100, defaultValue: 10 });
          if (!limitRes.ok) {
            emitCliError(limitRes.error, { code: 'INVALID_INPUT', json: options.json });
            return;
          }
          const limit = limitRes.value;
          const milestones = projects.listMilestones(detailed.id).slice(0, limit);
          const updates = projects.listUpdates(detailed.id, limit);
          const tasks = new TaskRepository().listByProject(detailed.id, limit);
          const sessionKeys = projects.listConversationIds(detailed.id, limit);
          const payload = {
            project: detailed,
            milestones,
            updates,
            tasks: tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, updatedAt: t.updatedAt })),
            sessionKeys,
            counts: {
              milestones: milestones.length,
              updates: updates.length,
              tasks: tasks.length,
              sessions: sessionKeys.length,
            },
          };
          if (options.json) {
            console.log(JSON.stringify(payload, null, 2));
            return;
          }
          console.log(formatProject(detailed));
          console.log(`\nMilestones (${milestones.length}):`);
          for (const m of milestones) console.log(`  - [${m.status}] ${m.title}`);
          console.log(`\nTasks (${tasks.length}):`);
          for (const t of tasks) console.log(`  - ${t.id} [${t.status}] ${t.title}`);
          console.log(`\nRecent Updates (${updates.length}):`);
          for (const u of updates) console.log(`  - [${u.health}] ${u.summary}`);
          console.log(`\nSessions (${sessionKeys.length}): ${sessionKeys.join(', ') || 'none'}`);
        });
      }),
  );

  return cmd;
}

register({
  id: 'project',
  name: 'project',
  description: 'Manage long-running projects',
  factory: createProjectCommand,
  metadata: {
    category: 'utility',
    examples: ['xopc project list', 'xopc project new xopc', 'xopc project show <project>'],
  },
});

export { createProjectCommand };
