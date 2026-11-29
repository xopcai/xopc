/**
 * WorkspaceRuntimeRegistry — lazy per-workspace cache of agent execution runtimes.
 */

import type { Config } from '../../config/schema.js';
import { normalizeAgentId } from '../../routing/agent-session-key.js';
import { resolveAgentIdForWorkspacePath } from '../agent-scope.js';
import { SkillManager } from '../skills/skill-manager.js';
import { SystemPromptBuilder } from '../prompt/service-prompt-builder.js';

export interface WorkspaceRuntime {
  skillManager: SkillManager;
  systemPromptBuilder: SystemPromptBuilder;
}

export interface WorkspaceRuntimeRegistryOptions {
  /** Effective config snapshot accessor (must always return a value when called). */
  getConfig: () => Config;
  /** Absolute path to the bundled skills directory shared by every workspace. */
  bundledSkillsDir: string | null;
  /** Called after a runtime is first created for a workspace. */
  onRuntimeCreated?: (resolvedPath: string) => void;
  /** Dynamic project trust lookup used by workspace compatibility skills. */
  isWorkspaceTrusted?: (resolvedPath: string) => boolean;
}

export class WorkspaceRuntimeRegistry {
  private readonly runtimes = new Map<string, WorkspaceRuntime>();
  private readonly notifiedWorkspacePaths = new Set<string>();
  private readonly getConfig: () => Config;
  private readonly bundledSkillsDir: string | null;
  private readonly onRuntimeCreated?: (resolvedPath: string) => void;
  private readonly isWorkspaceTrusted?: (resolvedPath: string) => boolean;

  constructor(opts: WorkspaceRuntimeRegistryOptions) {
    this.getConfig = opts.getConfig;
    this.bundledSkillsDir = opts.bundledSkillsDir;
    this.onRuntimeCreated = opts.onRuntimeCreated;
    this.isWorkspaceTrusted = opts.isWorkspaceTrusted;
  }

  /** Lazily construct and cache an agent-scoped runtime for a workspace. */
  getOrCreate(resolvedPath: string, requestedAgentId?: string, projectId?: string): WorkspaceRuntime {
    const cfg = this.getConfig();
    const agentId = normalizeAgentId(
      requestedAgentId?.trim() || resolveAgentIdForWorkspacePath(resolvedPath),
    );
    const runtimeKey = `${agentId}\u0000${resolvedPath}\u0000${projectId ?? ''}`;
    const existing = this.runtimes.get(runtimeKey);
    if (existing) {
      return existing;
    }

    const skillManager = new SkillManager(resolvedPath, this.bundledSkillsDir, {
      agentId,
      projectId,
      isWorkspaceTrusted: () => this.isWorkspaceTrusted?.(resolvedPath) === true,
    });
    const systemPromptBuilder = new SystemPromptBuilder({
      workspace: resolvedPath,
      config: cfg,
      skillManager,
    });
    const rt: WorkspaceRuntime = {
      skillManager,
      systemPromptBuilder,
    };
    this.runtimes.set(runtimeKey, rt);
    if (!this.notifiedWorkspacePaths.has(resolvedPath)) {
      this.notifiedWorkspacePaths.add(resolvedPath);
      this.onRuntimeCreated?.(resolvedPath);
    }
    return rt;
  }

  /** Iterate every live workspace runtime (used by skill / config hot-reload). */
  values(): IterableIterator<WorkspaceRuntime> {
    return this.runtimes.values();
  }

  /** Forget cached runtimes on configuration reload or disposal. */
  async clearAll(): Promise<void> {
    this.runtimes.clear();
    this.notifiedWorkspacePaths.clear();
  }
}
