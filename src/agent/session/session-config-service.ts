import { revokeExternalSessionMcpGrant } from '../external/mcp-bridge.js';
/**
 * SessionConfigService — owns the "write side" of per-session agent settings
 * (model override, thinking level, reasoning level, working directory).
 *
 * Previously these lived as four sibling methods on `AgentService`:
 *   - `patchSessionAgentConfig` (96 lines of validation + persistence)
 *   - `applyAutomationWorkingDirectory` (automation working dir update)
 *   - `applyAutomationModelOverride` (automation model update before session creation)
 *   - `clearAutomationWorkingDirectoryOverride` (private helper)
 *   - `clearSessionModelOverride` (private helper)
 *
 * Extracted so `AgentService` no longer mixes "session bag" concerns with
 * "session config write" concerns, and so future additions to the patch API
 * (e.g. new per-session overrides) only touch this file.
 */

import { chooseModelThinking, type ModelThinkingValue } from '@xopcai/gateway-contract';
import { getModelThinking } from '../../providers/model-thinking.js';

import { mkdir } from 'node:fs/promises';

import type { Config } from '../../config/schema.js';
import { ResponseLanguageSchema } from '../../i18n/response-language.js';
import { normalizeWorkingDirectoryInput } from '../../session/index.js';
import type { SessionConfigStore, SessionStore } from '../../session/index.js';
import {
  normalizeThinkLevel,
  normalizeReasoningLevel,
  normalizeVerboseLevel,
} from '../transcript/thinking-types.js';
import type { AgentInstanceGateway } from '../agent-instance-gateway.js';
import type { ModelManager } from '../models/index.js';
import { createLogger } from '../../utils/logger.js';
import { getProjectWorkspacePathForSession } from '../../projects/workspace.js';
import { resolveEffectiveAgentConfigForSession } from '../../config/agent-profile.js';
import {
  getExternalAgentDriver,
  getExternalConversationAgent,
  hasExternalSessionBinding,
} from '../external/index.js';
import {
  ApprovalTierSchema,
  getSessionInteractionPolicy,
  setSessionInteractionPolicy,
  type ApprovalTier,
} from './interaction-policy.js';

const log = createLogger('SessionConfigService');

export interface SessionConfigServiceOptions {
  sessionStore: SessionStore;
  sessionConfigStore: SessionConfigStore;
  modelManager: ModelManager;
  agentManager: AgentInstanceGateway;
  /** Effective config snapshot accessor. */
  getConfig: () => Config | undefined;
}

export interface PatchSessionAgentConfigInput {
  thinkingLevel?: string;
  fixedModel?: boolean;
  configVersion?: number;
  model?: string | null;
  serviceTier?: string | null;
  /** Preferred activity-detail field. `null` clears the session override. */
  activityDetailLevel?: string | null;
  verboseLevel?: string;
  workingDirectory?: string;
  responseLanguage?: string | null;
  userContextMode?: 'enabled' | 'off' | 'temporary';
  interactionMode?: 'default' | 'plan';
  approvalTier?: ApprovalTier;
}

export interface PatchSessionAgentConfigResult {
  ok: boolean;
  error?: string;
  code?: 'CONFIG_CHANGED' | 'INVALID_MODEL' | 'INVALID_THINKING';
}

export class SessionConfigService {
  private readonly opts: SessionConfigServiceOptions;

  constructor(opts: SessionConfigServiceOptions) {
    this.opts = opts;
  }

  /**
   * Apply a partial patch (model / thinking / reasoning / working directory) to
   * a session's persisted config. Returns `{ ok: false, error }` on the first
   * invalid field. Model and thinking are validated together and committed in one write.
   */
  async patch(
    conversationId: string,
    partial: PatchSessionAgentConfigInput,
    options: { updateDefaultTier?: boolean } = {},
  ): Promise<PatchSessionAgentConfigResult> {
    if (partial.approvalTier !== undefined && !ApprovalTierSchema.safeParse(partial.approvalTier).success) {
      return { ok: false, error: 'Invalid approval tier' };
    }
    const configuredThinking = resolveEffectiveAgentConfigForSession(conversationId).config.runtime.thinkingLevel;
    if (configuredThinking && partial.thinkingLevel !== undefined && partial.thinkingLevel !== configuredThinking) {
      return { ok: false, code: 'INVALID_THINKING', error: `This agent uses thinking ${configuredThinking}` };
    }
    if (configuredThinking && (partial.model !== undefined || partial.thinkingLevel !== undefined)) {
      partial = { ...partial, thinkingLevel: configuredThinking };
    }
    if (partial.model !== undefined || partial.thinkingLevel !== undefined || partial.fixedModel) {
      const existing = await this.opts.sessionConfigStore.get(conversationId);
      if (partial.configVersion !== undefined && partial.configVersion !== (existing?.updatedAt ?? 0)) {
        return { ok: false, code: 'CONFIG_CHANGED', error: 'Model configuration changed. Refresh and try again.' };
      }
      const externalAgent = getExternalConversationAgent(conversationId);
      if (externalAgent) {
        if (partial.model === null || partial.model === '') {
          if (partial.fixedModel || existing?.fixedModel) {
            return { ok: false, code: 'INVALID_MODEL', error: 'Select a specific model' };
          }
          await this.opts.sessionConfigStore.update(conversationId, { modelOverride: undefined });
        } else {
          const driver = getExternalAgentDriver(externalAgent.execution.kind);
          const requestedThinking = partial.thinkingLevel === undefined ? undefined : normalizeThinkLevel(partial.thinkingLevel);
          if (partial.thinkingLevel !== undefined && !requestedThinking) {
            return { ok: false, code: 'INVALID_THINKING', error: 'Invalid thinking level' };
          }
          const nextModel = partial.model?.trim()
            || existing?.modelOverride?.trim()
            || externalAgent.execution.model?.trim()
            || driver.defaultModelName;
          const nextThinking = requestedThinking ?? existing?.thinkingLevel ?? 'medium';
          await this.opts.sessionConfigStore.update(conversationId, {
            modelOverride: nextModel,
            thinkingLevel: nextThinking,
            fixedModel: true,
          });
        }
      } else if (partial.model === null || partial.model === '') {
        if (partial.fixedModel || existing?.fixedModel) {
          return { ok: false, code: 'INVALID_MODEL', error: 'Select a specific model' };
        }
        await this.clearModelOverride(conversationId);
      } else {
        const ref = partial.model ?? existing?.modelOverride ?? this.opts.modelManager.getModelForSession(conversationId);
        const model = this.opts.modelManager.findByRef(ref);
        if (!model) return { ok: false, code: 'INVALID_MODEL', error: `Model unavailable: ${ref}` };
        const capabilities = getModelThinking(model);
        const requested = partial.thinkingLevel === undefined ? undefined : normalizeThinkLevel(partial.thinkingLevel);
        if (partial.thinkingLevel !== undefined && (!requested || !capabilities.options.includes(requested as ModelThinkingValue))) {
          return { ok: false, code: 'INVALID_THINKING', error: 'This thinking level is not supported by the selected model' };
        }
        const thinkingLevel = requested ?? chooseModelThinking(capabilities, existing?.thinkingLevel);
        const modelRef = `${model.provider}/${model.id}`;
        const updated = await this.opts.sessionConfigStore.update(conversationId, {
          modelOverride: modelRef,
          thinkingLevel,
          fixedModel: partial.fixedModel ?? existing?.fixedModel ?? false,
        });
        this.opts.modelManager.restoreSessionModel(conversationId, modelRef, updated.fixedModel === true);
        // The next turn hydrates these settings. Never mutate an active agent here.
      }
    }

    const activityDetailLevel = partial.activityDetailLevel;
    if (activityDetailLevel !== undefined) {
      if (activityDetailLevel === null) {
        await this.opts.sessionConfigStore.update(conversationId, { reasoningLevel: undefined });
      } else {
        const normalized = normalizeReasoningLevel(activityDetailLevel);
        if (!normalized) {
          return { ok: false, error: 'Invalid activity detail level' };
        }
        await this.opts.sessionConfigStore.update(conversationId, { reasoningLevel: normalized });
      }
    }

    if (partial.verboseLevel !== undefined) {
      const normalized = normalizeVerboseLevel(partial.verboseLevel);
      if (!normalized) {
        return { ok: false, error: 'Invalid verbose level' };
      }
      await this.opts.sessionConfigStore.update(conversationId, { verboseLevel: normalized });
    }

    if (partial.responseLanguage !== undefined) {
      if (partial.responseLanguage === null) {
        await this.opts.sessionConfigStore.update(conversationId, { responseLanguage: undefined });
      } else {
        const parsed = ResponseLanguageSchema.safeParse(partial.responseLanguage);
        if (!parsed.success) {
          return { ok: false, error: 'Invalid response language' };
        }
        await this.opts.sessionConfigStore.update(conversationId, { responseLanguage: parsed.data });
      }
      this.opts.agentManager.removeAgent(conversationId);
    }

    if (partial.userContextMode !== undefined) {
      if (!['enabled', 'off', 'temporary'].includes(partial.userContextMode)) {
        return { ok: false, error: 'Invalid user context mode' };
      }
      await this.opts.sessionConfigStore.update(conversationId, { userContextMode: partial.userContextMode });
      revokeExternalSessionMcpGrant(conversationId);
    }

    if (partial.serviceTier !== undefined) {
      if (partial.serviceTier === null || partial.serviceTier.trim() === '') {
        await this.opts.sessionConfigStore.update(conversationId, { serviceTierOverride: undefined });
      } else if (typeof partial.serviceTier === 'string' && partial.serviceTier.trim().length <= 64) {
        await this.opts.sessionConfigStore.update(conversationId, { serviceTierOverride: partial.serviceTier.trim() });
      } else {
        return { ok: false, error: 'Invalid service tier' };
      }
    }

    if (partial.interactionMode !== undefined || partial.approvalTier !== undefined) {
      if (partial.interactionMode !== undefined && partial.interactionMode !== 'default' && partial.interactionMode !== 'plan') {
        return { ok: false, error: 'Invalid interaction mode' };
      }
      try {
        const current = getSessionInteractionPolicy(conversationId);
        setSessionInteractionPolicy(conversationId, {
          ...current,
          approvalTier: partial.approvalTier,
          ...(partial.interactionMode !== undefined ? {
            mode: partial.interactionMode,
            access: partial.interactionMode === 'plan' ? 'read-only' : 'configured',
          } : {}),
        }, options);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    if (partial.workingDirectory !== undefined) {
      const cfg = this.opts.getConfig();
      if (!cfg) {
        return { ok: false, error: 'Config not loaded' };
      }
      if (getProjectWorkspacePathForSession(conversationId)) {
        return {
          ok: false,
          error: 'Project sessions use the project workspace and cannot change working directory',
        };
      }
      const result = await this.patchWorkingDirectory(conversationId, partial.workingDirectory);
      if (!result.ok) return result;
    }

    return { ok: true };
  }

  /** Materialize a restored/new chat choice; unavailable identities stay visible for repair. */
  async initializeModelSelection(conversationId: string, modelRef: string, thinkingLevel?: string, configVersion?: number): Promise<PatchSessionAgentConfigResult> {
    const configuredThinking = resolveEffectiveAgentConfigForSession(conversationId).config.runtime.thinkingLevel;
    if (configuredThinking && thinkingLevel !== undefined && thinkingLevel !== configuredThinking) {
      return { ok: false, code: 'INVALID_THINKING', error: `This agent uses thinking ${configuredThinking}` };
    }
    if (configuredThinking) thinkingLevel = configuredThinking;
    const existing = await this.opts.sessionConfigStore.get(conversationId);
    if (configVersion !== undefined && configVersion !== (existing?.updatedAt ?? 0)) {
      return { ok: false, code: 'CONFIG_CHANGED', error: 'Model configuration changed. Refresh and try again.' };
    }
    const externalAgent = getExternalConversationAgent(conversationId);
    if (externalAgent) {
      const driver = getExternalAgentDriver(externalAgent.execution.kind);
      const nextModel = modelRef.trim() || externalAgent.execution.model?.trim() || driver.defaultModelName;
      const nextThinking = normalizeThinkLevel(thinkingLevel) ?? existing?.thinkingLevel ?? 'medium';
      await this.opts.sessionConfigStore.update(conversationId, {
        modelOverride: nextModel,
        fixedModel: true,
        thinkingLevel: nextThinking,
      });
      return { ok: true };
    }
    const model = this.opts.modelManager.findByRef(modelRef);
    if (model) {
      return this.patch(conversationId, {
        model: `${model.provider}/${model.id}`,
        thinkingLevel: chooseModelThinking(getModelThinking(model), thinkingLevel ?? existing?.thinkingLevel),
        fixedModel: true,
        configVersion,
      });
    }
    if (configuredThinking) return { ok: false, code: 'INVALID_MODEL', error: `Select an available model that supports thinking ${configuredThinking}` };
    if (!modelRef.trim() || !modelRef.includes('/')) return { ok: false, code: 'INVALID_MODEL', error: 'Select a specific model' };
    await this.opts.sessionConfigStore.update(conversationId, {
      modelOverride: modelRef, fixedModel: true, thinkingLevel: normalizeThinkLevel(thinkingLevel) ?? existing?.thinkingLevel ?? 'off',
    });
    this.opts.modelManager.restoreSessionModel(conversationId, modelRef, true);
    return { ok: true };
  }

  /**
   * Sync persisted session working directory for an automation run. Runs may
   * change when the automation is edited; an empty/missing input clears the
   * override so the session uses the effective agent default.
   */
  async applyAutomationWorkingDirectory(
    conversationId: string,
    workingDirectory: string | undefined,
  ): Promise<void> {
    const raw = workingDirectory?.trim();
    if (raw) {
      const wdNorm = normalizeWorkingDirectoryInput(raw);
      if (wdNorm.ok === false) {
        log.warn(
          { conversationId, error: wdNorm.error },
          'Automation working directory invalid; using agent default',
        );
        await this.clearAutomationWorkingDirectoryOverride(conversationId);
        return;
      }
      await mkdir(wdNorm.path, { recursive: true });
      await this.opts.sessionConfigStore.update(conversationId, { workingDirectoryOverride: wdNorm.path });
      this.opts.agentManager.setSessionWorkspaceOverride(conversationId, wdNorm.path);
      return;
    }
    await this.clearAutomationWorkingDirectoryOverride(conversationId);
  }

  /**
   * Persist an automation model override before the direct turn creates/hydrates
   * the AgentSession. Unlike the user-facing patch path, this must not call
   * `agentManager.setModelForSession`, because the automation session usually
   * does not exist yet.
   */
  async applyAutomationModelOverride(
    conversationId: string,
    model: string | undefined,
  ): Promise<boolean> {
    const raw = model?.trim();
    const configuredThinking = resolveEffectiveAgentConfigForSession(conversationId).config.runtime.thinkingLevel;
    const selectedModel = raw ? this.opts.modelManager.findByRef(raw) : undefined;
    if (configuredThinking && (!selectedModel || !getModelThinking(selectedModel).options.includes(configuredThinking))) return false;
    if (!raw) {
      await this.clearModelOverride(conversationId);
      return true;
    }
    const ok = await this.opts.modelManager.switchModelForSession(conversationId, raw);
    if (!ok) {
      await this.clearModelOverride(conversationId);
      return false;
    }
    await this.opts.sessionConfigStore.update(conversationId, { modelOverride: raw });
    return true;
  }

  /**
   * Clear the session's model override (back to agent default). Used both by
   * {@link patch} and by `AgentService.resetSessionModelToAgentDefault`.
   */
  async clearModelOverride(conversationId: string): Promise<void> {
    this.opts.modelManager.clearSessionModelOverride(conversationId);
    await this.opts.sessionConfigStore.update(conversationId, { modelOverride: undefined });
    const agent = this.opts.agentManager.getAgent(conversationId);
    if (agent) {
      await this.opts.modelManager.applyModelForSession(agent, conversationId);
    }
  }

  // ── Internal helpers ───────────────────────────────────────────────────

  private async clearAutomationWorkingDirectoryOverride(conversationId: string): Promise<void> {
    const existing = await this.opts.sessionConfigStore.get(conversationId);
    if (existing?.workingDirectoryOverride) {
      const { workingDirectoryOverride: _removed, ...rest } = existing;
      await this.opts.sessionConfigStore.set(conversationId, rest);
    }
    this.opts.agentManager.setSessionWorkspaceOverride(conversationId, null);
  }

  /**
   * Apply the workingDirectory branch of `patch`. Returns the next-step result
   * (`ok: true` to keep going, `ok: false, error` to short-circuit the patch).
   *
   * Working directory has the strictest semantics: once a session has any
   * messages, it cannot move to a different directory — only re-setting the
   * same path is idempotent.
   */
  private async patchWorkingDirectory(
    conversationId: string,
    workingDirectory: string,
  ): Promise<PatchSessionAgentConfigResult> {
    const existing = await this.opts.sessionConfigStore.get(conversationId);
    const existingRaw = existing?.workingDirectoryOverride?.trim();
    const incoming = workingDirectory.trim();

    const priorMessages = await this.opts.sessionStore.load(conversationId);
    const hasActiveExternalSession = hasExternalSessionBinding(conversationId);

    if (priorMessages.length > 0 || hasActiveExternalSession) {
      if (!incoming) {
        return { ok: false, error: 'workingDirectory is empty' };
      }
      if (!existingRaw) {
        return {
          ok: false,
          error: 'Working directory can only be set before the first message in this conversation',
        };
      }
      const prev = normalizeWorkingDirectoryInput(existingRaw);
      const next = normalizeWorkingDirectoryInput(incoming);
      if (prev.ok && next.ok && prev.path === next.path) {
        // idempotent
        return { ok: true };
      }
      return { ok: false, error: 'Working directory is already set for this session' };
    }

    if (!incoming) {
      return { ok: false, error: 'workingDirectory is empty' };
    }
    const wdNorm = normalizeWorkingDirectoryInput(incoming);
    switch (wdNorm.ok) {
      case true: {
        if (existingRaw) {
          const prev = normalizeWorkingDirectoryInput(existingRaw);
          if (prev.ok && prev.path === wdNorm.path) {
            return { ok: true };
          }
        }
        await mkdir(wdNorm.path, { recursive: true });
        await this.opts.sessionConfigStore.update(conversationId, {
          workingDirectoryOverride: wdNorm.path,
        });
        this.opts.agentManager.setSessionWorkspaceOverride(conversationId, wdNorm.path);
        this.opts.agentManager.removeAgent(conversationId);
        return { ok: true };
      }
      case false:
        return { ok: false, error: wdNorm.error };
      default:
        return { ok: false, error: 'Invalid working directory' };
    }
  }
}
