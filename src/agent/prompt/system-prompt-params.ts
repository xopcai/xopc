import type { Config } from '../../config/schema.js';
import { listChannelPlugins } from '../../channels/plugins/registry.js';
import { PACKAGE_VERSION } from '../../package-version.js';
import { isAssistantConversation } from '../../assistant/repository.js';
import { isCronConversationId, isSubagentConversationId, getConversationRouting } from '../../routing/session-key.js';
import type { PromptMode, PromptRole, SilentReplyPromptMode } from './types.js';

export type { RuntimeInfoInput } from './sections/workspace-runtime.js';

export function resolvePromptMode(conversationId?: string): PromptMode {
  if (!conversationId) {
    return 'full';
  }
  if (isSubagentConversationId(conversationId) || isCronConversationId(conversationId)) {
    return 'minimal';
  }
  return 'full';
}

export function resolveRuntimeChannel(conversationId?: string): string | undefined {
  if (!conversationId) {
    return undefined;
  }
  const parsed = getConversationRouting(conversationId);
  return parsed?.source;
}

export function resolveDeliverableChannels(config: Config): string[] {
  const channels = new Set<string>(['webchat', 'cli']);
  const configured = config.channels as Record<string, { enabled?: boolean }> | undefined;
  if (configured) {
    for (const [id, section] of Object.entries(configured)) {
      if (section?.enabled !== false) {
        channels.add(id);
      }
    }
  }
  for (const plugin of listChannelPlugins()) {
    const id = plugin.id;
    const section = configured?.[id];
    if (section?.enabled !== false && section !== undefined) {
      channels.add(id);
    }
  }
  return [...channels].sort();
}

export interface SystemPromptBuildParams {
  workspaceDir: string;
  conversationId?: string;
  promptMode?: PromptMode;
  promptRole: PromptRole;
  toolNames?: string[];
  toolSummaries?: Record<string, string>;
  runtimeInfo?: import('./sections/workspace-runtime.js').RuntimeInfoInput;
  userTimezone?: string;
  channels?: string[];
  includeMemorySection?: boolean;
  ttsSystemHint?: string;
  extraSystemPrompt?: string;
  activeProjectContext?: string;
  silentReplyPromptMode?: SilentReplyPromptMode;
}

export function resolveSystemPromptBuildParams(
  config: Config,
  params: {
    workspaceDir: string;
    conversationId?: string;
    toolNames?: string[];
    toolSummaries?: Record<string, string>;
    userTimezone?: string;
    ttsSystemHint?: string;
    extraSystemPrompt?: string;
    activeProjectContext?: string;
    modelRef?: string;
    agentId?: string;
    thinkingLevel?: string;
    promptMode?: PromptMode;
    silentReplyPromptMode?: SilentReplyPromptMode;
    includeMemorySection?: boolean;
  },
): SystemPromptBuildParams {
  const conversationId = params.conversationId;
  const channel = resolveRuntimeChannel(conversationId);
  return {
    workspaceDir: params.workspaceDir,
    conversationId,
    promptMode: params.promptMode ?? resolvePromptMode(conversationId),
    promptRole: conversationId && isAssistantConversation(conversationId) ? 'personal' : 'executor',
    toolNames: params.toolNames,
    toolSummaries: params.toolSummaries,
    runtimeInfo: {
      version: PACKAGE_VERSION,
      model: params.modelRef,
      channel,
      agentId: params.agentId,
      thinkingLevel: params.thinkingLevel,
    },
    userTimezone: params.userTimezone,
    channels: resolveDeliverableChannels(config),
    includeMemorySection: params.includeMemorySection,
    ttsSystemHint: params.ttsSystemHint,
    extraSystemPrompt: params.extraSystemPrompt,
    activeProjectContext: params.activeProjectContext,
    silentReplyPromptMode: params.silentReplyPromptMode,
  };
}
