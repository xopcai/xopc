import { existsSync, realpathSync } from 'node:fs';
import { loadMergedMcpConfig } from '../agent/mcp/config.js';
import { createSkillConfigManager, loadSkills } from '../agent/skills/index.js';
import { resolveSkillSources } from '../agent/skills/skill-sources.js';
import { resolveWorkspaceSkillsDir } from '../agent/skills/workspace-skills-dir.js';
import { loadConfig } from '../config/loader.js';
import { resolveBundledSkillsDir, resolveSkillsDir, resolveStateDir } from '../config/paths.js';
import type { Config } from '../config/schema.js';
import { ProjectTrustStore } from '../projects/trust/trust-store.js';
import { ProjectService } from '../projects/project-service.js';
import { ImportSelectionRepository } from '../storage/sqlite/import-selection-repository.js';
import { ImportRepository } from '../storage/sqlite/import-repository.js';
import { ImportService } from './importService.js';
import { canonicalTarget } from './planner.js';
import { ImportError, type ImportTarget } from './types.js';

function normalizeMcpName(name: string): string {
  return name.trim().toLowerCase().replace(/-/g, '_');
}

function normalizeMcpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}`;
  } catch {
    return null;
  }
}

function normalizeStdioSignature(server: Record<string, unknown>): string | null {
  if (typeof server.command !== 'string' || !server.command.trim()) return null;
  const args = Array.isArray(server.args)
    ? server.args.filter((item): item is string => typeof item === 'string')
    : [];
  return JSON.stringify([server.command.trim(), ...args]);
}

function safeLoadConfig(): Config | undefined {
  try {
    return loadConfig();
  } catch {
    return undefined;
  }
}

export function resolveImportTarget(projectId?: string): ImportTarget {
  if (!projectId) return { root: canonicalTarget(resolveSkillsDir()) };
  const project = new ProjectService().get(projectId);
  if (!project?.workspaceRoot || !existsSync(project.workspaceRoot)) throw new ImportError('invalid_project', 'Project needs an existing workspace');
  return { projectId, root: canonicalTarget(resolveWorkspaceSkillsDir(project.workspaceRoot)) };
}
export function createRuntimeImportService(
  owner: string,
  refreshSkills?: () => void | Promise<void>,
  checkTrust?: (root: string) => boolean,
  getConfig?: () => Config | undefined,
): ImportService {
  const isTrusted = (root: string) => (checkTrust ? checkTrust(root) : new ProjectTrustStore().get(root) === true);
  return new ImportService({
    owner,
    stateDir: resolveStateDir(),
    refreshSkills,
    isWorkspaceTrusted: isTrusted,
    isNativeSkillDir(dir, scope, sourceWorkspace) {
      let canonicalDir: string;
      try {
        canonicalDir = realpathSync(dir);
      } catch {
        return false;
      }
      const skillsConfig = createSkillConfigManager(resolveStateDir()).load();
      const workspaceDir = scope === 'project' ? sourceWorkspace : undefined;
      const trusted = workspaceDir ? isTrusted(workspaceDir) : false;
      const resolved = resolveSkillSources(
        { workspaceDir, workspaceTrust: trusted ? 'trusted' : 'untrusted' },
        skillsConfig,
      );
      return resolved.sources.some(source => source.rootDir === canonicalDir);
    },
    isConnected(candidate, sourceWorkspace) {
      if (!candidate.shared) return false;
      const project = candidate.scope === 'project' ? new ProjectService().resolveForWorkspacePath(candidate.location)?.project : undefined;
      const workspaceDir = candidate.scope === 'project' ? sourceWorkspace ?? project?.workspaceRoot : undefined;
      const trusted = workspaceDir && isTrusted(workspaceDir);
      const skills = loadSkills({ workspaceDir, workspaceTrust: trusted ? 'trusted' : 'untrusted' }).skills;
      return skills.some(s => realpathSync(s.baseDir) === candidate.location);
    },
    isMcpConfigured(candidate, sourceWorkspace) {
      if (candidate.kind !== 'mcp') return false;
      const cfg = getConfig ? getConfig() : safeLoadConfig();
      const merged = loadMergedMcpConfig({
        cfg,
        workspaceDir: sourceWorkspace ?? process.cwd(),
        scope: 'management',
      });
      const candidateName = normalizeMcpName(candidate.name);
      const candidateUrl = candidate.mcp ? normalizeMcpUrl(candidate.mcp.url) : null;
      const candidateStdio = candidate.mcp ? normalizeStdioSignature(candidate.mcp) : null;
      for (const [name, server] of Object.entries(merged.config.mcpServers)) {
        if (normalizeMcpName(name) === candidateName) return true;
        if (candidateUrl && normalizeMcpUrl(server.url) === candidateUrl) return true;
        if (candidateStdio && normalizeStdioSignature(server) === candidateStdio) return true;
      }
      return false;
    },
    validateTarget(target) {
      if (resolveImportTarget(target.projectId).root !== target.root) throw new ImportError('scope_mismatch', 'Project target changed; preview again', 409);
      if (target.projectId) {
        const project = new ProjectService().get(target.projectId)!;
        if (!isTrusted(project.workspaceRoot!)) throw new ImportError('workspace_untrusted', 'Trust this project in project settings before importing', 403);
      }
    },
    reservedNames(target) {
      const workspaceDir = target.projectId ? new ProjectService().get(target.projectId)?.workspaceRoot : undefined;
      return loadSkills({ workspaceDir, workspaceTrust: 'trusted', builtinDir: resolveBundledSkillsDir() ?? undefined }).skills.map(s => s.name);
    },
  });
}

export async function recoverCapabilityImports(
  importOwners = ImportRepository.owners(),
  selectionOwners = ImportSelectionRepository.owners(),
): Promise<void> {
  for (const owner of importOwners) await createRuntimeImportService(owner).recoverAndClean();
  if (!selectionOwners.length) return;
  const { recoverSelectionRuns } = await import('./productImport.js');
  for (const owner of selectionOwners) await recoverSelectionRuns(createRuntimeImportService(owner), owner);
}
