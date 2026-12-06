/**
 * System Prompt Builder - Builds the complete system prompt
 *
 * Combines base system prompt with skill prompts and bootstrap Project Context.
 */

import type { Config } from '../../config/schema.js';
import type { AgentProfile } from '../../agent-config/index.js';
import {
  formatHiddenContextsForPrompt,
  getInteractionState,
  getSessionMetadata,
  getUserTrustPolicy,
  isXopcDatabaseOpen,
  listPendingHiddenContexts,
} from '../../storage/sqlite/index.js';
import { getUserProfileSnapshot, getUserTimezone } from '../../user-model/index.js';
import { buildInteractionStatePrompt } from '../../user-context/interaction-state.js';
import { DEFAULT_USER_TRUST_LEVEL } from '../../user-context/trust-policy.js';
import type { EmbeddedContextFile } from '../bootstrap/types.js';
import type { SkillManager } from '../skills/skill-manager.js';
import { buildSystemPrompt as buildBaseSystemPrompt } from './system-prompt.js';
import { resolveSystemPromptBuildParams } from './system-prompt-params.js';
import type { PromptMode, SilentReplyPromptMode } from './types.js';
import type { ProviderSystemPromptContribution } from './contribution.js';
import { resolveResponseLanguageForSession } from './response-language.js';
import { mergeTtsConfigFromAppConfig } from '../../voice/tts/merge-config.js';
import { buildTtsSystemPromptHint } from '../../voice/tts/directives.js';
import { createLogger } from '../../utils/logger.js';
import { resolveDefaultAgentId } from '../agent-scope.js';
import { appendStablePromptSection } from './cache-boundary.js';
import { getConversationalConfigurationGuide } from './conversational-configuration-guide.js';
import { buildProactiveDataAccessGuide } from './proactive-data-access.js';

const log = createLogger('SystemPromptBuilder');

export interface SystemPromptBuildOptions {
  workspaceOverride?: string;
  profileMarkdownPathRoot?: string;
  customInstructions?: string;
  agentProfile?: AgentProfile;
  skillPromptText?: string;
  skillAllowlist?: string[];
  registeredToolNames?: string[];
  toolSummaries?: Record<string, string>;
  conversationId?: string;
  promptMode?: PromptMode;
  modelRef?: string;
  agentId?: string;
  thinkingLevel?: string;
  extraSystemPrompt?: string;
  activeProjectContext?: string;
  silentReplyPromptMode?: SilentReplyPromptMode;
  promptContribution?: ProviderSystemPromptContribution;
}

export interface SystemPromptBuilderConfig {
  workspace: string;
  config: Config;
  skillManager: SkillManager;
}

export class SystemPromptBuilder {
  private workspace: string;
  private config: Config;
  private skillManager: SkillManager;

  constructor(config: SystemPromptBuilderConfig) {
    this.workspace = config.workspace;
    this.config = config.config;
    this.skillManager = config.skillManager;
  }

  build(contextFiles: EmbeddedContextFile[], options: SystemPromptBuildOptions): string {
    const ws = options.workspaceOverride ?? this.workspace;
    const actionTrustLevel = isXopcDatabaseOpen()
      ? getUserTrustPolicy().defaultActionLevel
      : DEFAULT_USER_TRUST_LEVEL;
    const interactionState = isXopcDatabaseOpen() && options.conversationId
      ? getInteractionState(options.conversationId)
      : undefined;
    const interactionPrompt = interactionState ? buildInteractionStatePrompt(interactionState) : '';
    const sessionMeta = options.conversationId && isXopcDatabaseOpen()
      ? getSessionMetadata(options.conversationId)
      : undefined;
    const hiddenContextPrompt = options.conversationId && sessionMeta?.transcriptId
      ? (formatHiddenContextsForPrompt(
          listPendingHiddenContexts(options.conversationId, sessionMeta.transcriptId),
        ) ?? '')
      : '';
    const userTimezone = isXopcDatabaseOpen() ? getUserTimezone() : undefined;
    const userLocale = isXopcDatabaseOpen() ? getUserProfileSnapshot().locale : undefined;

    const ttsMerged = mergeTtsConfigFromAppConfig(this.config.messages?.tts);
    const reg = options.registeredToolNames ?? [];
    const ttsSystemHint = buildTtsSystemPromptHint({
      enabled: ttsMerged.enabled,
      trigger: ttsMerged.trigger,
      maxTextLength: ttsMerged.maxTextLength,
      modelOverrides: ttsMerged.modelOverrides,
      textToSpeechTool: ttsMerged.enabled && reg.includes('text_to_speech'),
    });
    const responseLanguage = resolveResponseLanguageForSession(this.config, options.conversationId);
    const agentSetup = sessionMeta?.customData?.agentSetup === true;

    const configGuide = getConversationalConfigurationGuide(reg);
    const resolved = resolveSystemPromptBuildParams(this.config, {
      workspaceDir: ws,
      conversationId: options.conversationId,
      toolNames: options.registeredToolNames,
      toolSummaries: options.toolSummaries,
      userTimezone,
      ttsSystemHint,
      extraSystemPrompt: [
        options.extraSystemPrompt,
        agentSetup
          ? 'This conversation is for creating a new expert. Treat the user’s description of responsibilities and expected deliverables as requirements. Ask about missing details when needed, and give the expert a short profile description of its responsibilities. Unless the user explicitly asks for a formal or template-heavy style, set the new expert’s style and instructions to sound natural, human-like, and easy to read—plain everyday phrasing rather than stiff bureaucratic prose, scattered bolding, or mandatory bullet walls. Follow Response Language for every question and reply. A language requested for the new Agent configures that Agent only. Keep the current conversation language unless the user asks to switch it.'
          : undefined,
        interactionPrompt,
        hiddenContextPrompt,
      ].filter(Boolean).join('\n\n'),
      activeProjectContext: options.activeProjectContext,
      modelRef: options.modelRef,
      agentId: options.agentId,
      thinkingLevel: options.thinkingLevel,
      promptMode: options.promptMode,
      silentReplyPromptMode: options.silentReplyPromptMode,
      promptContribution: options.promptContribution,
    });

    const basePrompt = buildBaseSystemPrompt(ws, {
      contextFiles,
      promptMode: resolved.promptMode,
      promptRole: resolved.promptRole,
      toolNames: resolved.toolNames,
      toolSummaries: resolved.toolSummaries,
      memoryCitationsMode: resolved.memoryCitationsMode,
      includeMemorySection: resolved.includeMemorySection,
      userTimezone: resolved.userTimezone,
      runtime: resolved.runtimeInfo,
      agentId: options.agentId,
      channels: resolved.channels,
      ttsSystemHint: resolved.ttsSystemHint,
      extraSystemPrompt: resolved.extraSystemPrompt,
      activeProjectContext: resolved.activeProjectContext,
      silentReplyPromptMode: resolved.silentReplyPromptMode,
      promptContribution: resolved.promptContribution,
      includeProblemSolving: resolved.includeProblemSolving,
      includeToneSection: resolved.includeToneSection,
      actionTrustLevel,
      responseLanguage,
      userLocale,
      customInstructions: options.customInstructions,
      agentProfile: options.agentProfile,
    });

    const skillPrompt =
      options.skillPromptText !== undefined
        ? options.skillPromptText
        : this.skillManager.getPromptForSkillAllowlist(
            options.skillAllowlist,
            reg,
          );

    const withConfigGuide =
      resolved.promptMode !== 'none' && configGuide.trim()
        ? appendStablePromptSection(basePrompt, configGuide.trim())
        : basePrompt;

    let defaultAgentId = 'main';
    if (isXopcDatabaseOpen()) {
      try {
        defaultAgentId = resolveDefaultAgentId();
      } catch {
        defaultAgentId = 'main';
      }
    }

    const proactiveGuide = resolved.promptMode === 'full'
      ? buildProactiveDataAccessGuide({
          agentId: options.agentId,
          defaultAgentId,
          promptRole: resolved.promptRole,
          toolNames: reg,
        })
      : '';

    const withProactiveGuide = proactiveGuide.trim()
      ? appendStablePromptSection(withConfigGuide, proactiveGuide.trim())
      : withConfigGuide;

    const fullPrompt = skillPrompt
      ? appendStablePromptSection(withProactiveGuide, skillPrompt)
      : withProactiveGuide;

    log.debug(
      {
        baseLength: basePrompt.length,
        skillLength: skillPrompt?.length || 0,
        totalLength: fullPrompt.length,
        contextFileCount: contextFiles.length,
        promptMode: resolved.promptMode,
        toolCount: resolved.toolNames?.length ?? 0,
      },
      'System prompt built',
    );

    return fullPrompt;
  }

  rebuild(contextFiles: EmbeddedContextFile[], options: SystemPromptBuildOptions): string {
    this.skillManager.reload();
    return this.build(contextFiles, options);
  }

  getSkillPrompt(): string {
    return this.skillManager.getPrompt();
  }

  getBasePrompt(
    contextFiles: EmbeddedContextFile[],
    options?: {
      workspaceOverride?: string;
      profileMarkdownPathRoot?: string;
      registeredToolNames?: string[];
      conversationId?: string;
    },
  ): string {
    const ws = options?.workspaceOverride ?? this.workspace;
    const resolved = resolveSystemPromptBuildParams(this.config, {
      workspaceDir: ws,
      conversationId: options?.conversationId,
      toolNames: options?.registeredToolNames,
      userTimezone: isXopcDatabaseOpen() ? getUserTimezone() : undefined,
    });
    return buildBaseSystemPrompt(ws, {
      contextFiles,
      promptMode: resolved.promptMode,
      promptRole: resolved.promptRole,
      toolNames: resolved.toolNames,
      userTimezone: resolved.userTimezone,
      runtime: resolved.runtimeInfo,
      channels: resolved.channels,
      userLocale: isXopcDatabaseOpen() ? getUserProfileSnapshot().locale : undefined,
    });
  }
}

export function createSystemPromptBuilder(config: SystemPromptBuilderConfig): SystemPromptBuilder {
  return new SystemPromptBuilder(config);
}

export type { SystemPromptBuilderConfig as SystemPromptConfig };
export type { SystemPromptBuilderConfig as SystemPromptBuilderOptions };
