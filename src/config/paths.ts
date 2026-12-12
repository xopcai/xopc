import { join, sep } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { existsSync, readdirSync, statSync } from 'fs';

import {
  resolveAgentDir as resolveAgentDirScoped,
  resolveAgentHomeDir as resolveAgentHomeScoped,
  resolveAgentProfileDir as resolveAgentProfileDirScoped,
  resolveAgentProfileMarkdownPath as resolveAgentProfileMarkdownPathScoped,
  resolveAgentWorkspaceDir,
} from '../agent/agent-scope.js';
import { ENV_VARS, resolveStateDir } from './paths-state.js';

export {
  ENV_VARS,
  resolveHomeDir,
  resolveStateDir,
  resolveXopcCloudCatalogCachePath,
  resolveXopcDatabasePath,
  XOPC_DB_FILENAME,
} from './paths-state.js';
export { resolveDefaultAgentWorkspaceDir } from './workspace-defaults.js';
export {
  resolveAgentWorkspaceDir,
} from '../agent/agent-scope.js';

// ============================================
// File Names
// ============================================
const ENV_BUNDLED_EXTENSIONS_ROOT = 'XOPC_BUNDLED_EXTENSIONS_ROOT';
const ENV_BUNDLED_SKILLS_ROOT = 'XOPC_BUNDLED_SKILLS_ROOT';

export const FILENAMES = {
  CONFIG: 'xopc.json',
  MODELS_JSON: 'models.json',
  /** Primary SQLite state database (`~/.xopc/xopc.db`). */
  XOPC_DB: 'xopc.db',
  EXTENSIONS_LOCK: 'extensions-lock.json',
  CREDENTIALS_PROFILES: 'auth-profiles.json',
  WORKSPACE_STATE: 'workspace.json',
  SKILLS_CACHE: 'skills-cache.json',
  /** Hub / CLI install provenance for ~/.xopc/skills/<id>. */
  SKILLS_LOCK: 'skills-lock.json',
  PID: 'pid',
  STATUS: 'status.json',
  SOCKET: 'agent.sock',
} as const;

// ============================================
// Workspace Files
// ============================================
export const WORKSPACE_FILES = {
  SOUL: 'SOUL.md',
  AGENTS: 'AGENTS.md',
  TOOLS: 'TOOLS.md',
} as const;

// ============================================
// Path Resolution Functions
// ============================================

/**
 * Resolve the global Memory 2.0 Markdown directory (`~/.xopc/memory`).
 */
export function resolveMemoryDir(): string {
  return join(resolveStateDir(), 'memory');
}

/**
 * Resolve the main config file path
 */
export function resolveConfigPath(): string {
  return process.env[ENV_VARS.CONFIG_PATH] ?? join(resolveStateDir(), FILENAMES.CONFIG);
}

/**
 * Resolve the credentials directory
 */
export function resolveCredentialsDir(): string {
  return process.env[ENV_VARS.CREDENTIALS_DIR] ?? join(resolveStateDir(), 'credentials');
}

/**
 * Resolve the global auth-profiles.json path
 */
export function resolveAuthProfilesPath(): string {
  return join(resolveCredentialsDir(), FILENAMES.CREDENTIALS_PROFILES);
}

/**
 * Resolve OAuth token file path for a provider
 */
export function resolveOAuthPath(provider: string): string {
  return join(resolveCredentialsDir(), 'oauth', `${provider}.json`);
}

/** Resolve the credential record for one canonical remote MCP endpoint. */

/**
 * Internal agent state dir: `stateDir/agents/<id>/agent/`
 * (credentials, inbox IPC, pid, agent.json — not the Markdown workspace).
 */
export function resolveAgentDir(agentId: string): string {
  return resolveAgentDirScoped(agentId);
}

/**
 * Per-agent home: `stateDir/agents/<id>/` (sessions + `agent/`).
 */
export function resolveAgentHomeDir(agentId: string): string {
  return resolveAgentHomeScoped(agentId);
}

/** Agent profile Markdown root: `stateDir/agents/<id>/profile/`. */
export function resolveAgentProfileDir(agentId: string): string {
  return resolveAgentProfileDirScoped(agentId);
}

/** Single file under {@link resolveAgentProfileDir} (basename only). */
export function resolveAgentProfileMarkdownPath(agentId: string, filename: string): string {
  return resolveAgentProfileMarkdownPathScoped(agentId, filename);
}

/**
 * Resolve a profile system Markdown path (SOUL.md, …) under the agent `profile/` directory.
 */
export function resolveWorkspaceFile(filename: string, agentId: string): string {
  return join(resolveAgentProfileDirScoped(agentId), filename);
}

/**
 * OpenClaw-aligned: per-agent auth-profiles.json directly under agent dir (no credentials subdirectory).
 */
export function resolveAgentAuthProfilesPath(agentId: string): string {
  return join(resolveAgentDir(agentId), FILENAMES.CREDENTIALS_PROFILES);
}

/**
 * Resolve the inbox directory for an agent
 */
export function resolveInboxDir(agentId: string): string {
  return join(resolveAgentDir(agentId), 'inbox');
}

/**
 * Resolve the pending inbox directory
 */
export function resolveInboxPendingDir(agentId: string): string {
  return join(resolveInboxDir(agentId), 'pending');
}

/**
 * Resolve the processed inbox directory
 */
export function resolveInboxProcessedDir(agentId: string): string {
  return join(resolveInboxDir(agentId), 'processed');
}

/**
 * Resolve a specific inbox message path
 */
export function resolveInboxMessagePath(
  messageId: string,
  pending: boolean,
  agentId: string,
): string {
  const dir = pending ? resolveInboxPendingDir(agentId) : resolveInboxProcessedDir(agentId);
  return join(dir, `${messageId}.json`);
}

/**
 * Resolve the pid file path
 */
export function resolvePidPath(agentId: string): string {
  return join(resolveAgentDir(agentId), FILENAMES.PID);
}

/**
 * Resolve the status.json path
 */
export function resolveStatusPath(agentId: string): string {
  return join(resolveAgentDir(agentId), FILENAMES.STATUS);
}

/**
 * Resolve the Unix socket path
 */
export function resolveSocketPath(agentId: string): string {
  return join(resolveAgentDir(agentId), FILENAMES.SOCKET);
}

/**
 * Resolve the extensions directory (global)
 */
export function resolveExtensionsDir(): string {
  return join(resolveStateDir(), 'extensions');
}

/**
 * Resolve the extensions lockfile path
 */
export function resolveExtensionsLockPath(): string {
  return join(resolveExtensionsDir(), FILENAMES.EXTENSIONS_LOCK);
}

/**
 * Per-agent extensions directory (`…/agents/<id>/agent/extensions/`) — used for discovery of
 * manually placed copies. CLI, web store, and `extensions dev` symlink installs use
 * {@link resolveExtensionsDir} (`~/.xopc/extensions`) only.
 */
export function resolveWorkspaceExtensionsDir(agentId: string): string {
  return join(resolveAgentDir(agentId), 'extensions');
}

/**
 * Resolve the skills directory (global)
 */
export function resolveSkillsDir(): string {
  return join(resolveStateDir(), 'skills');
}

/**
 * Resolve a specific skill path
 */
export function resolveSkillPath(skillId: string): string {
  return join(resolveSkillsDir(), skillId, 'SKILL.md');
}

/**
 * Skills hub lock file (~/.xopc/skills-lock.json): install source + content hash per managed skill id.
 */
export function resolveSkillsLockPath(): string {
  return join(resolveStateDir(), FILENAMES.SKILLS_LOCK);
}

/**
 * Resolve the logs directory
 */
export function resolveLogsDir(): string {
  return process.env[ENV_VARS.LOG_DIR] ?? join(resolveStateDir(), 'logs');
}

/**
 * Resolve a specific log file path
 */
export function resolveLogPath(date: string): string {
  return join(resolveLogsDir(), `xopc-${date}.log`);
}

/**
 * Resolve the bin directory
 */
export function resolveBinDir(): string {
  return join(resolveStateDir(), 'bin');
}

/**
 * Resolve the xopc CLI path
 */
export function resolveXopcBinPath(): string {
  return join(resolveBinDir(), 'xopc');
}

/**
 * Resolve the tools directory
 */
export function resolveToolsDir(): string {
  return join(resolveStateDir(), 'tools');
}

/**
 * Resolve the Node.js tools directory
 */
export function resolveNodeToolsDir(): string {
  return join(resolveToolsDir(), 'node');
}

/**
 * Resolve the current Node.js bin directory
 */
export function resolveNodeBinDir(): string {
  return join(resolveNodeToolsDir(), 'current', 'bin');
}

/**
 * Resolve the node binary path
 */
export function resolveNodeBinPath(): string {
  return join(resolveNodeBinDir(), 'node');
}

/**
 * Resolve the npm binary path
 */
export function resolveNpmBinPath(): string {
  return join(resolveNodeBinDir(), 'npm');
}

/**
 * Resolve the models.json path
 */
export function resolveModelsJsonPath(): string {
  return join(resolveStateDir(), FILENAMES.MODELS_JSON);
}

/**
 * OpenClaw-aligned: workspace setup state directory (`<workspace>/.xopc/`).
 */
export function resolveWorkspaceStateDir(agentId: string): string {
  return join(resolveAgentWorkspaceDir(agentId), '.xopc');
}

/**
 * OpenClaw-aligned: workspace setup state file (`<workspace>/.xopc/workspace.json`).
 */
export function resolveWorkspaceStatePath(agentId: string): string {
  return join(resolveWorkspaceStateDir(agentId), FILENAMES.WORKSPACE_STATE);
}

/**
 * Resolve the skills cache file path (internal agent state, under agent dir).
 */
export function resolveSkillsCachePath(agentId: string): string {
  return join(resolveAgentDir(agentId), 'state', FILENAMES.SKILLS_CACHE);
}

/**
 * Resolve the bundled extensions directory (shipped with xopc).
 *
 * Layout-dependent candidates (first existing wins):
 * - `XOPC_BUNDLED_EXTENSIONS_ROOT` (Electron packaged gateway override)
 * - `dist/src/config` → `dist/extensions` (npm / gateway)
 * - `src/config` → `extensions/` first, else `dist/extensions` (dev, tsx — avoids stale `dist/` split graphs)
 * - `dist/gateway/server` → `dist/extensions` (bundled CLI)
 * - `out/server` → `dist/electron/extensions` (Electron extension bundles)
 */
export function hasBundledExtensionManifest(dir: string): boolean {
  try {
    return readdirSync(dir, { withFileTypes: true }).some(
      (entry) =>
        entry.isDirectory() &&
        statSync(join(dir, entry.name, 'xopc.extension.json'), { throwIfNoEntry: false })?.isFile() ===
          true,
    );
  } catch {
    return false;
  }
}

export function resolveBundledExtensionsDir(): string | null {
  const envDir = process.env[ENV_BUNDLED_EXTENSIONS_ROOT];
  if (envDir && existsSync(envDir)) {
    return envDir;
  }

  try {
    const currentFile = fileURLToPath(import.meta.url);
    const srcDir = dirname(currentFile);
    const isElectronServerBundle = srcDir.endsWith(`${sep}out${sep}server`);
    const isCliServerBundle = srcDir.endsWith(`${sep}dist${sep}gateway${sep}server`);
    const isTsSource = /\.(m|c)?ts$/i.test(currentFile);
    const candidates = isCliServerBundle
      ? [join(srcDir, '..', '..', 'extensions')]
      : isElectronServerBundle
        ? [join(srcDir, '..', '..', 'dist', 'electron', 'extensions')]
        : isTsSource
          ? [
              // Running from TypeScript sources (tsx/vitest): prefer source extensions so
              // bundled plugins share the live src/ module graph instead of stale dist/ builds.
              join(srcDir, '..', '..', 'extensions'),
              join(srcDir, '..', '..', 'dist', 'extensions'),
              join(srcDir, '..', '..', '..', 'extensions'),
              join(srcDir, '..', '..', '..', 'dist', 'extensions'),
            ]
          : [
              join(srcDir, '..', '..', 'dist', 'extensions'),
              join(srcDir, '..', '..', 'extensions'),
              join(srcDir, '..', '..', '..', 'dist', 'extensions'),
              join(srcDir, '..', '..', '..', 'extensions'),
            ];
    for (const dir of candidates) {
      // A partial direct tsdown build can create dist/extensions without copying manifests.
      // Ignore that incomplete directory so source-tree development falls back to extensions/.
      if (existsSync(dir) && hasBundledExtensionManifest(dir)) {
        return dir;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve the bundled skills directory (shipped with xopc)
 */
export function resolveBundledSkillsDir(): string | null {
  const envDir = process.env[ENV_BUNDLED_SKILLS_ROOT];
  if (envDir && existsSync(envDir)) {
    return envDir;
  }

  try {
    const currentFile = fileURLToPath(import.meta.url);
    const srcDir = dirname(currentFile);
    
    // Production (npm): dist/config/paths.js -> ../../ -> package root -> skills
    const packageRoot = srcDir.endsWith(`${sep}dist${sep}gateway${sep}server`)
      ? join(srcDir, '..', '..', '..')
      : join(srcDir, '..', '..');
    const skillsDir = join(packageRoot, 'skills');
    if (existsSync(skillsDir)) {
      return skillsDir;
    }
    
    // Development (source): src/config/paths.js -> ../../../ -> package root -> skills
    const devPackageRoot = join(srcDir, '..', '..', '..');
    const devSkillsDir = join(devPackageRoot, 'skills');
    if (existsSync(devSkillsDir)) {
      return devSkillsDir;
    }
    
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve the extension SDK source entry path.
 */
export function resolveExtensionSdkPath(): string {
  try {
    const currentFile = fileURLToPath(import.meta.url);
    const srcDir = dirname(currentFile);
    const adjacent = join(srcDir, '..', 'extensions', 'sdk', 'index.ts');
    if (existsSync(adjacent)) {
      return adjacent;
    }
    const fromPackageRoot = join(srcDir, '..', '..', 'src', 'extensions', 'sdk', 'index.ts');
    if (existsSync(fromPackageRoot)) {
      return fromPackageRoot;
    }
    const cwd = join(process.cwd(), 'src', 'extensions', 'sdk', 'index.ts');
    if (existsSync(cwd)) {
      return cwd;
    }
    return adjacent;
  } catch {
    return join(process.cwd(), 'src', 'extensions', 'sdk', 'index.ts');
  }
}

// Re-export existsSync for bundled paths
export { existsSync };
