/**
 * SessionHydrator — read persisted per-session config and push it into the
 * in-memory runtime (AgentManager + ModelManager).
 *
 * These three operations were three sibling private methods on `AgentService`
 * with subtly different signatures. They are the mirror image of
 * {@link SessionConfigService} — the latter writes user choices into the
 * config store, this hydrator reads them back out before a turn runs.
 *
 *   - `workspace()`  — resolve the execution workspace and apply it to AgentManager
 *   - `model()`      — apply persisted `modelOverride` via ModelManager
 *   - `thinking()`   — resolve effective thinking level (request override >
 *                       per-session override > agent default) and apply
 */

import { mkdir } from 'node:fs/promises';

import type { Config } from '../../config/schema.js';
import { getLocalModelThinkingValue, getModelThinking } from '../../providers/model-thinking.js';
import {
  effectiveWorkspacePathForSession,
  normalizeWorkingDirectoryInput,
  projectWorkspacePath,
  resolveEffectiveThinkingLevel,
  type SessionConfigStore,
} from '../../session/index.js';
import { getProjectForSession } from '../../projects/workspace.js';
import { assertExecutionEnvironmentAvailable } from '../../execution-environments/availability.js';
import { getExecutionEnvironmentForSession } from '../../execution-environments/subject.js';
import type { AgentInstanceGateway } from '../agent-instance-gateway.js';
import { getExternalConversationAgent } from '../external/index.js';
import type { ModelManager } from '../models/index.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('SessionHydrator');

export interface SessionHydratorOptions {
  sessionConfigStore: SessionConfigStore;
  agentManager: AgentInstanceGateway;
  modelManager: ModelManager;
  /** Effective config snapshot accessor (honours runtime overrides). */
  getConfig: () => Config | undefined;
}

export class SessionHydrator {
  private readonly opts: SessionHydratorOptions;

  constructor(opts: SessionHydratorOptions) {
    this.opts = opts;
  }

  /**
   * Load the effective workspace into AgentManager. Managed environment roots
   * must already exist; ordinary project and agent workspaces may be created.
   */
  async workspace(conversationId: string): Promise<void> {
    const cfg = this.opts.getConfig();
    if (!cfg) {
      return;
    }
    const loaded = await this.opts.sessionConfigStore.get(conversationId);
    const project = getProjectForSession(conversationId);
    const environment = getExecutionEnvironmentForSession(conversationId);
    const projectWorkspace = projectWorkspacePath(project);
    if (environment) {
      await assertExecutionEnvironmentAvailable(environment);
      this.opts.agentManager.setSessionWorkspaceOverride(conversationId, environment.rootPath);
    } else if (projectWorkspace) {
      this.opts.agentManager.setSessionWorkspaceOverride(conversationId, projectWorkspace);
    } else if (loaded?.workingDirectoryOverride?.trim()) {
      const wdStored = normalizeWorkingDirectoryInput(loaded.workingDirectoryOverride);
      if (wdStored.ok) {
        this.opts.agentManager.setSessionWorkspaceOverride(conversationId, wdStored.path);
      } else {
        log.warn({ conversationId }, 'Invalid stored workingDirectoryOverride; ignoring');
        this.opts.agentManager.setSessionWorkspaceOverride(conversationId, null);
      }
    } else {
      this.opts.agentManager.setSessionWorkspaceOverride(conversationId, null);
    }
    const effective = effectiveWorkspacePathForSession(cfg, conversationId, loaded, project);
    if (!environment) await mkdir(effective, { recursive: true });
  }

  /** Apply persisted `modelOverride` to ModelManager (clears stale override when none stored or external runtime). */
  async model(conversationId: string): Promise<void> {
    if (getExternalConversationAgent(conversationId)) {
      this.opts.modelManager.clearSessionModelOverride(conversationId);
      return;
    }
    const cfg = await this.opts.sessionConfigStore.get(conversationId);
    if (cfg?.modelOverride) {
      const override = cfg.modelOverride.trim();
      if (override.includes('/') || this.opts.modelManager.findByRef(override)) {
        this.opts.modelManager.restoreSessionModel(conversationId, override, cfg.fixedModel === true);
        return;
      }
    }
    this.opts.modelManager.clearSessionModelOverride(conversationId);
  }

  /**
   * Resolve the effective thinking level (request override > per-session
   * override > agent default) and apply it to the live agent instance.
   */
  async thinking(conversationId: string, requestOverride?: string | null): Promise<void> {
    if (getExternalConversationAgent(conversationId)) {
      return;
    }
    let level = await resolveEffectiveThinkingLevel(
      this.opts.sessionConfigStore,
      conversationId,
      requestOverride,
      undefined,
    );
    const stored = await this.opts.sessionConfigStore.get(conversationId);
    if (stored?.fixedModel) {
      const model = this.opts.modelManager.getResolvedModelForSession(conversationId);
      const localLevel = getLocalModelThinkingValue(model, level);
      if (localLevel !== undefined) {
        level = localLevel;
      } else if (!getModelThinking(model).options.includes(level)) {
        throw new Error(`Thinking level ${level} is not supported by ${model.provider}/${model.id}`);
      }
    }
    this.opts.agentManager.setThinkingLevel(conversationId, level);
  }
}
