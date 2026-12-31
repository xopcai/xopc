import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { resolveStateDir } from '../config/paths.js';

import { clearStaleExternalSessionBinding } from '../agent/external/session-binding.js';
import type { ProjectService } from '../projects/project-service.js';
import { ProjectWorkspaceInvalidError } from '../projects/project-service.js';
import type { Project, ProjectExecutionMode } from '../projects/types.js';
import {
  canonicalWorkspacePath,
  ProjectWorkspaceConflictError,
  ProjectWorkspaceMissingError,
} from '../projects/workspace-project.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { inspectGitRepository } from './git.js';
import { LocalWorktreeManager } from './local-worktree-manager.js';
import { ExecutionEnvironmentStore } from './store.js';
import {
  ExecutionEnvironmentConflictError,
  type ExecutionEnvironment,
} from './types.js';

export class ManagedWorktreesExistError extends ExecutionEnvironmentConflictError {
  constructor(message = 'Remove active managed worktrees before changing this project workspace') {
    super(message);
    this.name = 'ManagedWorktreesExistError';
  }
}

export class ActiveEnvironmentRunsError extends ExecutionEnvironmentConflictError {
  constructor(message = 'Stop active session runs before changing this project workspace') {
    super(message);
    this.name = 'ActiveEnvironmentRunsError';
  }
}

export interface RelocateProjectLocalCheckoutResult {
  project: Project;
  environment?: ExecutionEnvironment;
  reboundConversationIds: string[];
  releasedConversationIds: string[];
}

export interface SessionEnvironmentServiceOptions {
  store?: ExecutionEnvironmentStore;
  worktrees?: LocalWorktreeManager;
}

export class SessionEnvironmentService {
  private readonly store: ExecutionEnvironmentStore;
  private readonly worktrees: LocalWorktreeManager;

  constructor(options: SessionEnvironmentServiceOptions = {}) {
    this.store = options.store ?? new ExecutionEnvironmentStore();
    this.worktrees = options.worktrees ?? new LocalWorktreeManager({ store: this.store });
  }

  get(conversationId: string): ExecutionEnvironment | undefined {
    const binding = this.store.resolveBinding(conversationId);
    return binding ? this.store.get(binding.environmentId) : undefined;
  }

  async attach(input: {
    conversationId: string;
    project: Project;
    mode?: ProjectExecutionMode;
    baseRef?: string;
    environmentId?: string;
    assertCurrent?: () => void;
  }): Promise<ExecutionEnvironment> {
    const existing = this.get(input.conversationId);
    if (existing) {
      if (existing.projectId !== input.project.id) {
        throw new ExecutionEnvironmentConflictError(
          `Session ${input.conversationId} is already bound to a different project's execution environment`,
        );
      }
      if (input.mode && existing.kind !== input.mode) {
        throw new ExecutionEnvironmentConflictError(
          `Session ${input.conversationId} is already using ${existing.kind}; release it before switching to ${input.mode}`,
        );
      }
      const checked = existing.kind === 'managed_worktree' ? await this.worktrees.reconcile(existing.id) : existing;
      if (checked.status !== 'ready') throw new ExecutionEnvironmentConflictError(`Execution environment ${checked.id} is ${checked.status}; repair it before resuming`);
      return checked;
    }
    const workspaceRoot = input.project.workspaceRoot?.trim();
    if (!workspaceRoot) {
      throw new ExecutionEnvironmentConflictError(
        `Project ${input.project.id} needs a fixed workspace before an execution environment can be created`,
      );
    }
    const mode = input.mode ?? 'local_checkout';
    const reserved = input.environmentId ? this.store.get(input.environmentId) : undefined;
    if (reserved && (reserved.projectId !== input.project.id || reserved.kind !== mode)) {
      throw new ExecutionEnvironmentConflictError('Reserved execution environment does not match the project and mode');
    }
    let recovered = reserved?.kind === 'managed_worktree'
      ? await this.worktrees.reconcile(reserved.id).catch(error => {
        if (reserved.status === 'error') return reserved;
        throw error;
      }) : reserved;
    if (recovered?.kind === 'managed_worktree' && recovered.status === 'error') {
      recovered = await this.worktrees.provisionManagedWorktree({ projectId: input.project.id,
        repositoryPath: workspaceRoot, baseRef: input.baseRef, environmentId: recovered.id });
    }
    if (recovered && recovered.status !== 'ready') throw new ExecutionEnvironmentConflictError(`Execution environment ${recovered.id} is ${recovered.status}`);
    const environment = recovered ?? (mode === 'managed_worktree'
      ? await this.worktrees.provisionManagedWorktree({
          projectId: input.project.id,
          repositoryPath: workspaceRoot,
          baseRef: input.baseRef,
          environmentId: input.environmentId,
        })
      : await this.resolveLocalCheckout(input.project.id, workspaceRoot));
    try {
      input.assertCurrent?.();
      this.store.bind({
        conversationId: input.conversationId,
        environmentId: environment.id,
      });
      return environment;
    } catch (error) {
      if (environment.kind === 'managed_worktree' && !input.assertCurrent) {
        await this.worktrees.remove(environment.id).catch(() => undefined);
      }
      throw error;
    }
  }

  async release(conversationId: string, removeManaged = true): Promise<ExecutionEnvironment | undefined> {
    const binding = this.store.resolveBinding(conversationId);
    if (!binding) return undefined;
    const environment = this.store.get(binding.environmentId);
    if (removeManaged && environment?.kind === 'managed_worktree') {
      await this.worktrees.remove(environment.id, { releaseConversationId: conversationId });
    } else {
      this.store.releaseBinding(conversationId, binding.environmentId);
    }
    return environment;
  }

  async removeUnboundReservation(environmentId: string): Promise<boolean> {
    const environment = this.store.get(environmentId);
    if (!environment) return false;
    if (environment.status === 'deleted') return true;
    if (environment.kind !== 'managed_worktree' || this.store.listBindings(environmentId).length) {
      throw new ExecutionEnvironmentConflictError('Reserved environment is not an unbound managed worktree');
    }
    await this.worktrees.remove(environmentId);
    return true;
  }

  /**
   * Relocate a project's workspace root and atomically rebind any idle sessions
   * attached to its `local_checkout` execution environments.
   * Refuses if any bound session is actively running or if the project owns
   * live `managed_worktree` environments. Never touches or deletes files in the
   * old directory.
   */
  async relocateProjectLocalCheckout(input: {
    projectId: string;
    projects: ProjectService;
    workspaceRoot: string | null;
    createWorkspaceRoot?: boolean;
    expectedVersion?: number;
    isConversationActive?: (conversationId: string) => boolean;
  }): Promise<RelocateProjectLocalCheckoutResult> {
    const project = input.projects.get(input.projectId);
    if (!project) {
      throw new Error(`Project not found: ${input.projectId}`);
    }
    if (input.expectedVersion !== undefined && project.version !== input.expectedVersion) {
      throw new ExecutionEnvironmentConflictError('Project changed');
    }

    const projectEnvs = this.store.list({ projectId: project.id, limit: 500 });
    if (projectEnvs.some((env) => env.kind === 'managed_worktree')) {
      throw new ManagedWorktreesExistError();
    }

    const localEnvs = projectEnvs.filter((env) => env.kind === 'local_checkout');
    const boundConversationIds = Array.from(
      new Set(localEnvs.flatMap((env) => this.store.listBindings(env.id).map((b) => b.conversationId))),
    );
    if (boundConversationIds.some((id) => input.isConversationActive?.(id))) {
      throw new ActiveEnvironmentRunsError();
    }

    const rawRoot = input.workspaceRoot?.trim() ?? '';
    let finalRoot: string | null = null;
    let repository: Awaited<ReturnType<typeof inspectGitRepository>> | undefined;

    if (rawRoot) {
      const canonical = canonicalWorkspacePath(rawRoot);
      if (!canonical) {
        throw new ProjectWorkspaceInvalidError();
      }
      const conflicting = input.projects.findByWorkspaceRoot(canonical, { excludeProjectId: project.id });
      if (conflicting) {
        throw new ProjectWorkspaceConflictError(conflicting);
      }
      await this.ensureAccessibleDirectory(canonical, input.createWorkspaceRoot === true);
      finalRoot = canonicalWorkspacePath(canonical) ?? await realpath(canonical);
      repository = await inspectGitRepository(finalRoot).catch(() => undefined);
    }

    // Same path (e.g. missing directory restored or explicitly created in place).
    if (finalRoot && finalRoot === project.workspaceRoot) {
      const existingReady = localEnvs.find(
        (env) => env.rootPath === finalRoot && env.status === 'ready',
      );
      if (existingReady && localEnvs.length === 1) {
        return {
          project,
          environment: existingReady,
          reboundConversationIds: [],
          releasedConversationIds: [],
        };
      }
    }

    const result = runSqliteWriteTransaction<RelocateProjectLocalCheckoutResult>(() => {
      for (const env of localEnvs) {
        for (const binding of this.store.listBindings(env.id)) {
          this.store.releaseBinding(binding.conversationId, env.id);
        }
        this.retireLocalCheckout(env, 'project workspace relocated');
      }

      const updatedProject = input.projects.update(project.id, { workspaceRoot: finalRoot });

      if (!finalRoot) {
        for (const conversationId of boundConversationIds) {
          clearStaleExternalSessionBinding(conversationId);
        }
        return {
          project: updatedProject,
          reboundConversationIds: [],
          releasedConversationIds: boundConversationIds,
        };
      }

      // Retire any unowned, unbound local_checkout sharing the same canonical path.
      const orphan = this.store
        .list({ limit: 500 })
        .find((env) => env.kind === 'local_checkout' && env.rootPath === finalRoot);
      let targetEnv: ExecutionEnvironment | undefined;
      if (orphan && !orphan.projectId && this.store.listBindings(orphan.id).length === 0) {
        this.retireLocalCheckout(orphan, 'replaced by project local checkout');
      } else if (orphan && orphan.status === 'ready') {
        targetEnv = orphan;
      }

      if (!targetEnv && boundConversationIds.length > 0) {
        targetEnv = this.createReadyLocalCheckout({
          projectId: updatedProject.id,
          rootPath: finalRoot,
          repository,
          reason: 'project workspace relocated',
        });
      }

      if (targetEnv) {
        for (const conversationId of boundConversationIds) {
          this.store.bind({ conversationId, environmentId: targetEnv.id });
          clearStaleExternalSessionBinding(conversationId, finalRoot);
        }
      }

      return {
        project: updatedProject,
        ...(targetEnv ? { environment: targetEnv } : {}),
        reboundConversationIds: targetEnv ? boundConversationIds : [],
        releasedConversationIds: [],
      };
    });

    input.projects.flushCommittedEffects(project.id);
    return result;
  }

  private isSensitiveWorkspaceRoot(candidate: string): boolean {
    const normalized = resolve(candidate);
    const home = resolve(homedir());
    const stateDir = resolve(resolveStateDir());
    const blocked = [
      stateDir,
      resolve(home, '.ssh'),
      resolve(home, '.aws'),
      resolve(home, '.gnupg'),
      resolve(home, '.kube'),
      '/',
      '/etc',
      '/private/etc',
      '/usr',
      '/bin',
      '/sbin',
      '/System',
      '/var/db',
      '/var/log',
    ];
    for (const root of blocked) {
      if (normalized === root) return true;
      if (root !== '/') {
        const rel = relative(root, normalized);
        if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return true;
      }
    }
    return false;
  }

  /**
   * Relocate a standalone (non-project) session's `local_checkout` binding to a
   * new accessible directory.
   */
  async relocateStandaloneLocalCheckout(input: {
    conversationId: string;
    workspaceRoot: string;
    createWorkspaceRoot?: boolean;
  }): Promise<ExecutionEnvironment> {
    const canonical = canonicalWorkspacePath(input.workspaceRoot.trim());
    if (!canonical || this.isSensitiveWorkspaceRoot(canonical)) {
      throw new ProjectWorkspaceInvalidError();
    }
    await this.ensureAccessibleDirectory(canonical, input.createWorkspaceRoot === true);
    const finalRoot = canonicalWorkspacePath(canonical) ?? await realpath(canonical);
    const repository = await inspectGitRepository(finalRoot).catch(() => undefined);

    return runSqliteWriteTransaction(() => {
      const current = this.get(input.conversationId);
      if (current) {
        if (current.kind !== 'local_checkout') {
          throw new ExecutionEnvironmentConflictError(
            `Session ${input.conversationId} is bound to ${current.kind}; release it before relocating`,
          );
        }
        if (current.rootPath === finalRoot && current.status === 'ready') {
          return current;
        }
        this.store.releaseBinding(input.conversationId, current.id);
        if (this.store.listBindings(current.id).length === 0) {
          this.retireLocalCheckout(current, 'standalone local checkout relocated');
        }
      }

      const existing = this.store
        .list({ limit: 500 })
        .find((env) => env.kind === 'local_checkout' && env.rootPath === finalRoot && env.status === 'ready');
      const target = existing ?? this.createReadyLocalCheckout({
        rootPath: finalRoot,
        repository,
        reason: 'standalone local checkout relocated',
      });
      this.store.bind({ conversationId: input.conversationId, environmentId: target.id });
      clearStaleExternalSessionBinding(input.conversationId, finalRoot);
      return target;
    });
  }

  private async ensureAccessibleDirectory(canonicalPath: string, createIfMissing: boolean): Promise<void> {
    if (this.isSensitiveWorkspaceRoot(canonicalPath)) {
      throw new ProjectWorkspaceInvalidError();
    }
    try {
      const entry = await stat(canonicalPath);
      if (!entry.isDirectory()) {
        throw new ProjectWorkspaceInvalidError();
      }
    } catch (error) {
      if (error instanceof ProjectWorkspaceInvalidError) throw error;
      const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code
        : undefined;
      if (code === 'ENOENT') {
        if (!createIfMissing) {
          throw new ProjectWorkspaceMissingError(canonicalPath);
        }
        await mkdir(canonicalPath, { recursive: true });
        return;
      }
      throw new Error(`Workspace root is not accessible: ${canonicalPath}${code ? ` (${code})` : ''}`);
    }
  }

  private createReadyLocalCheckout(input: {
    projectId?: string;
    rootPath: string;
    repository?: Awaited<ReturnType<typeof inspectGitRepository>>;
    reason: string;
  }): ExecutionEnvironment {
    const created = this.store.create({
      ...(input.projectId ? { projectId: input.projectId } : {}),
      kind: 'local_checkout',
      rootPath: input.rootPath,
      ...(input.repository ? {
        repositoryRoot: input.repository.repositoryRoot,
        gitCommonDir: input.repository.gitCommonDir,
        baseRef: input.repository.branchRef ?? 'HEAD',
        baseSha: input.repository.headSha,
        branchRef: input.repository.branchRef,
      } : {}),
    });
    const provisioning = this.store.transition({
      environmentId: created.id,
      expectedVersion: created.version,
      toStatus: 'provisioning',
      reason: input.reason,
    });
    return this.store.transition({
      environmentId: created.id,
      expectedVersion: provisioning.version,
      toStatus: 'ready',
      reason: input.reason,
    });
  }

  private retireLocalCheckout(environment: ExecutionEnvironment, reason: string): void {
    if (environment.status === 'deleted') return;
    const deleting = environment.status === 'deleting'
      ? environment
      : this.store.transition({
          environmentId: environment.id,
          expectedVersion: environment.version,
          toStatus: 'deleting',
          reason,
        });
    this.store.transition({
      environmentId: environment.id,
      expectedVersion: deleting.version,
      toStatus: 'deleted',
      reason,
    });
  }

  private async resolveLocalCheckout(projectId: string, workspaceRoot: string): Promise<ExecutionEnvironment> {
    const rootPath = resolve(workspaceRoot);
    const existing = this.store.list({ projectId, limit: 500 })
      .find((environment) =>
        environment.kind === 'local_checkout'
        && environment.rootPath === rootPath
        && environment.status === 'ready');
    if (existing) return existing;
    try {
      return await this.worktrees.registerLocalCheckout({ projectId, workspacePath: rootPath });
    } catch (error) {
      const raced = this.store.list({ projectId, limit: 500 })
        .find((environment) =>
          environment.kind === 'local_checkout'
          && environment.rootPath === rootPath
          && environment.status === 'ready');
      if (raced) return raced;
      throw error;
    }
  }
}
