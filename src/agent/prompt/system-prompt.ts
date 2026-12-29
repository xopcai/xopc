/**
 * System Prompt Builder — xopc-owned prompt with OpenClaw-style bootstrap injection.
 *
 * Profile Markdown under `agents/<id>/profile/` is injected as Project Context
 * (see `src/agent/bootstrap/`). Runtime owns loading; AGENTS.md instructs agents
 * not to manually reread startup files.
 */

import type { EmbeddedContextFile } from '../bootstrap/types.js';
import { buildAssistantPromptSection, buildAssistantStatusViewPrompt } from '../../assistant/prompts.js';
import { resolveAssistantOwnerId } from '../../assistant/repository.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import type { AgentProfile } from '../../agent-config/index.js';
import type { ResponseLanguage } from '../../i18n/response-language.js';
import { buildActionTrustPrompt, type UserTrustLevel } from '../../user-context/trust-policy.js';
import { PROMPT_CACHE_BOUNDARY, splitPromptCacheBoundary } from './cache-boundary.js';
import {
  buildSafetySection,
  buildToneAndCollaborationSection,
  buildToolCallStyleSection,
  buildWorkContinuitySection,
  buildWorkingPrinciplesSection,
} from './sections/behavior.js';
import {
  buildMemorySection,
  buildSkillsSection,
} from './sections/memory-skills.js';
import {
  buildMessagingSection,
  buildOutputDirectivesSection,
  buildSilentRepliesSection,
  buildTimeSection,
} from './sections/messaging-runtime.js';
import {
  buildProjectContextSection,
  getContextFileBasename,
  sortContextFilesForPrompt,
} from './sections/project-context.js';
import { buildToolingSection, hasSkillsTools } from './sections/tooling.js';
import {
  buildRuntimeSection,
  buildWorkspaceSection,
  type RuntimeInfoInput,
} from './sections/workspace-runtime.js';
import { buildResponseLanguageSection } from './sections/response-language.js';
import { buildAgentIdentitySection } from './sections/agent-identity.js';
import type { PromptMode, PromptRole, SilentReplyPromptMode } from './types.js';

export {
  getContextFileBasename,
  sortContextFilesForPrompt,
} from './sections/project-context.js';

export interface SystemPromptOptions {
  contextFiles?: EmbeddedContextFile[];
  promptMode?: PromptMode;
  promptRole?: PromptRole;
  /** Registered tool names for Tooling section and memory/skills gating. */
  toolNames?: string[];
  toolSummaries?: Record<string, string>;
  includeMemorySection?: boolean;
  userTimezone?: string;
  runtime?: RuntimeInfoInput;
  agentId?: string;
  channels?: string[];
  ttsSystemHint?: string;
  extraSystemPrompt?: string;
  /** Session-scoped dynamic guidance (e.g. agent setup, interaction state) kept out of Group Chat Context. */
  conversationContext?: string;
  /** Dynamic runtime browser capability snapshot (driver, capabilities, constraints). */
  browserRuntimeContext?: string;
  activeProjectContext?: string;
  silentReplyPromptMode?: SilentReplyPromptMode;
  actionTrustLevel?: UserTrustLevel;
  responseLanguage?: ResponseLanguage;
  /** Emit a compact single-task language rule (e.g. for ephemeral subagents). */
  compactResponseLanguage?: boolean;
  userLocale?: string;
  customInstructions?: string;
  agentProfile?: AgentProfile;
}

function joinSections(sections: Array<string | undefined>): string {
  return sections.filter((section): section is string => Boolean(section?.trim())).join('\n\n');
}

/**
 * Build system prompt with bootstrap Project Context integration.
 */
export function buildSystemPrompt(workspaceDir: string, options: SystemPromptOptions = {}): string {
  const {
    contextFiles = [],
    promptMode = 'full',
    promptRole = 'executor',
    toolNames = [],
    toolSummaries,
    includeMemorySection,
    userTimezone,
    runtime,
    agentId,
    channels = [],
    ttsSystemHint,
    extraSystemPrompt,
    conversationContext,
    browserRuntimeContext,
    activeProjectContext,
    silentReplyPromptMode = 'generic',
    actionTrustLevel,
    responseLanguage = 'auto',
    compactResponseLanguage = false,
    userLocale,
    customInstructions,
    agentProfile,
  } = options;

  const isPersonal = promptRole === 'personal';

  if (promptMode === 'none') {
    return joinSections([
      'You are a personal AI assistant running inside xopc.',
      customInstructions?.trim()
        ? `<custom_instructions>\n${customInstructions.trim()}\n</custom_instructions>`
        : undefined,
      isPersonal ? buildAssistantPromptSection(toolNames) : undefined,
      activeProjectContext,
      buildAgentIdentitySection(agentProfile),
      buildResponseLanguageSection(responseLanguage, agentProfile?.language, userLocale, {
        compact: compactResponseLanguage,
      }),
    ]);
  }

  const isMinimal = promptMode === 'minimal';
  const normalizedTools = new Set(toolNames.map((tool) => tool.trim().toLowerCase()).filter(Boolean));
  const effectiveAgentId = agentId ?? runtime?.agentId;

  const orderedContextFiles = sortContextFilesForPrompt(
    contextFiles.filter((file) => file.path.trim().length > 0),
  );
  const hasProfileMemory = orderedContextFiles.some(
    (file) => getContextFileBasename(file.path) === 'memory.md',
  );

  const stableSections: string[] = [
    'You are a personal AI assistant running inside xopc.',
    ...(customInstructions?.trim()
      ? [`<custom_instructions>\n${customInstructions.trim()}\n</custom_instructions>`]
      : []),
    buildToolingSection({
      toolNames,
      currentChannel: runtime?.channel,
      toolSummaries,
      promptRole,
      agentId: effectiveAgentId,
    }),
    ...(normalizedTools.size ? [buildToolCallStyleSection()] : []),
  ];

  if (!isMinimal) {
    stableSections.push(buildWorkingPrinciplesSection(toolNames));
  }

  if (isPersonal) {
    stableSections.push(buildAssistantPromptSection(toolNames));
  }

  stableSections.push(buildSafetySection(isMinimal));

  if (actionTrustLevel) {
    stableSections.push(buildActionTrustPrompt(actionTrustLevel));
  }

  if (effectiveAgentId?.toLowerCase() === 'coder') {
    stableSections.push(buildCoderHarnessSection());
  }

  if (hasSkillsTools(toolNames)) {
    stableSections.push(buildSkillsSection(toolNames));
  }

  if (!isMinimal) {
    stableSections.push(
      buildMemorySection({
        availableTools: normalizedTools,
        hasProfileMemory,
        includeMemorySection,
      }),
      buildToneAndCollaborationSection(isPersonal),
    );
    if (isPersonal && (normalizedTools.has('xopc_use') || normalizedTools.has('automation'))) {
      stableSections.push(buildWorkContinuitySection());
    }
    stableSections.push(buildTimeSection(userTimezone, toolNames));
  }

  stableSections.push(buildWorkspaceSection(workspaceDir));

  if (!isMinimal) {
    stableSections.push(buildOutputDirectivesSection(isMinimal, toolNames));
  }

  stableSections.push(
    buildMessagingSection({
      channels,
      isMinimal,
      hasSendMessage: normalizedTools.has('send_message'),
    }),
  );

  if (!isMinimal && ttsSystemHint?.trim()) {
    stableSections.push(`## Voice (TTS)\n\n${ttsSystemHint.trim()}`);
  }

  stableSections.push(
    joinSections(
      buildProjectContextSection({
        files: orderedContextFiles,
        heading: '## Project Context',
      }),
    ),
  );

  if (!isMinimal) {
    stableSections.push(
      buildSilentRepliesSection({ isMinimal, silentReplyPromptMode, hasSendMessage: normalizedTools.has('send_message') }),
    );
  }

  stableSections.push(
    buildResponseLanguageSection(responseLanguage, agentProfile?.language, userLocale, {
      compact: compactResponseLanguage,
    }),
  );

  const dynamicSections: string[] = [];

  if (extraSystemPrompt?.trim()) {
    const trimmed = extraSystemPrompt.trim();
    const hasOwnHeading = /^#{1,3}\s/.test(trimmed);
    const contextHeader = isMinimal ? '## Subagent Context' : '## Group Chat Context';
    dynamicSections.push(hasOwnHeading && !isMinimal ? trimmed : `${contextHeader}\n\n${trimmed}`);
  }

  if (conversationContext?.trim()) {
    dynamicSections.push(`## Conversation Context\n\n${conversationContext.trim()}`);
  }

  if (browserRuntimeContext?.trim()) {
    dynamicSections.push(browserRuntimeContext.trim());
  }

  if (activeProjectContext?.trim()) {
    dynamicSections.push(activeProjectContext.trim());
  }

  if (isPersonal && !isMinimal && isXopcDatabaseOpen()) {
    const statusView = buildAssistantStatusViewPrompt(resolveAssistantOwnerId(), userTimezone);
    if (statusView) {
      dynamicSections.push(statusView);
    }
  }

  dynamicSections.push(
    buildRuntimeSection(runtime),
    buildAgentIdentitySection(agentProfile) ?? '',
  );

  const stablePrefix = joinSections(stableSections);
  const dynamicSuffix = joinSections(dynamicSections);

  if (!dynamicSuffix.trim()) {
    return `${stablePrefix}\n\n${PROMPT_CACHE_BOUNDARY}`.trim();
  }

  return `${stablePrefix}\n\n${PROMPT_CACHE_BOUNDARY}\n\n${dynamicSuffix}`.trim();
}

function buildCoderHarnessSection(): string {
  return [
    '## Coder Harness',
    '- Inspect relevant repository instructions, files, symbols, tests, and call sites before editing.',
    '- Make the smallest coherent source change that solves the requested behavior.',
    '- Protect user work: do not discard or overwrite unrelated changes.',
    '- After edits, inspect the diff and run the smallest meaningful verification; explain any skipped checks.',
  ].join('\n');
}

/** Split a built prompt at the cache boundary (for tests and provider adapters). */
export function splitBuiltSystemPrompt(text: string) {
  return splitPromptCacheBoundary(text);
}
