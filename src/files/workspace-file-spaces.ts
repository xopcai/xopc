import type { Config } from '../config/schema.js';
import { ExecutionEnvironmentStore } from '../execution-environments/store.js';
import { ProjectService } from '../projects/project-service.js';
import { getProjectForSession } from '../projects/workspace.js';
import { effectiveWorkspacePathForSession } from '../session/session-workspace.js';
import { getSessionConfig, listSessionWorkspaceOverrides } from '../storage/sqlite/config-repository.js';
import { FileSpaceService } from './file-service.js';

export function createWorkspaceFileSpaceService(
  getConfig: () => Config,
  projects = new ProjectService(),
  resolveSessionWorkspace = (conversationId: string): string | Promise<string> =>
    effectiveWorkspacePathForSession(getConfig(), conversationId, getSessionConfig(conversationId), getProjectForSession(conversationId)),
): FileSpaceService {
  return new FileSpaceService(getConfig, projects, resolveSessionWorkspace, () => {
    const entries = listSessionWorkspaceOverrides().map(({ conversationId, workingDirectoryOverride }) => ({
      conversationId,
      root: effectiveWorkspacePathForSession(getConfig(), conversationId, { workingDirectoryOverride }, getProjectForSession(conversationId)),
    }));
    try {
      const envStore = new ExecutionEnvironmentStore();
      for (const env of envStore.list({ status: 'ready', limit: 200 })) {
        if (env.kind !== 'managed_worktree') continue;
        const binding = envStore.listBindings(env.id)[0];
        entries.push({
          conversationId: binding?.conversationId ?? `worktree:${env.id}`,
          root: env.rootPath,
        });
      }
    } catch {
      // SQLite may not be initialized in standalone unit tests.
    }
    return entries;
  });
}
