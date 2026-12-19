import {
  Container,
  Loader,
  type LoaderIndicatorOptions,
  ProcessTerminal,
  setKeybindings,
  TuiMainScreen,
  type Component,
  type EditorComponent,
  type OverlayHandle,
  type OverlayOptions,
} from '@earendil-works/pi-tui';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import { maybePrintStarPrompt, recordCompletedConversationTurn } from '../infra/star-prompt.js';
import { createLogger } from '../utils/logger.js';
import { sandboxCommand } from '../agent/sandbox/native-command.js';
import { createCapabilityControls } from './tui-capability-controls.js';
import { attachTuiTerminal } from './tui-terminal.js';
import { createTuiSideChat } from './tui-side-chat.js';
import { readTuiImageFiles } from './tui-image-files.js';
import { SearchableSelectList } from './components/searchable-select-list.js';
import { searchableSelectListTheme } from './theme.js';
import { createTuiControlCommands } from './tui-control-commands.js';
import { TextViewer } from './components/text-viewer.js';
import { ExtensionSelectDialog, ExtensionInputDialog } from './components/extension-dialog.js';
import { collectTuiClarification } from './tui-clarification.js';
import type { ReasoningLevel, ThinkLevel, VerboseLevel } from '../agent/transcript/thinking-types.js';
import { resolveEffectiveAgentProfile } from '../config/agent-profile.js';
import { TuiDraftFileStore } from './backends/embedded-drafts.js';
import { loadConfig } from '../config/index.js';
import { resolveStateDir, resolveXopcDatabasePath } from '../config/paths.js';
import { ensureStarterAgentsInitialized } from '../agent/starter-agents.js';
import { MAX_CHAT_ATTACHMENTS, MAX_WEBCHAT_ATTACHMENT_FILE_BYTES } from '../gateway/chat-limits.js';
import { resolveTuiConversationId, resolveTuiStartupConversationId } from '../routing/resolve-tui-session-key.js';
import { normalizeAgentId } from '../routing/agent-session-key.js';
import {
  type TuiBackend,
  type TuiCompactionResult,
  type TuiComposerHistoryItem,
  type TuiEvent,
  type TuiExportFormat,
  type TuiInboundAttachment,
  type TuiModelChoice,
  type TuiShareRequest,
  type TuiStartupResources,
} from './tui-backend.js';
import {
  acceptChatInputState,
  createEmptyChatInputState,
  findLastEditableChatInput,
  type TuiChatInputState,
} from './tui-chat-input-state.js';
import { EmbeddedBackend } from './backends/embedded-backend.js';
import { GatewayRealtimeBackend } from './backends/gateway-realtime-backend.js';
import {
  clearSeenStreamEvents,
  clearSeenStreamEventsForRun,
  DEFAULT_STREAMING_WATCHDOG_MS,
  dispatchAgentEvent,
} from './tui-agent-events.js';
import { ChatLog } from './components/chat-log.js';
import { CustomEditor } from './components/custom-editor.js';
import { PendingInputPreview } from './components/pending-input-preview.js';
import { TranscriptOverlay } from './components/transcript-overlay.js';
import { TuiBottomBar } from './components/tui-bottom-bar.js';
import { TuiHeader } from './components/tui-header.js';
import { createTuiCommandHandler, getSlashCommands, type SlashCommandDef } from './tui-commands.js';
import {
  formatTuiCompactionResult,
  formatTuiShareResult,
  type TuiExportRequest,
  type TuiImportRequest,
} from './tui-command-formatters.js';
import { createLocalShellRunner } from './tui-local-shell.js';
import { createBackspaceDeduper, drainAndStopTuiSafely, resolveCtrlCAction } from './tui-lifecycle.js';
import {
  openAgentPickerOverlay,
  openProjectTrustOverlay,
  openReviewLauncherOverlay,
  openScopedModelsOverlay,
  openSessionPickerOverlay,
  openSettingsOverlay,
  openTimelineOverlay,
  openTranscriptTreeOverlay,
  openThinkingSelectorOverlay,
  openUserMessageForkOverlay,
} from './tui-picker-overlay.js';
import { openModelPickerOverlay } from './tui-model-picker.js';
import { runTuiOAuthLogin } from './tui-oauth-login.js';
import {
  createEditorSubmitHandler,
  createSubmitBurstCoalescer,
  shouldEnableWindowsGitBashPasteFallback,
} from './tui-submit.js';
import { installTuiStdioFilter } from './tui-stdio-filter.js';
import { withTuiSuspended } from './tui-suspend.js';
import { extensionForImageMimeType, readClipboardImage } from './clipboard-image.js';
import { copyTextToClipboard } from './clipboard-text.js';
import {
  applyThemeById,
  getCustomThemesDir,
  getThemeExports,
  getBashExcludeBorderColor,
  getBashModeBorderColor,
  getThinkingBorderColor,
  initTuiTheme,
  listAvailableThemeIds,
  resolveThemePalette,
} from './theme-manager.js';
import { editorTheme, theme } from './theme.js';
import { loadTuiSettings, saveTuiSettings, type TuiSettings } from './tui-settings.js';
import {
  getTuiNewSessionPreferences,
  rememberTuiAgentModel,
  rememberTuiSessionContext,
  tuiGatewayPreferenceKey,
  tuiInitialAgentConfig,
} from './tui-new-session-preferences.js';
import { resolveFdPath } from './tui-fd-path.js';
import packageJson from '../../package.json' with { type: 'json' };
import { createTuiComposerHistory } from './composer-history.js';
import { createSessionActions } from './tui-session-actions.js';
import { createInitialState, type TuiOptions, type TuiResult, type TuiState } from './tui-types.js';
import { createXopcTuiKeybindingsManager } from './tui-keybindings-file.js';
import { formatTuiStartupText } from './tui-startup-text.js';
import { filterModelsForCycle, loadScopedModelRefs, saveScopedModelRefs } from './tui-scoped-models.js';
import {
  formatBusyResponseHint,
  formatSteerUnavailableHint,
  formatSuspendUnsupportedHint,
} from './tui-runtime-hints.js';
import { loadExtensionsForTuiLocalMode } from './extension-host/load-extensions.js';
import { createTuiExtensionRuntime } from './extension-host/runtime.js';
import { TuiSessionSnapshot } from './tui-session-snapshot.js';
import {
  extensionCustomMessageContentToText,
  extensionCustomMessageToTurnText,
  extensionUserMessageContentToText,
} from './tui-extension-user-message.js';
import type { ExtensionRegistryImpl } from '../extensions/extension-registry-impl.js';
import type {
  ExtensionCustomMessage,
  ExtensionSendMessageOptions,
  ExtensionSendUserMessageOptions,
  ExtensionUserMessageContent,
} from '../extensions/types/core.js';
import type {
  TuiEditorFactory,
  TuiForkOptions,
  TuiNavigateTreeOptions,
  TuiNewSessionOptions,
  TuiReplacedSessionContext,
  TuiReplacementResult,
  TuiSwitchSessionOptions,
} from '../extensions/types/tui.js';
import { getAllProviders, isProviderConfiguredSync } from '../providers/index.js';
import { hasTrustRequiringProjectResources, ProjectTrustStore } from '../project-trust/trust-store.js';
import { transcriptTreeEntryIdToRowNumber } from './tui-transcript-tree.js';
import {
  isActiveRunStreamStale,
  markActiveRunStalled,
  markRunSending,
  markRunRecovering,
  markRunRecoveryComplete,
  resetRunStatus,
} from './tui-run-state.js';
import { formatActiveRunStatus, formatRunDuration } from './tui-run-status-format.js';

export type { TuiOptions, TuiResult };

export {
  createBackspaceDeduper,
  drainAndStopTuiSafely,
  type DrainableTui,
  isIgnorableTuiStopError,
  resolveCtrlCAction,
  stopTuiSafely,
} from './tui-lifecycle.js';

export { withTuiSuspended } from './tui-suspend.js';

const THINK_LEVEL_CYCLE: ThinkLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'adaptive'];

const log = createLogger('TUI');

function nextThinkLevel(current: string | undefined): ThinkLevel {
  const c = (current ?? 'medium').toLowerCase();
  const idx = THINK_LEVEL_CYCLE.indexOf(c as ThinkLevel);
  const mediumIdx = THINK_LEVEL_CYCLE.indexOf('medium');
  const base = idx >= 0 ? idx : mediumIdx >= 0 ? mediumIdx : 0;
  return THINK_LEVEL_CYCLE[(base + 1) % THINK_LEVEL_CYCLE.length]!;
}

const DOUBLE_ESCAPE_WINDOW_MS = 500;

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function exportExtension(format: TuiExportFormat): string {
  if (format === 'json') return 'json';
  if (format === 'markdown') return 'md';
  return 'html';
}

function wrapMarkdownExportAsHtml(markdown: string): string {
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<title>xopc session export</title>',
    '<style>body{font:14px/1.5 system-ui,sans-serif;margin:32px;max-width:960px}pre{white-space:pre-wrap}</style>',
    '</head>',
    '<body>',
    '<pre>',
    escapeHtml(markdown),
    '</pre>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function defaultExportPath(conversationId: string, format: TuiExportFormat): string {
  const safeKey = conversationId.replace(/[^a-z0-9_.-]+/gi, '_').replace(/^_+|_+$/g, '') || 'session';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return resolve(process.cwd(), `xopc-session-${safeKey}-${stamp}.${exportExtension(format)}`);
}

function userDisplayContentForAttachments(
  text: string,
  attachments: readonly TuiInboundAttachment[] | undefined,
): string | unknown[] {
  if (!attachments?.length) return text;
  const blocks: unknown[] = [];
  if (text.trim()) {
    blocks.push({ type: 'text', text });
  }
  for (const att of attachments) {
    if (att.mimeType?.startsWith('image/') || att.type === 'image' || att.type === 'photo') {
      blocks.push({ type: 'image', name: att.name });
      continue;
    }
    blocks.push({ type: 'file', name: att.name });
  }
  return blocks;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_/:@%+=,.-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function formatTuiResumeCommand(opts: TuiOptions, conversationId: string): string {
  const parts = ['xopc', 'tui'];
  if (opts.local === true) {
    parts.push('--local');
  }
  if (opts.url) {
    parts.push('--url', shellQuote(opts.url));
  }
  parts.push('--session', shellQuote(conversationId));
  return parts.join(' ');
}

function isLoopbackGatewayUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

function resolveStartupWorkingDirectory(opts: TuiOptions, isLocalMode: boolean): string | undefined {
  const explicit = opts.workdir?.trim();
  if (explicit) {
    return resolve(explicit);
  }
  if (opts.useStartupCwd === false || opts.session?.trim()) {
    return undefined;
  }
  const gatewayUrl = opts.url ?? 'http://localhost:3120';
  if (isLocalMode || isLoopbackGatewayUrl(gatewayUrl)) {
    return process.cwd();
  }
  return undefined;
}

function isPathSameOrInside(parentDir: string, childDir: string): boolean {
  const rel = relative(resolve(parentDir), resolve(childDir));
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel));
}

function assistantMessagePlainText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const rec = block as { type?: unknown; text?: unknown };
      return rec.type === 'text' && typeof rec.text === 'string' ? rec.text : '';
    })
    .join('');
}

export async function runTui(opts: TuiOptions): Promise<TuiResult> {
  const stdioFilter = installTuiStdioFilter();
  const restoreStdio = () => stdioFilter.restore();

  const isLocalMode = opts.local === true;
  const loadedConfig = loadConfig();
  if (isLocalMode) ensureStarterAgentsInitialized();
  const config = loadedConfig;
  const startup = resolveTuiStartupConversationId({
    sessionOption: opts.session,
    agentOption: opts.agentId,
    cwd: process.cwd(),
  });
  let currentAgentId = startup.agentId;
  const resolveConversationId = (raw?: string) =>
    resolveTuiConversationId({
      raw,
    });
  let tuiSettings = loadTuiSettings();
  const newSessionPreferenceKey = isLocalMode
    ? tuiGatewayPreferenceKey()
    : tuiGatewayPreferenceKey(opts.url ?? 'http://localhost:3120');
  initTuiTheme({ themeId: opts.theme ?? tuiSettings.theme });
  const state = createInitialState(startup.conversationId);
  const generatedStartupConversationId = !opts.session?.trim()
    ? startup.conversationId
    : null;
  const generatedStartupConversationIds = new Set(
    generatedStartupConversationId ? [generatedStartupConversationId] : [],
  );
  const isGeneratedTuiConversationId = (id: string) => generatedStartupConversationIds.has(id);
  const startupWorkingDirectory = resolveStartupWorkingDirectory(opts, isLocalMode);
  const implicitTrustedWorkspace = startupWorkingDirectory ?? (isLocalMode ? process.cwd() : undefined);
  const projectTrustStore = new ProjectTrustStore();
  let projectTrustSessionDecision: boolean | null = null;
  const isCurrentProjectTrusted = () => {
    if (projectTrustSessionDecision !== null) return projectTrustSessionDecision;
    const persisted = projectTrustStore.get(process.cwd());
    if (persisted !== null) return persisted;
    if (!hasTrustRequiringProjectResources(process.cwd())) return true;
    return !!implicitTrustedWorkspace && isPathSameOrInside(implicitTrustedWorkspace, process.cwd());
  };
  const sessionStateDir = resolveStateDir();
  const sessionDatabasePath = resolveXopcDatabasePath();
  const sessionSnapshot = new TuiSessionSnapshot(
    () => state.currentConversationId,
    () => process.cwd(),
    () => state.sessionInfo.displayName,
    () => `${sessionDatabasePath}#session=${encodeURIComponent(state.currentConversationId)}`,
    () => sessionStateDir,
  );
  state.scopedModelRefs = loadScopedModelRefs();
  state.showThinking = tuiSettings.showThinking;
  state.toolsExpanded = tuiSettings.toolsExpanded;
  let pendingImageAttachments: TuiInboundAttachment[] = await readTuiImageFiles(opts.images ?? []);
  const pendingNextTurnCustomMessages: string[] = [];
  let lastRetryMessageText: string | null = null;
  let setExtensionLabel = (_entryId: string, _label: string | undefined): void => {};
  let sendExtensionUserMessage = (
    _content: ExtensionUserMessageContent,
    _options?: ExtensionSendUserMessageOptions,
  ): void => {};
  let appendExtensionEntry = <T = unknown>(_customType: string, _data?: T): void => {};
  let sendExtensionMessage = <T = unknown>(
    _message: ExtensionCustomMessage<T>,
    _options?: ExtensionSendMessageOptions,
  ): void => {};

  let extensionRegistry: ExtensionRegistryImpl | undefined;
  if (isLocalMode) {
    extensionRegistry = await loadExtensionsForTuiLocalMode({
      setLabel: (entryId, label) => setExtensionLabel(entryId, label),
      sendUserMessage: (content, options) => sendExtensionUserMessage(content, options),
      appendEntry: (customType, data) => appendExtensionEntry(customType, data),
      sendMessage: (message, options) => sendExtensionMessage(message, options),
    });
  }

  const client: TuiBackend = isLocalMode
    ? new EmbeddedBackend({
        config,
        extensionRegistry,
        implicitTrustedWorkspace,
        isWorkspaceTrusted: () => projectTrustSessionDecision,
      })
    : new GatewayRealtimeBackend({
        url: opts.url ?? 'http://localhost:3120',
        credential: opts.credential,
      });
  if (startupWorkingDirectory) {
    state.sessionInfo.effectiveWorkspacePath = startupWorkingDirectory;
  }
  let startupWorkingDirectoryApplied = false;
  let startupProjectApplied = false;

  const keybindings = createXopcTuiKeybindingsManager();
  setKeybindings(keybindings);

  let modelChoices: TuiModelChoice[] = [];
  const cycleModelChoices = (): TuiModelChoice[] => filterModelsForCycle(modelChoices, state.scopedModelRefs);

  const refreshCycleModels = () => {
    bottomBar.invalidate();
    tui.requestRender();
  };

  const tui = new TuiMainScreen(new ProcessTerminal());
  tui.setShowHardwareCursor(tuiSettings.showHardwareCursor);
  tui.setClearOnShrink(tuiSettings.clearOnShrink);
  const dedupeBackspace = createBackspaceDeduper();
  tui.addInputListener((data) => {
    const next = dedupeBackspace(data);
    if (next.length === 0) {
      return { consume: true };
    }
    return { data: next };
  });

  const header = new TuiHeader(
    () => ({
      version: packageJson.version ?? 'dev',
      connectionLabel: client.connectionLabel,
      conversationId: state.currentConversationId,
      showHints: tuiSettings.showStartupHints,
    }),
    keybindings,
  );
  let editorMode: 'chat' | 'shell' = 'chat';
  const statusContainer = new Container();
  const bottomBar = new TuiBottomBar(
    () => state,
    () => opts.thinking,
    () => ({
      pendingAttachmentCount: pendingImageAttachments.length,
      editorMode,
    }),
  );
  const pendingInputPreview = new PendingInputPreview(() => state.chatInputState, keybindings);
  const chatLog = new ChatLog(keybindings);
  chatLog.setViewportRowsProvider(() => Math.max(8, tui.terminal.rows - 8));
  let startupResources: TuiStartupResources | undefined;
  let startupCardShown = false;
  chatLog.setShowThinking(state.showThinking);
  chatLog.setToolsExpanded(state.toolsExpanded);
  chatLog.setToolImageOptions({
    showImages: tuiSettings.showImages,
    imageWidthCells: tuiSettings.imageWidthCells,
    cwd: process.cwd(),
  });
  setExtensionLabel = (entryId, label) => {
    sessionSnapshot.setLabel(entryId, label);
    void client
      .setTranscriptLabel(state.currentConversationId, entryId, label)
      .catch((err: unknown) => {
        const errorMessage = err instanceof Error ? err.message : String(err);
        chatLog.addSystem(`Label update failed: ${errorMessage}`);
      })
      .finally(() => {
        updateFooter();
        tui.requestRender();
      });
  };
  appendExtensionEntry = (customType, data) => {
    const normalized = customType.trim();
    if (!normalized) {
      throw new Error('appendEntry requires customType.');
    }
    sessionSnapshot.appendCustomEntry(normalized, data);
    void client
      .appendCustomEntry(state.currentConversationId, normalized, data)
      .catch((err: unknown) => {
        const errorMessage = err instanceof Error ? err.message : String(err);
        chatLog.addSystem(`Custom entry append failed: ${errorMessage}`);
      })
      .finally(() => {
        updateFooter();
        tui.requestRender();
      });
  };
  sendExtensionMessage = (message, options) => {
    const customType = message.customType.trim();
    if (!customType) {
      throw new Error('sendMessage requires customType.');
    }
    const display = message.display ?? true;
    const nextMessage = {
      customType,
      content: message.content,
      display,
      details: message.details,
    };
    sessionSnapshot.appendCustomMessage(nextMessage);
    if (display) {
      chatLog.addCustomMessage({
        customType,
        content: extensionCustomMessageContentToText(message.content),
        rawContent: message.content,
        details: message.details,
        display,
      });
      tui.requestRender();
    }
    const persist = client
      .appendCustomMessage(state.currentConversationId, nextMessage)
      .catch((err: unknown) => {
        const errorMessage = err instanceof Error ? err.message : String(err);
        chatLog.addSystem(`Custom message append failed: ${errorMessage}`);
        throw err;
      })
      .finally(() => {
        updateFooter();
        tui.requestRender();
      });

    const turnText = extensionCustomMessageToTurnText(nextMessage).trim();
    if (!turnText) {
      return;
    }
    void persist
      .then(() => {
        const controlText = `Continue with the extension message "${customType}" above.`;
        if (options?.deliverAs === 'nextTurn') {
          pendingNextTurnCustomMessages.push(controlText);
          chatLog.addSystem(
            theme.dim(`Queued extension message for next turn (${pendingNextTurnCustomMessages.length}).`),
          );
          bottomBar.invalidate();
          tui.requestRender();
          return;
        }
        if (state.activeRunId) {
          if (options?.deliverAs === 'next') {
            void client.submitChatInput({ conversationId: state.currentConversationId, message: controlText, delivery: 'next' })
              .then((result) => {
                if (!result.ok) throw new Error('Session input was rejected');
                chatLog.addSystem(theme.dim('Queued as the next message.'));
                bottomBar.invalidate();
                tui.requestRender();
              })
              .catch((error: unknown) => {
                chatLog.addSystem(`❌ Failed to queue: ${error instanceof Error ? error.message : String(error)}`);
                tui.requestRender();
              });
            return;
          }
          steerMessage(turnText);
          return;
        }
        if (options?.triggerTurn) {
          sendMessage(controlText);
        }
      })
      .catch(() => {});
  };
  const defaultEditor = new CustomEditor(tui, editorTheme, keybindings, {
    paddingX: tuiSettings.editorPaddingX,
    autocompleteMaxVisible: tuiSettings.autocompleteMaxVisible,
  });
  let composerHistoryTexts: string[] = [];
  let editor: EditorComponent = defaultEditor;
  let editorComponentFactory: TuiEditorFactory | undefined;
  const editorContainer = new Container();
  editorContainer.addChild(editor as Component);
  const root = new Container();
  root.addChild(header);
  root.addChild(chatLog);
  root.addChild(statusContainer);
  root.addChild(pendingInputPreview);
  root.addChild(editorContainer);
  root.addChild(bottomBar);
  tui.addChild(root);
  tui.setFocus(editor as Component);

  let isBashMode = false;
  let isBashExcludeContext = false;

  const updateEditorBorderColor = () => {
    if (editorMode === 'shell' || isBashMode) {
      editor.borderColor = isBashExcludeContext ? getBashExcludeBorderColor() : getBashModeBorderColor();
    } else {
      const level = state.sessionInfo.thinkingLevel ?? opts.thinking ?? 'off';
      editor.borderColor = getThinkingBorderColor(level);
    }
    tui.requestRender();
  };

  editor.onChange = (text: string) => {
    scheduleComposerDraftSave();
    const trimmed = text.trimStart();
    const nextExclude = trimmed.startsWith('!!');
    const nextBash = editorMode === 'shell' || trimmed.startsWith('!');
    if (nextBash !== isBashMode || nextExclude !== isBashExcludeContext) {
      isBashMode = nextBash;
      isBashExcludeContext = nextExclude;
      updateEditorBorderColor();
    }
  };

  let composerDrafts: TuiDraftFileStore<{ text: string; attachments: TuiInboundAttachment[] }> | undefined;
  let composerDraftTimer: ReturnType<typeof setTimeout> | undefined;
  const saveComposerDraft = () => {
    if (!composerDrafts) return;
    try {
      const text = editor.getText();
      if (text || pendingImageAttachments.length) composerDrafts.save(state.currentConversationId, { text, attachments: pendingImageAttachments });
      else composerDrafts.remove(state.currentConversationId);
    } catch (error) { chatLog.addSystem(`Draft could not be saved: ${String(error)}`); }
  };
  const scheduleComposerDraftSave = () => {
    clearTimeout(composerDraftTimer);
    composerDraftTimer = setTimeout(saveComposerDraft, 300);
  };
  const restoreComposerDraft = () => {
    if (!composerDrafts || editor.getText() || pendingImageAttachments.length) return;
    try {
      const saved = composerDrafts.read(state.currentConversationId);
      if (saved) { pendingImageAttachments = saved.attachments; editor.setText(saved.text); }
    } catch (error) { chatLog.addSystem(`Draft could not be restored: ${String(error)}`); }
  };

  const copyDefaultEditorAppHandlers = (target: EditorComponent) => {
    const customEditor = target as unknown as {
      actionHandlers?: unknown;
      onEscape?: () => void;
      onCtrlD?: () => void;
      onPasteImage?: () => void;
      onExtensionShortcut?: (data: string) => boolean;
    };
    if (!(customEditor.actionHandlers instanceof Map)) return;
    customEditor.onEscape ??= () => defaultEditor.onEscape?.();
    customEditor.onCtrlD ??= () => defaultEditor.onCtrlD?.();
    customEditor.onPasteImage ??= () => defaultEditor.onPasteImage?.();
    customEditor.onExtensionShortcut ??= (data: string) => defaultEditor.onExtensionShortcut?.(data) ?? false;
    for (const [action, handler] of defaultEditor.actionHandlers) {
      customEditor.actionHandlers.set(action, handler);
    }
  };

  const setEditorExtensionShortcut = () => {
    const customEditor = editor as unknown as {
      onExtensionShortcut?: (data: string) => boolean;
    };
    customEditor.onExtensionShortcut = (data: string) => extensionRuntime.handleShortcut(data);
  };

  const setEditorComponent = (factory: TuiEditorFactory | undefined) => {
    editorComponentFactory = factory;
    const currentText = editor.getText();
    editorContainer.clear();
    if (factory) {
      const nextEditor = factory(tui, editorTheme, keybindings) as EditorComponent;
      nextEditor.onSubmit = defaultEditor.onSubmit;
      nextEditor.onChange = defaultEditor.onChange;
      nextEditor.setText(currentText);
      if (nextEditor.borderColor !== undefined) {
        nextEditor.borderColor = defaultEditor.borderColor;
      }
      nextEditor.setPaddingX?.(tuiSettings.editorPaddingX);
      nextEditor.setAutocompleteMaxVisible?.(tuiSettings.autocompleteMaxVisible);
      nextEditor.setAutocompleteProvider?.(extensionRuntime.autocompleteProvider);
      copyDefaultEditorAppHandlers(nextEditor);
      editor = nextEditor;
      for (const text of composerHistoryTexts.slice().reverse()) editor.addToHistory?.(text);
    } else {
      defaultEditor.setText(currentText);
      editor = defaultEditor;
    }
    editorContainer.addChild(editor as Component);
    setEditorExtensionShortcut();
    tui.setFocus(editor as Component);
    updateEditorBorderColor();
    tui.requestRender();
  };

  let activeEditorSelectorClose: (() => void) | null = null;
  let cancelPendingDialog: (() => void) | undefined;
  let clarificationDeferred = false;

  const closeEditorSelector = (options?: { deferClarification?: boolean }) => {
    if (options?.deferClarification && answeringRequest) {
      clarificationDeferred = true;
    }
    const cancel = cancelPendingDialog;
    cancelPendingDialog = undefined;
    cancel?.();
    const close = activeEditorSelectorClose;
    close?.();
  };

  const openEditorSelector = (component: Component, focus: Component = component) => {
    closeEditorSelector({ deferClarification: true });
    editorContainer.clear();
    editorContainer.addChild(component);
    tui.setFocus(focus);
    tui.requestRender();
    const close = () => {
      if (activeEditorSelectorClose !== close) return;
      activeEditorSelectorClose = null;
      (component as Component & { dispose?: () => void }).dispose?.();
      editorContainer.clear();
      editorContainer.addChild(editor as Component);
      tui.setFocus(editor as Component);
      tui.requestRender();
    };
    activeEditorSelectorClose = close;
    return close;
  };

  const openCommandOverlay = (component: Component, _options?: OverlayOptions): OverlayHandle => {
    let hidden = false;
    let closeCurrent = openEditorSelector(component, component);
    return {
      hide: () => closeCurrent(),
      setHidden: (nextHidden: boolean) => {
        hidden = nextHidden;
        if (nextHidden) {
          closeCurrent();
        } else {
          closeCurrent = openEditorSelector(component, component);
        }
      },
      isHidden: () => hidden,
      focus: () => tui.setFocus(component),
      unfocus: () => tui.setFocus(editor as Component),
      isFocused: () => false,
      getBounds: () => undefined,
    };
  };

  const closeCommandOverlay = () => {
    closeEditorSelector();
  };

  const slashCommands = getSlashCommands(isLocalMode, keybindings);
  const resourceSlashCommands: SlashCommandDef[] = [];
  const skillSlashCommands: SlashCommandDef[] = [];
  const syncResourceSlashCommands = (resources: TuiStartupResources | undefined) => {
    resourceSlashCommands.length = 0;
    skillSlashCommands.length = 0;
    for (const name of resources?.skills ?? []) {
      const skillName = name.trim();
      if (!skillName) continue;
      const command = {
        name: `skill:${skillName}`,
        description: 'Apply skill to the next turn',
      };
      skillSlashCommands.push(command);
      resourceSlashCommands.push(command);
    }

  };
  let extensionWorkingMessage: string | undefined;
  let extensionWorkingVisible = true;
  let extensionWorkingIndicator: LoaderIndicatorOptions | undefined;

  const getAllExtensionThemes = () => {
    const customDir = getCustomThemesDir();
    return listAvailableThemeIds().map((name) => ({
      name,
      path: name === 'auto' || name === 'dark' || name === 'light' ? undefined : join(customDir, `${name}.json`),
    }));
  };

  const getExtensionTheme = (name: string) => {
    const normalized = name.trim().toLowerCase() || 'auto';
    if (!listAvailableThemeIds().includes(normalized)) return undefined;
    const currentTheme = tuiSettings.theme;
    applyThemeById(normalized);
    const resolved = getThemeExports().theme;
    applyThemeById(currentTheme);
    return resolved;
  };

  const setExtensionTheme = (nextTheme: string) => {
    const normalized = nextTheme.trim().toLowerCase() || 'auto';
    if (!listAvailableThemeIds().includes(normalized)) {
      return { success: false, error: `Unknown theme: ${nextTheme}` };
    }
    try {
      resolveThemePalette(normalized);
      tuiSettings = { ...tuiSettings, theme: normalized };
      saveTuiSettings(tuiSettings);
      applyThemeById(normalized);
      updateEditorBorderColor();
      chatLog.invalidate();
      header.invalidate();
      bottomBar.invalidate();
      tui.requestRender();
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const getAvailableProviderCount = () =>
    getAllProviders().filter((provider) => isProviderConfiguredSync(provider)).length;

  const getExtensionSystemPrompt = () =>
    resolveEffectiveAgentProfile(currentAgentId).customInstructions ?? '';

  const waitForTuiIdle = async () => {
    while (
      state.activeRunId != null ||
      state.isCompacting ||
      state.activityStatus === 'sending' ||
      state.activityStatus === 'waiting' ||
      state.activityStatus === 'streaming' ||
      state.activityStatus === 'running' ||
      state.activityStatus === 'compacting'
    ) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    }
  };

  const createReplacementContext = (): TuiReplacedSessionContext => Object.assign(
    extensionRuntime.createContext('xopc-session'),
    {
      sendMessage: async (message: ExtensionCustomMessage, options?: ExtensionSendMessageOptions) => sendExtensionMessage(message, options),
      sendUserMessage: async (content: Parameters<TuiReplacedSessionContext['sendUserMessage']>[0], options?: ExtensionSendUserMessageOptions) => sendExtensionUserMessage(content as ExtensionUserMessageContent, options),
    },
  );

  const runWithReplacementContext = async (
    callback: ((ctx: TuiReplacedSessionContext) => Promise<void>) | undefined,
  ) => {
    if (callback) {
      await callback(createReplacementContext());
    }
  };

  const runExtensionNewSession = async (options?: TuiNewSessionOptions): Promise<TuiReplacementResult> => {
    await abortActive({ clearUi: false });
    await startPreferredNewSession();
    await options?.setup?.(sessionSnapshot.manager());
    await runWithReplacementContext(options?.withSession);
    return { cancelled: false };
  };

  const runExtensionFork = async (entryId: string, options?: TuiForkOptions): Promise<TuiReplacementResult> => {
    const rowNumber = transcriptTreeEntryIdToRowNumber(entryId);
    if (rowNumber == null) {
      throw new Error(`Invalid entry ID for forking: ${entryId}`);
    }
    const throughRow = options?.position === 'before' ? rowNumber - 1 : rowNumber;
    if (throughRow <= 0) {
      throw new Error(`Invalid entry ID for forking: ${entryId}`);
    }
    const sourceConversationId = state.currentConversationId;
    const targetKey = randomUUID();
    await abortActive({ clearUi: false });
    const result = await client.forkSessionAt(sourceConversationId, targetKey, `row-${throughRow}`);
    await setSession(result.conversationId);
    chatLog.addBranchSummary({
      sourceConversationId,
      targetConversationId: result.conversationId,
      rowCount: result.rowCount,
      entryId,
    });
    await runWithReplacementContext(options?.withSession);
    return { cancelled: false };
  };

  const runExtensionNavigateTree = async (
    targetId: string,
    options?: TuiNavigateTreeOptions,
  ): Promise<TuiReplacementResult> => {
    if (options?.label) {
      setExtensionLabel(targetId, options.label);
    }
    return runExtensionFork(targetId, { position: 'at' });
  };

  const runExtensionSwitchSession = async (
    sessionPath: string,
    options?: TuiSwitchSessionOptions,
  ): Promise<TuiReplacementResult> => {
    await abortActive({ clearUi: false });
    await setSession(sessionPath);
    await runWithReplacementContext(options?.withSession);
    return { cancelled: false };
  };

  const extensionRuntime = createTuiExtensionRuntime({
    registry: extensionRegistry,
    tui,
    chatLog,
    header,
    bottomBar,
    getState: () => state,
    baseSlashCommands: slashCommands,
    additionalSlashCommands: resourceSlashCommands,
    keybindings,
    addInputListener: (handler) => tui.addInputListener(handler),
    setTitle: (title) => tui.terminal.setTitle(title),
    pasteToEditor: (text) => editor.handleInput(`\x1b[200~${text}\x1b[201~`),
    setEditorText: (text) => editor.setText(text),
    getEditorText: () => editor.getExpandedText?.() ?? editor.getText(),
    setEditorComponent,
    getEditorComponent: () => editorComponentFactory,
    searchWorkspaceFiles: (conversationId, query, options) =>
      client.searchWorkspaceFiles?.(conversationId, query, options) ?? Promise.resolve([]),
    getThemeObject: () => theme,
    getAllThemes: getAllExtensionThemes,
    getTheme: getExtensionTheme,
    setTheme: setExtensionTheme,
    getToolsExpanded: () => state.toolsExpanded,
    setToolsExpanded: (expanded) => {
      state.toolsExpanded = expanded;
      tuiSettings = { ...tuiSettings, toolsExpanded: expanded };
      saveTuiSettings(tuiSettings);
      chatLog.setToolsExpanded(expanded);
      updateFooter();
      tui.requestRender();
    },
    getAvailableProviderCount,
    getActiveSignal: () => client.getActiveSignal?.(),
    isProjectTrusted: isCurrentProjectTrusted,
    getSessionManager: () => sessionSnapshot.manager(),
    getSystemPrompt: getExtensionSystemPrompt,
    getSystemPromptOptions: () => ({
      cwd: process.cwd(),
      conversationId: state.currentConversationId,
      ...(state.sessionInfo.model
        ? {
            model: {
              ...(state.sessionInfo.modelProvider ? { provider: state.sessionInfo.modelProvider } : {}),
              id: state.sessionInfo.model,
              ref: state.sessionInfo.modelProvider
                ? `${state.sessionInfo.modelProvider}/${state.sessionInfo.model}`
                : state.sessionInfo.model,
              contextWindow: state.sessionInfo.contextWindow ?? null,
            },
          }
        : {}),
    }),
    waitForIdle: waitForTuiIdle,
    newSession: runExtensionNewSession,
    forkSession: runExtensionFork,
    navigateTree: runExtensionNavigateTree,
    switchSession: runExtensionSwitchSession,
    reload: async () => {
      await loadSessionHistory();
      await refreshSessionInfoWithBorder();
    },
    sendUserMessage: async (content, options) =>
      sendExtensionUserMessage(content as ExtensionUserMessageContent, options),
    sendMessage: async (message, options) => sendExtensionMessage(message, options),
    cwd: process.cwd(),
    fdPath: resolveFdPath(),
    openOverlay: openCommandOverlay,
    closeOverlay: closeCommandOverlay,
    onInvalidate: () => {
      updateHeader();
      updateFooter();
      tui.requestRender();
    },
    abortActive: () => abortActive(),
    requestExit: () => requestExit(),
    compactSession: (options) =>
      runCompaction(options?.customInstructions, {
        onComplete: options?.onComplete,
        onError: options?.onError,
      }),
    setModel: (modelRef) => switchCurrentModel(modelRef),
    setThinkingLevel: (level) => setThinkingLevel(level),
    setReasoningLevel: (level) => setReasoningLevel(level),
    setVerboseLevel: (level) => setVerboseLevel(level),
    setWorkingMessage: (message?: string) => {
      extensionWorkingMessage = message?.trim() || undefined;
      renderStatus();
    },
    setWorkingVisible: (visible: boolean) => {
      extensionWorkingVisible = visible;
      renderStatus();
    },
    setWorkingIndicator: (indicator?: LoaderIndicatorOptions) => {
      extensionWorkingIndicator = indicator;
      statusLoader?.setIndicator(indicator);
      renderStatus();
    },
  });

  editor.setAutocompleteProvider?.(extensionRuntime.autocompleteProvider);
  setEditorExtensionShortcut();

  let statusLoader: Loader | null = null;
  let statusStartedAt: number | null = null;
  let lastActivityStatus = '';
  let elapsedTimerId: ReturnType<typeof setInterval> | null = null;
  const busyStates = new Set([
    'sending',
    'waiting',
    'awaiting-input',
    'streaming',
    'reviewing',
    'running',
    'compacting',
    'stalled',
    'recovering',
    'aborting',
  ]);

  const syncTerminalProgress = () => {
    if (!tuiSettings.showTerminalProgress) {
      tui.terminal.setProgress(false);
      return;
    }
    tui.terminal.setProgress(busyStates.has(state.activityStatus));
  };

  let lastStreamActivityAt = Date.now();
  let streamWatchdogId: ReturnType<typeof setInterval> | null = null;

  const touchStreamingActivity = () => {
    lastStreamActivityAt = Date.now();
    if (state.activeRunId && state.runStatus.lastActivityAt == null) {
      state.runStatus = {
        ...state.runStatus,
        runId: state.activeRunId,
        startedAt: state.runStatus.startedAt ?? lastStreamActivityAt,
        lastActivityAt: lastStreamActivityAt,
      };
    }
  };

  const renderStatus = () => {
    const isBusy = busyStates.has(state.activityStatus);
    if (isBusy && extensionWorkingVisible) {
      if (!statusStartedAt || lastActivityStatus !== state.activityStatus) {
        statusStartedAt = Date.now();
      }
      if (!statusLoader) {
        statusContainer.clear();
        statusLoader = new Loader(
          tui,
          (spinner) => theme.accent(spinner),
          (text) => theme.bold(theme.accentSoft(text)),
          '',
          extensionWorkingIndicator,
        );
        statusContainer.addChild(statusLoader);
      }
      const renderLoaderMessage = () => {
        const activeRunStatus = formatActiveRunStatus(state);
        if (activeRunStatus) return activeRunStatus;
        const elapsed = formatRunDuration(Date.now() - statusStartedAt!);
        const message = state.progressMessage ?? extensionWorkingMessage ?? state.activityStatus;
        return `${message} (${elapsed})`;
      };
      statusLoader.setMessage(`xopc • ${renderLoaderMessage()} | ${state.connectionStatus}`);
      if (!elapsedTimerId) {
        elapsedTimerId = setInterval(() => {
          if (statusStartedAt && statusLoader) {
            statusLoader.setMessage(`xopc • ${renderLoaderMessage()} | ${state.connectionStatus}`);
          }
        }, 1000);
      }
    } else {
      if (!isBusy) {
        state.progressMessage = null;
        statusStartedAt = null;
      }
      if (elapsedTimerId) {
        clearInterval(elapsedTimerId);
        elapsedTimerId = null;
      }
      statusLoader?.stop();
      statusLoader = null;
      statusContainer.clear();
    }
    lastActivityStatus = state.activityStatus;
    bottomBar.invalidate();
    syncTerminalProgress();
    tui.requestRender();
  };

  const setActivityStatus = (status: string) => {
    state.activityStatus = status as TuiState['activityStatus'];
    renderStatus();
  };

  const setConnectionStatus = (text: string) => {
    state.connectionStatus = text;
    renderStatus();
  };

  const updateHeader = () => {
    header.invalidate();
    syncTerminalTitle();
  };

  const syncTerminalTitle = () => {
    const shortKey =
      state.currentConversationId.length > 48 ? `${state.currentConversationId.slice(0, 45)}…` : state.currentConversationId;
    tui.terminal.setTitle(`xopc · ${shortKey}`);
  };

  const updateFooter = () => {
    bottomBar.invalidate();
  };

  const refreshModelChoices = async () => {
    try {
      modelChoices = await client.listModels();
    } catch (error) {
      chatLog.addStatus(`Models unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
    bottomBar.invalidate();
    tui.requestRender();
  };

  let finishTui: (() => void) | null = null;
  let exitResult: TuiResult = { exitReason: 'exit' };

  const requestExit = (options?: { showResumeHint?: boolean }) => {
    if (state.exitRequested) return;
    clearTimeout(composerDraftTimer);
    saveComposerDraft();
    state.exitRequested = true;
    if (elapsedTimerId) {
      clearInterval(elapsedTimerId);
      elapsedTimerId = null;
    }
    if (streamWatchdogId) {
      clearInterval(streamWatchdogId);
      streamWatchdogId = null;
    }
    tui.terminal.setProgress(false);
    void (async () => {
      try { await client.stop(); } catch (error) { log.warn({ err: error }, 'TUI backend shutdown failed'); }
      await drainAndStopTuiSafely(tui);
      restoreStdio();
      if (options?.showResumeHint !== false) {
        process.stdout.write(`\nTo resume this session: ${formatTuiResumeCommand(opts, state.currentConversationId)}\n`);
      }
      maybePrintStarPrompt();
      finishTui?.();
      process.exit(0);
    })();
  };

  const sessionActions = createSessionActions({
    client,
    chatLog,
    tui,
    state,
    resolveConversationId,
    updateHeader,
    updateFooter,
    setActivityStatus,
    sessionSnapshot,
    onAgentIdChange: (agentId) => {
      currentAgentId = agentId;
    },
    onSessionInfoChange: () => persistCurrentNewSessionContext(),
  });

  const {
    refreshSessionInfo,
    loadHistory: loadSessionHistory,
    loadHistoryWindow,
    setSession: changeSession,
    abortActive,
    resetCurrentSession,
    clearChatForSessionSwitch,
    sessionVersion,
  } = sessionActions;
  const setSession = async (key: string) => {
    clearTimeout(composerDraftTimer);
    saveComposerDraft();
    pendingImageAttachments = [];
    editor.setText('');
    clearTimeout(composerDraftTimer);
    closeEditorSelector();
    await changeSession(key);
    restoreComposerDraft();
  };

  const persistCurrentNewSessionContext = () => {
    const current = getTuiNewSessionPreferences(tuiSettings, newSessionPreferenceKey);
    const normalizedProjectId = state.sessionInfo.projectId?.trim() || null;
    const currentProjectId = current.lastChatScope.kind === 'project'
      ? current.lastChatScope.projectId
      : null;
    if (current.selectedAgentId === currentAgentId && currentProjectId === normalizedProjectId) {
      return;
    }
    tuiSettings = rememberTuiSessionContext(tuiSettings, newSessionPreferenceKey, {
      agentId: currentAgentId,
      projectId: normalizedProjectId,
    });
    saveTuiSettings(tuiSettings);
  };

  const startPreferredNewSession = async () => {
    const projectId = state.sessionInfo.projectId?.trim() || undefined;
    const targetKey = await client.createConversation(currentAgentId);
    generatedStartupConversationIds.add(targetKey);
    await setSession(targetKey);
    const initialAgentConfig = tuiInitialAgentConfig(
      tuiSettings,
      newSessionPreferenceKey,
      currentAgentId,
    );
    if (initialAgentConfig || projectId) {
      await client.patchSession(state.currentConversationId, {
        ...initialAgentConfig,
        ...(projectId ? { projectId } : {}),
      });
      await refreshSessionInfo();
    }
    persistCurrentNewSessionContext();
  };

  const refreshSessionInfoWithBorder = async () => {
    const conversationId = state.currentConversationId;
    await refreshSessionInfo();
    try {
      const policy = await client.getInteractionPolicy(conversationId);
      if (conversationId === state.currentConversationId) state.sessionInfo.interactionPolicy = policy;
    } catch (error) {
      if (conversationId === state.currentConversationId) chatLog.addStatus(`Mode unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
    updateEditorBorderColor();
  };

  const refreshStartupResources = async () => {
    if (!client.getStartupResources) {
      startupResources = undefined;
      syncResourceSlashCommands(undefined);
      return;
    }
    try {
      startupResources = await client.getStartupResources(state.currentConversationId);
    } catch {
      startupResources = undefined;
    }
    syncResourceSlashCommands(startupResources);
  };

  const showStartupCardOnce = () => {
    if (startupCardShown) return;
    startupCardShown = true;
    // TuiHeader already renders compact startup hints when showStartupHints is enabled.
    if (tuiSettings.showStartupHints) return;
    chatLog.addSystem(
      formatTuiStartupText({
        state,
        isLocal: isLocalMode,
        keybindings,
        resources: startupResources,
        expanded: false,
      }),
    );
  };

  const applyStartupWorkingDirectory = async () => {
    if (startupWorkingDirectoryApplied || !startupWorkingDirectory) return;
    startupWorkingDirectoryApplied = true;
    await client.patchSession(state.currentConversationId, {
      workingDirectory: startupWorkingDirectory,
    });
    state.sessionInfo.effectiveWorkspacePath = startupWorkingDirectory;
    state.sessionInfo.workingDirectoryLocked = true;
  };

  const applyStartupProject = async () => {
    if (startupProjectApplied || !startupWorkingDirectory || opts.useStartupCwd === false || opts.session?.trim())
      return;
    startupProjectApplied = true;
    const result = await client.resolveStartupProject?.({
      workspacePath: startupWorkingDirectory,
      conversationId: state.currentConversationId,
      agentId: currentAgentId,
      autoCreate: true,
    });
    if (!result?.project) return;
    const projectAgentId = result.project.defaultAgentId?.trim()
      ? normalizeAgentId(result.project.defaultAgentId)
      : undefined;
    if (!opts.agentId?.trim() && projectAgentId && projectAgentId !== currentAgentId) {
      const targetConversationId = await client.createConversation(projectAgentId);
      generatedStartupConversationIds.add(targetConversationId);
      await setSession(targetConversationId);
      currentAgentId = projectAgentId;
      await client.patchSession(state.currentConversationId, {
        projectId: result.project.id,
        workingDirectory: startupWorkingDirectory,
      });
      state.sessionInfo.effectiveWorkspacePath = startupWorkingDirectory;
      state.sessionInfo.workingDirectoryLocked = true;
    } else {
      await client.patchSession(state.currentConversationId, {
        projectId: result.project.id,
      });
    }
    const verb = result.created ? 'Created project' : 'Using project';
    chatLog.addStatus(theme.dim(`${verb}: ${result.project.name}`));
  };

  let streamRecoveryPromise: Promise<void> | null = null;
  const recoverActiveRunFromHistory = (reason: string) => {
    if (!state.activeRunId) return Promise.resolve();
    if (streamRecoveryPromise) return streamRecoveryPromise;
    const runId = state.activeRunId;
    markRunRecovering(state, Date.now());
    state.progressMessage = 'Reconnecting output';
    setActivityStatus('recovering');
    streamRecoveryPromise = (async () => {
      try {
        await loadSessionHistory();
        await refreshSessionInfoWithBorder();
        if (state.activeRunId === runId) {
          clearSeenStreamEventsForRun(runId);
          if (client.resumeChat) {
            const resumed = await client.resumeChat({
              conversationId: state.currentConversationId,
              runId,
            });
            if (resumed.ok) {
              state.progressMessage = 'Reconnecting output';
              setActivityStatus('recovering');
            } else {
              markRunRecoveryComplete(state, Date.now());
              state.progressMessage = 'Output stale';
              setActivityStatus('stalled');
              chatLog.addSystem(
                theme.dim(
                  `Output connection is stale. The task may still be running, but xopc could not reattach to live output: ${resumed.reason ?? 'run relay unavailable'}. Press Escape or /abort to stop it.`,
                ),
              );
            }
          } else {
            markRunRecoveryComplete(state, Date.now());
            state.progressMessage = 'Output stale';
            setActivityStatus('stalled');
            chatLog.addSystem(
              theme.dim(
                'Output connection is stale. The task may still be running. Press Escape or /abort to stop it.',
              ),
            );
          }
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        chatLog.addSystem(theme.dim(`Stream recovery failed after ${reason}: ${errorMessage}`));
        if (state.activeRunId === runId) {
          markRunRecoveryComplete(state, Date.now());
          setActivityStatus('stalled');
        }
      } finally {
        streamRecoveryPromise = null;
        updateFooter();
        tui.requestRender();
      }
    })();
    return streamRecoveryPromise;
  };

  const setThinkingLevel = async (level: ThinkLevel) => {
    try {
      await client.patchSession(state.currentConversationId, {
        thinkingLevel: level,
      });
      state.sessionInfo.thinkingLevel = level;
      const currentModelRef = state.sessionInfo.modelProvider && state.sessionInfo.model
        ? `${state.sessionInfo.modelProvider}/${state.sessionInfo.model}`
        : state.sessionInfo.model;
      if (currentModelRef) {
        tuiSettings = rememberTuiAgentModel(
          tuiSettings,
          newSessionPreferenceKey,
          currentAgentId,
          { modelRef: currentModelRef, thinkingLevel: level },
        );
        saveTuiSettings(tuiSettings);
      }
      await refreshSessionInfoWithBorder();
      updateFooter();
      chatLog.addStatus(theme.dim(`Thinking level: ${level}`));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Thinking level change failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };

  const setReasoningLevel = async (level: ReasoningLevel) => {
    try {
      await client.patchSession(state.currentConversationId, {
        activityDetailLevel: level,
      });
      state.sessionInfo.reasoningLevel = level;
      await refreshSessionInfoWithBorder();
      updateFooter();
      chatLog.addStatus(theme.dim(`Reasoning visibility: ${level}`));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Reasoning visibility change failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };

  const setVerboseLevel = async (level: VerboseLevel) => {
    try {
      await client.patchSession(state.currentConversationId, {
        verboseLevel: level,
      });
      state.sessionInfo.verboseLevel = level;
      await refreshSessionInfoWithBorder();
      updateFooter();
      chatLog.addStatus(theme.dim(`Verbose mode: ${level}`));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Verbose mode change failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };

  const copyLastAssistant = async (mode?: string) => {
    let text = chatLog.getLastAssistantText().trim();
    const version = sessionVersion();
    if (mode && mode !== 'code') throw new Error('Usage: /copy [code]');
    if (!text) {
      chatLog.addSystem('No assistant messages to copy yet.');
      tui.requestRender();
      return;
    }
    if (mode === 'code') {
      const blocks = [...text.matchAll(/^```([^\n]*)\n([\s\S]*?)^```\s*$/gm)];
      if (!blocks.length) { chatLog.addStatus('The last answer has no fenced code blocks.'); tui.requestRender(); return; }
      const choices = blocks.map((block, index) => `${index + 1}. ${block[1]?.trim() || 'code'} · ${block[2]?.trim().split('\n')[0]?.slice(0, 80) ?? ''}`);
      const selected = await dialogs.choose('Copy code block', choices);
      if (!selected || version !== sessionVersion()) return;
      text = blocks[choices.indexOf(selected)]![2]!.replace(/\n$/, '');
    }
    try {
      await copyTextToClipboard(text);
      chatLog.addStatus(theme.dim('Copied last assistant message to clipboard'));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Copy failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };

  const renameCurrentSession = async (name: string) => {
    const nextName = name.trim();
    if (!nextName) {
      chatLog.addSystem('Usage: /rename <name>');
      tui.requestRender();
      return;
    }
    try {
      const result = await client.renameSession(state.currentConversationId, nextName);
      if (!result.ok) {
        chatLog.addSystem('Session rename failed.');
        tui.requestRender();
        return;
      }
      state.sessionInfo.displayName = nextName;
      updateFooter();
      updateHeader();
      chatLog.addStatus(theme.dim(`Session name set: ${nextName}`));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Session rename failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };

  const resolveModelChoiceIndex = (): number => {
    const choices = cycleModelChoices();
    if (choices.length === 0) return -1;
    const p = state.sessionInfo.modelProvider;
    const m = state.sessionInfo.model;
    if (p && m) {
      const byParts = choices.findIndex((x) => x.provider === p && x.id === m);
      if (byParts >= 0) return byParts;
    }
    if (m?.includes('/')) {
      const [a, b] = m.split('/', 2);
      const bySlash = choices.findIndex((x) => x.provider === a && x.id === b);
      if (bySlash >= 0) return bySlash;
    }
    return 0;
  };

  const cycleModel = (dir: 'forward' | 'backward') => {
    const choices = cycleModelChoices();
    if (choices.length === 0) {
      void refreshModelChoices().then(() => {
        if (cycleModelChoices().length === 0) {
          chatLog.addSystem('No models available to cycle.');
          tui.requestRender();
          return;
        }
        cycleModel(dir);
      });
      return;
    }
    const idx = resolveModelChoiceIndex();
    const base = idx >= 0 ? idx : 0;
    const delta = dir === 'forward' ? 1 : -1;
    const next = choices[(base + delta + choices.length) % choices.length]!;
    void switchCurrentModel(`${next.provider}/${next.id}`);
  };

  const listCurrentModels = async (): Promise<TuiModelChoice[]> => {
    if (modelChoices.length === 0) {
      await refreshModelChoices();
    }
    return modelChoices;
  };

  const switchCurrentModel = async (modelRef: string) => {
    const trimmed = modelRef.trim();
    if (!trimmed.includes('/')) {
      chatLog.addSystem('Usage: /model <provider/model>');
      tui.requestRender();
      return;
    }
    if (modelChoices.length === 0) {
      await refreshModelChoices();
    }
    const [provider, id] = trimmed.split('/', 2);
    const selected = modelChoices.find((choice) => choice.provider === provider && choice.id === id);
    if (!selected) {
      chatLog.addSystem(`Model not found: ${trimmed}`);
      tui.requestRender();
      return;
    }
    try {
      await client.patchSession(state.currentConversationId, { model: trimmed });
      state.sessionInfo.modelProvider = selected.provider;
      state.sessionInfo.model = selected.id;
      tuiSettings = rememberTuiAgentModel(
        tuiSettings,
        newSessionPreferenceKey,
        currentAgentId,
        {
          modelRef: trimmed,
          ...(state.sessionInfo.thinkingLevel
            ? { thinkingLevel: state.sessionInfo.thinkingLevel }
            : {}),
        },
      );
      saveTuiSettings(tuiSettings);
      if (selected.contextWindow != null) {
        state.sessionInfo.contextWindow = selected.contextWindow;
      }
      await refreshSessionInfoWithBorder();
      updateFooter();
      updateHeader();
      chatLog.addStatus(theme.dim(`Model: ${trimmed}`));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Model switch failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };

  const exportCurrentSession = async (request: TuiExportRequest) => {
    const outputPath = request.outputPath
      ? isAbsolute(request.outputPath)
        ? request.outputPath
        : resolve(process.cwd(), request.outputPath)
      : defaultExportPath(state.currentConversationId, request.format);
    try {
      const backendFormat = request.format === 'json' ? 'json' : 'markdown';
      const raw = await client.exportSession(state.currentConversationId, backendFormat);
      const content = request.format === 'html' ? wrapMarkdownExportAsHtml(raw) : raw;
      mkdirSync(dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, content, 'utf8');
      chatLog.addStatus(theme.dim(`Exported ${request.format} session to: ${outputPath}`));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Export failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };

  const importSessionExport = async (request: TuiImportRequest) => {
    const rawPath = request.inputPath?.trim();
    if (!rawPath) {
      chatLog.addSystem('Usage: /import <path.json> [target-session]');
      tui.requestRender();
      return;
    }
    const inputPath = isAbsolute(rawPath) ? rawPath : resolve(process.cwd(), rawPath);
    const targetRaw = request.targetKey?.trim() || randomUUID();
    const targetKey = resolveConversationId(targetRaw);
    try {
      const content = readFileSync(inputPath, 'utf8');
      const result = await client.importSession(targetKey, content);
      await setSession(result.conversationId);
      chatLog.addStatus(theme.dim(`Imported ${result.rowCount} transcript rows from: ${inputPath}`));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Import failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };

  const createShareLink = async (request: TuiShareRequest) => {
    try {
      chatLog.addStatus(theme.dim(`Creating share for: ${request.path}`));
      tui.requestRender();
      const result = await client.createShare(state.currentConversationId, request, {
        agentId: currentAgentId,
      });
      chatLog.addSystem(formatTuiShareResult(result));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Share failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };


  const forkCurrentSession = async (rawKey?: string) => {
    const targetRaw = rawKey?.trim() || randomUUID();
    const targetKey = resolveConversationId(targetRaw);
    if (targetKey === state.currentConversationId) {
      chatLog.addSystem('Fork target must be different from the current session.');
      tui.requestRender();
      return;
    }
    const sourceConversationId = state.currentConversationId;
    try {
      await abortActive({ clearUi: false });
      const result = await client.forkSession(sourceConversationId, targetKey);
      await setSession(result.conversationId);
      chatLog.addBranchSummary({
        sourceConversationId,
        targetConversationId: result.conversationId,
        rowCount: result.rowCount,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      chatLog.addSystem(`Fork failed: ${errorMessage}`);
    } finally {
      tui.requestRender();
    }
  };

  const handleCtrlZ = () => {
    if (process.platform === 'win32') {
      chatLog.addSystem(formatSuspendUnsupportedHint(keybindings));
      tui.requestRender();
      return;
    }
    const suspendKeepAlive = setInterval(() => {}, 2 ** 30);
    const ignoreSigint = () => {};
    process.on('SIGINT', ignoreSigint);
    process.once('SIGCONT', () => {
      clearInterval(suspendKeepAlive);
      process.removeListener('SIGINT', ignoreSigint);
      tui.start();
      tui.setFocus(editor);
      tui.requestRender(true);
    });
    try {
      tui.stop();
      process.kill(0, 'SIGTSTP');
    } catch {
      clearInterval(suspendKeepAlive);
      process.removeListener('SIGINT', ignoreSigint);
    }
  };

  const openExternalEditor = () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-tui-edit-'));
    const filePath = join(dir, 'message.md');
    writeFileSync(filePath, editor.getExpandedText?.() ?? editor.getText(), 'utf8');
    const editorBin = process.env.EDITOR || process.env.VISUAL || 'vi';
    void (async () => {
      stdioFilter.pause();
      try {
        await withTuiSuspended(tui, async () => {
          spawnSync(editorBin, [filePath], { stdio: 'inherit' });
        });
        try {
          const next = readFileSync(filePath, 'utf8');
          editor.setText(next.replace(/\r\n/g, '\n'));
        } catch {
          // ignore
        }
      } finally {
        stdioFilter.resume();
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
      tui.setFocus(editor);
      tui.requestRender(true);
    })();
  };

  const isAgentBusy = () => state.activeRunId != null || state.isCompacting || busyStates.has(state.activityStatus);

  let editingQueuedInput: { id: string; version: number } | undefined;

  const applyChatInputState = (incoming: TuiChatInputState) => {
    if (incoming.conversationId !== state.currentConversationId) return;
    const next = acceptChatInputState(state.chatInputState, incoming);
    if (next === state.chatInputState) return;
    state.chatInputState = next;
    if (editingQueuedInput) {
      const edited = next.inputs.find((input) => input.id === editingQueuedInput?.id);
      if (!edited || edited.version !== editingQueuedInput.version) editingQueuedInput = undefined;
    }
    pendingInputPreview.invalidate();
    bottomBar.invalidate();
    tui.requestRender();
  };

  const sendSteeringToActiveRun = (text: string) => {
    touchStreamingActivity();
    tui.requestRender();
    void client
      .submitChatInput({ conversationId: state.currentConversationId, message: text, delivery: 'steer' })
      .then(({ ok, state: inputState }) => {
        if (!ok) {
          if (!editor.getText().trim()) editor.setText(text);
          chatLog.addSystem(theme.dim(formatSteerUnavailableHint(keybindings)));
        } else {
          if (inputState) applyChatInputState(inputState);
          else void refreshChatInputState();
        }
        tui.requestRender();
      })
      .catch((error: unknown) => {
        if (!editor.getText().trim()) editor.setText(text);
        const errorMessage = error instanceof Error ? error.message : String(error);
        chatLog.addSystem(theme.dim(`Steer failed: ${errorMessage}`));
        tui.requestRender();
      });
  };

  const steerMessage = (text: string) => {
    if (!state.activeRunId) {
      sendMessage(text);
      return;
    }
    sendSteeringToActiveRun(text);
  };

  const sendMessage = (text: string) => {
    chatLog.jumpToLatest();
    if (state.activeRunId && pendingImageAttachments.length > 0) {
      chatLog.addSystem(
        theme.dim('Image attachments cannot be steered into an active run. Wait for this reply to finish, then send.'),
      );
      tui.requestRender();
      return;
    }
    const pendingCustomText = pendingNextTurnCustomMessages.splice(0).join('\n\n').trim();
    const messageText = [text, pendingCustomText].filter(Boolean).join('\n\n');
    const attachments = pendingImageAttachments;
    pendingImageAttachments = [];
    if (state.isCompacting) {
      state.compactionQueue.push(messageText);
      if (attachments.length > 0) {
        pendingImageAttachments.unshift(...attachments);
      }
      chatLog.addSystem(
        theme.dim(`Queued during compaction (${state.compactionQueue.length}). Sends when compact finishes.`),
      );
      bottomBar.invalidate();
      tui.requestRender();
      return;
    }

    if (state.activeRunId) {
      chatLog.addSystem(formatBusyResponseHint(keybindings));
      if (pendingCustomText) {
        pendingNextTurnCustomMessages.unshift(pendingCustomText);
      }
      if (attachments.length > 0) {
        pendingImageAttachments.unshift(...attachments);
      }
      tui.requestRender();
      return;
    }

    chatLog.addUser(userDisplayContentForAttachments(text, attachments));
    sessionSnapshot.appendMessage('user', messageText);
    lastRetryMessageText = messageText;
    markRunSending(state);
    setActivityStatus('sending');
    touchStreamingActivity();
    tui.requestRender();

    void client
      .sendChat({
        conversationId: state.currentConversationId,
        message: messageText,
        attachments: attachments.length > 0 ? attachments : undefined,
        thinking: opts.thinking,
      })
      .catch((error: unknown) => {
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (attachments.length > 0) {
          pendingImageAttachments.unshift(...attachments);
          updateFooter();
        }
        chatLog.addSystem(`❌ Failed to send: ${errorMessage}`);
        resetRunStatus(state);
        setActivityStatus('idle');
        tui.requestRender();
      });
  };

  sendExtensionUserMessage = (content, options) => {
    const text = extensionUserMessageContentToText(content).trim();
    if (!text) {
      throw new Error('sendUserMessage requires text content.');
    }
    if (!state.activeRunId) {
      sendMessage(text);
      return;
    }
    if (options?.deliverAs === 'steer') {
      steerMessage(text);
      return;
    }
    if (options?.deliverAs === 'next') {
      void client.submitChatInput({ conversationId: state.currentConversationId, message: text, delivery: 'next' })
        .then((result) => {
          if (!result.ok) throw new Error('Session input was rejected');
          chatLog.addSystem(theme.dim('Queued as the next message.'));
          bottomBar.invalidate();
          tui.requestRender();
        })
        .catch((error: unknown) => {
          chatLog.addSystem(`❌ Failed to queue: ${error instanceof Error ? error.message : String(error)}`);
          tui.requestRender();
        });
      return;
    }
    throw new Error('Agent is busy. Use deliverAs: "steer" or "next".');
  };

  const runCompaction = async (
    instructions?: string,
    callbacks?: {
      onComplete?: (result: TuiCompactionResult) => void;
      onError?: (error: Error) => void;
    },
  ): Promise<TuiCompactionResult | undefined> => {
    if (state.isCompacting) return undefined;
    state.isCompacting = true;
    setActivityStatus('compacting');
    chatLog.addSystem(
      theme.dim(instructions ? `Compacting session with instructions: ${instructions}` : 'Compacting session…'),
    );
    tui.requestRender();
    try {
      const result = await client.compactSession(state.currentConversationId, {
        force: true,
        instructions,
      });
      if (result.compacted) {
        clearSeenStreamEvents();
        state.historyLoaded = false;
        await loadSessionHistory();
        chatLog.addCompactionSummary(result);
      } else {
        chatLog.addSystem(formatTuiCompactionResult(result));
      }
      callbacks?.onComplete?.(result);
      return result;
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      chatLog.addSystem(`❌ Compaction failed: ${errorMessage}`);
      callbacks?.onError?.(error instanceof Error ? error : new Error(errorMessage));
      return undefined;
    } finally {
      state.isCompacting = false;
      setActivityStatus('idle');
      await refreshSessionInfoWithBorder();
      const queued = state.compactionQueue.shift();
      if (queued && !state.activeRunId) {
        sendMessage(queued);
      }
      updateFooter();
      tui.requestRender();
    }
  };

  const applyTuiSettings = (settings: TuiSettings) => {
    tuiSettings = { ...settings };
    saveTuiSettings(tuiSettings);
    state.showThinking = tuiSettings.showThinking;
    state.toolsExpanded = tuiSettings.toolsExpanded;
    chatLog.setShowThinking(tuiSettings.showThinking);
    chatLog.setToolsExpanded(tuiSettings.toolsExpanded);
    chatLog.setToolImageOptions({
      showImages: tuiSettings.showImages,
      imageWidthCells: tuiSettings.imageWidthCells,
      cwd: process.cwd(),
    });
    tui.setShowHardwareCursor(tuiSettings.showHardwareCursor);
    tui.setClearOnShrink(tuiSettings.clearOnShrink);
    defaultEditor.setPaddingX(tuiSettings.editorPaddingX);
    defaultEditor.setAutocompleteMaxVisible(tuiSettings.autocompleteMaxVisible);
    if (editor !== defaultEditor) {
      editor.setPaddingX?.(tuiSettings.editorPaddingX);
      editor.setAutocompleteMaxVisible?.(tuiSettings.autocompleteMaxVisible);
    }
    applyThemeById(tuiSettings.theme);
    header.invalidate();
    updateEditorBorderColor();
    syncTerminalProgress();
    bottomBar.invalidate();
    tui.requestRender();
  };

  const previewTheme = (themeId: string) => {
    applyThemeById(themeId);
    updateEditorBorderColor();
    tui.requestRender();
  };

  const reloadTuiRuntime = async () => {
    if (state.activeRunId) {
      throw new Error('Wait for the current response to finish before reloading.');
    }
    if (state.isCompacting) {
      throw new Error('Wait for compaction to finish before reloading.');
    }
    keybindings.reload();
    setKeybindings(keybindings);
    applyTuiSettings(loadTuiSettings());
    extensionRuntime.dispose();
    await extensionRuntime.activate();
    editor.setAutocompleteProvider?.(extensionRuntime.autocompleteProvider);
    setEditorExtensionShortcut();
    updateHeader();
    updateFooter();
    tui.requestRender();
  };

  const uiOverlays = {
    openModelPicker: (_initialSearch?: string) => {},
    openAgentPicker: () => {},
    openReviewLauncher: () => {},
    openSessionPicker: () => {},
    openTimeline: (_initialSearch?: string) => {},
    openTranscriptTree: () => {},
    openUserMessageFork: () => {},
    openScopedModels: () => {},
    openThinkingSelector: () => {},
    openSettings: () => {},
    openProjectTrust: () => {},
    reloadKeybindings: () => reloadTuiRuntime(),
  };

  const recoverCurrentStream = async () => {
    if (state.activeRunId) {
      await recoverActiveRunFromHistory('manual recover');
      return;
    }
    await loadSessionHistory({ merge: true });
    await refreshSessionInfoWithBorder();
    chatLog.addSystem(theme.dim('Reloaded persisted history; no active run to recover.'));
    tui.requestRender();
  };

  const retryLastMessage = async () => {
    const interrupted = state.chatInputState.inputs.find(input => input.status === 'interrupted');
    const message = interrupted?.content.trim() || lastRetryMessageText?.trim();
    if (!message) {
      chatLog.addSystem('No previous user message to retry.');
      return;
    }
    if (interrupted) {
      if (pendingImageAttachments.length || pendingNextTurnCustomMessages.length) {
        chatLog.addSystem('Send or clear the current attachments and context before retrying an interrupted input.');
        return;
      }
      pendingImageAttachments = (interrupted.attachments ?? []) as TuiInboundAttachment[];
    }
    if (state.activeRunId) {
      await abortActive({ clearUi: false });
    }
    sendMessage(message);
  };

  const switchAgentSession = async (conversationId: string, agentId: string) => {
    const previousWorkspace = state.sessionInfo.effectiveWorkspacePath?.trim();
    await client.createConversation(agentId, conversationId);
    generatedStartupConversationIds.add(conversationId);
    await setSession(conversationId);
    await refreshStartupResources();
    if (previousWorkspace && state.sessionInfo.workingDirectoryLocked !== true) {
      try {
        await client.patchSession(state.currentConversationId, {
          workingDirectory: previousWorkspace,
        });
        state.sessionInfo.effectiveWorkspacePath = previousWorkspace;
        state.sessionInfo.workingDirectoryLocked = true;
        await refreshSessionInfoWithBorder();
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        chatLog.addSystem(`Switched agent, but workspace was not copied: ${errorMessage}`);
      }
    }
    currentAgentId = agentId;
    updateHeader();
    updateFooter();
  };

  const dialogs = {
    choose: (title: string, options: string[]): Promise<string | undefined> => new Promise((resolveChoice) => {
      const finish = (value?: string) => {
        cancelPendingDialog = undefined;
        closeCommandOverlay();
        resolveChoice(value);
      };
      openCommandOverlay(new ExtensionSelectDialog(title, options, { onSelect: finish, onCancel: () => finish() }, keybindings));
      cancelPendingDialog = () => finish();
      tui.requestRender();
    }),
    input: (title: string): Promise<string | undefined> => new Promise((resolveInput) => {
      const finish = (value?: string) => {
        cancelPendingDialog = undefined;
        closeCommandOverlay();
        resolveInput(value);
      };
      openCommandOverlay(new ExtensionInputDialog(title, undefined, { onSubmit: finish, onCancel: () => finish() }, keybindings));
      cancelPendingDialog = () => finish();
      tui.requestRender();
    }),
  };
  let answeringRequest: string | undefined;
  const showPendingClarification = async () => {
    const conversationId = state.currentConversationId;
    try {
      const request = await client.getClarification(conversationId);
      if (!request || conversationId !== state.currentConversationId || answeringRequest === request.id) return;
      answeringRequest = request.id;
      clarificationDeferred = false;
      state.progressMessage = request.kind === 'approval' ? 'Waiting for approval' : 'Waiting for your answer';
      if (state.activeRunId) setActivityStatus('awaiting-input');
      try {
        const command = await collectTuiClarification(request, dialogs);
        if (conversationId !== state.currentConversationId) return;
        if (command.action === 'cancel' && clarificationDeferred) {
          chatLog.addStatus(theme.dim('Pending prompt deferred. Use /answer to reopen it.'));
          return;
        }
        await client.submitClarification(conversationId, request.id, command);
        chatLog.addStatus(command.action === 'cancel' ? 'Question cancelled.' : 'Response submitted.');
      } finally {
        if (answeringRequest === request.id) answeringRequest = undefined;
        clarificationDeferred = false;
        if (conversationId === state.currentConversationId) {
          state.progressMessage = null;
          if (state.activeRunId && state.activityStatus === 'awaiting-input') {
            setActivityStatus('running');
          }
        }
      }
    } catch (error) {
      if (conversationId === state.currentConversationId) chatLog.addSystem(`Question response failed: ${error instanceof Error ? error.message : String(error)}. Use /answer to retry.`);
    } finally { tui.requestRender(); }
  };

  const executeControlCommand = createTuiControlCommands({
    client, state, sessionVersion, choose: dialogs.choose, input: dialogs.input,
    showText: (title, text, load) => {
      openCommandOverlay(new TextViewer(title, text, { rows: () => tui.terminal.rows,
        close: closeCommandOverlay, render: () => tui.requestRender(), keybindings, load }));
      tui.requestRender();
    },
    refresh: () => { updateFooter(); tui.requestRender(); },
  });

  const runSideQuery = createTuiSideChat({
    client, conversationId: () => state.currentConversationId, sessionVersion, input: dialogs.input,
    notice: (message) => { chatLog.addStatus(message); tui.requestRender(); },
    stream: (read, cancel) => {
      openCommandOverlay(new TextViewer('Side chat · Escape cancels', read(), { rows: () => tui.terminal.rows, close: closeCommandOverlay, render: () => tui.requestRender(), keybindings, load: async () => read(), onDispose: cancel, intervalMs: 100 }));
      tui.requestRender();
    },
    show: (answer, followUp) => {
      openCommandOverlay(new TextViewer('Side chat', answer, { rows: () => tui.terminal.rows,
        close: closeCommandOverlay, render: () => tui.requestRender(), keybindings, reply: followUp }));
      tui.requestRender();
    },
  });

  const capabilityControls = createCapabilityControls({ client, conversationId: () => state.currentConversationId, sessionVersion, ...dialogs,
    show: (title, content) => { openCommandOverlay(new TextViewer(title, content, { rows: () => tui.terminal.rows, close: closeCommandOverlay, render: () => tui.requestRender(), keybindings })); tui.requestRender(); } });

  const runControlCommand = async (name: string, args: string): Promise<string | undefined> => {
    const version = sessionVersion();
    if (name === 'mcp' || name === 'plugins') { await capabilityControls(name, args); return; }
    if (name === 'cd') {
      if (!args.trim()) throw new Error('Usage: /cd <workspace-path-on-execution-host>');
      if (state.activeRunId) throw new Error('Stop the run before changing workspaces.');
      await client.patchSession(state.currentConversationId, { workingDirectory: args.trim() });
      if (version === sessionVersion()) await refreshSessionInfoWithBorder();
      return;
    }
    if (name === 'worktree') {
      const [action, ...rest] = args.trim().split(/\s+/); const id = rest.join(' ');
      const command = action === 'create' ? { action: 'worktree.create' as const, baseRef: id || 'HEAD' }
        : action === 'use' ? { action: 'worktree.use' as const, id }
        : action === 'remove' ? { action: 'worktree.remove' as const, id } : { action: 'worktree.list' as const };
      if (action && !['create', 'use', 'remove', 'list'].includes(action)) throw new Error('Usage: /worktree [list|create [base]|use <id>|remove <id>]');
      if (command.action !== 'worktree.list' && await dialogs.choose(`Apply ${command.action}?`, ['Cancel', 'Confirm']) !== 'Confirm') return;
      if (version !== sessionVersion()) return;
      const result = await client.manageCapability(state.currentConversationId, command);
      if (version !== sessionVersion()) return;
      await refreshSessionInfoWithBorder();
      openCommandOverlay(new TextViewer('Worktrees', JSON.stringify(result, null, 2), { rows: () => tui.terminal.rows, close: closeCommandOverlay, render: () => tui.requestRender(), keybindings })); tui.requestRender();
      return;
    }
    if (name === 'terminal') {
      if (!args.trim()) throw new Error('Usage: /terminal <job-id>');
      stdioFilter.pause();
      try { await withTuiSuspended(tui, () => attachTuiTerminal(client, state.currentConversationId, args.trim())); }
      finally { stdioFilter.resume(); }
      return;
    }
    if (name === 'raw') {
      if (args) throw new Error('Usage: /raw');
      const raw = await client.exportSession(state.currentConversationId, 'json');
      if (version !== sessionVersion()) return;
      openCommandOverlay(new TextViewer('Persisted transcript · JSON', raw, { rows: () => tui.terminal.rows,
        close: closeCommandOverlay, render: () => tui.requestRender(), keybindings }));
      tui.requestRender();
      return;
    }
    if (name === 'search') {
      const query = args.trim() || await dialogs.input('Search this conversation');
      if (!query || version !== sessionVersion()) return;
      const matches = await client.searchHistory(state.currentConversationId, query);
      if (version !== sessionVersion()) return;
      if (!matches.length) return 'No transcript matches.';
      const labels = matches.map(match => `Row ${match.rowNumber} [${match.role}] ${match.preview}`);
      const selected = await dialogs.choose('Transcript matches', labels);
      const match = matches[labels.indexOf(selected ?? '')];
      if (match && version === sessionVersion()) await loadHistoryWindow({ rowNumber: match.rowNumber, before: 20, after: 40 });
      return;
    }
    if (name === 'archived') {
      const items = await client.listSessions({ archived: true });
      if (version !== sessionVersion()) return;
      const labels = items.map(item => `${item.displayName ?? item.key} · ${item.key}`);
      const selected = await dialogs.choose('Archived conversations', labels);
      const item = items[labels.indexOf(selected ?? '')];
      if (!item || version !== sessionVersion()) return;
      const action = await dialogs.choose('Archived conversation', ['Read transcript', 'Restore and continue']);
      if (!action || version !== sessionVersion()) return;
      if (action === 'Restore and continue') { await client.restoreSession(item.key); if (version === sessionVersion()) await setSession(item.key); }
      else { const transcript = await client.exportSession(item.key, 'json'); if (version === sessionVersion()) { openCommandOverlay(new TextViewer('Archived transcript', transcript, { rows: () => tui.terminal.rows, close: closeCommandOverlay, render: () => tui.requestRender(), keybindings })); tui.requestRender(); } }
      return;
    }
    if (name === 'answer') { await showPendingClarification(); return; }
    if (name === 'attach') {
      if (!args.trim()) throw new Error('Usage: /attach <local-image-path>');
      if (pendingImageAttachments.length >= MAX_CHAT_ATTACHMENTS) throw new Error('Attachment limit reached.');
      const attachments = await readTuiImageFiles([args.trim()]);
      if (version !== sessionVersion()) return;
      if (pendingImageAttachments.length + attachments.length > MAX_CHAT_ATTACHMENTS) throw new Error('Attachment limit reached.');
      pendingImageAttachments.push(...attachments);
      saveComposerDraft();
      updateFooter();
      return `Attached local image: ${attachments[0]!.name}. /attachments to inspect or remove.`;
    }
    if (name === 'archive' || name === 'delete') {
      const conversationId = state.currentConversationId;
      const choice = await dialogs.choose(name === 'archive' ? 'Archive this conversation? Its transcript will be kept.' : 'Permanently delete this conversation and its transcript?', ['Cancel', name === 'archive' ? 'Archive' : 'Delete permanently']);
      if (!choice || choice === 'Cancel' || version !== sessionVersion()) return;
      await abortActive({ clearUi: false });
      if (version !== sessionVersion()) return;
      for (const job of await client.listJobs(conversationId)) { if (job.status === 'running') await client.stopJob(conversationId, job.id); }
      for (const child of await client.listSubagents(conversationId)) { if (child.status === 'running') await client.stopSubagent(conversationId, child.id); }
      if (name === 'archive') await client.archiveSession(conversationId);
      else if (!(await client.deleteSession(conversationId)).ok) throw new Error('Deletion was not confirmed.');
      if (version !== sessionVersion()) return;
      await startPreferredNewSession();
      return name === 'archive' ? 'Conversation archived.' : 'Conversation deleted.';
    }
    if (name === 'pwd') {
      return `Workspace (${isLocalMode ? 'local' : client.connectionLabel}): ${state.sessionInfo.effectiveWorkspacePath ?? 'unavailable'}`;
    }
    if (name === 'skills') {
      const conversationId = state.currentConversationId;
      const items = await client.listCapabilities(conversationId, name);
      if (version !== sessionVersion()) return;
      if (!items.length) return `No ${name} available in this workspace.`;
      if (name === 'skills') {
        const enabled = items.filter(item => item.state === 'enabled');
        const selected = await dialogs.choose('Skills', enabled.map(item => `${item.id} — ${item.description}`));
        const item = enabled.find(candidate => `${candidate.id} — ${candidate.description}` === selected);
        if (item && version === sessionVersion()) editor.setText(`/skill:${item.id} ${editor.getText()}`);
        return;
      }
      return items.map(item => `${item.id} [${item.state}]${item.description ? ` — ${item.description}` : ''}`).join('\n');
    }
    if (name === 'attachments') {
      if (args === 'clear') pendingImageAttachments = [];
      else if (args) {
        const number = Number(args);
        if (!Number.isSafeInteger(number) || number < 1 || number > pendingImageAttachments.length) throw new Error('Usage: /attachments [clear|number]');
        pendingImageAttachments.splice(number - 1, 1);
      }
      saveComposerDraft();
      updateFooter();
      return pendingImageAttachments.length ? pendingImageAttachments.map((item, index) => `${index + 1}. ${item.name ?? item.type}`).join('\n')
        + '\n/attachments <number> removes one · /attachments clear removes all' : 'No pending attachments.';
    }
    return executeControlCommand(name, args);
  };

  const handleCommand = createTuiCommandHandler({
    state,
    chatLog,
    tui,
    isLocalMode,
    runControlCommand,
    abortActive,
    sendMessage,
    requestExit,
    updateFooter,
    keybindings,
    recoverStream: recoverCurrentStream,
    retryLastMessage,
    uiOverlays,
    setThinkingLevel,
    setReasoningLevel,
    setVerboseLevel,
    copyLastAssistant,
    renameCurrentSession,
    runCompaction,
    listModels: listCurrentModels,
    switchModel: switchCurrentModel,
    listSessions: () => client.listSessions(),
    listAgents: () => client.listAgents(),
    setTuiDefaultAgent: (agentId) => client.setTuiDefaultAgent?.(agentId) ?? Promise.reject(new Error('Not available')),
    switchAgentSession,
    getSessionStats: () => client.getSessionStats(state.currentConversationId),
    getStartupResources: () => startupResources,
    loadTranscriptTree: () => client.loadTranscriptTree(state.currentConversationId),
    loadTimeline: () => client.loadTimeline(state.currentConversationId),
    loadHistoryWindow,
    loadSessionHistory: () => loadSessionHistory(),
    exportSession: exportCurrentSession,
    importSession: importSessionExport,
    createShare: createShareLink,
    runSideQuery,
    forkSession: forkCurrentSession,
    extensionSlashCommands: extensionRuntime.slashCommands,
    skillSlashCommands,
    extensionShortcuts: extensionRuntime.shortcuts,
    currentAgentId,
    setSession: async (rawKey) => {
      await setSession(rawKey);
      await refreshStartupResources();
    },
    newSession: async () => {
      await startPreferredNewSession();
      await refreshStartupResources();
    },
    resetSession: resetCurrentSession,
    projectTrust: {
      cwd: process.cwd(),
      hasProjectResources: () => hasTrustRequiringProjectResources(process.cwd()),
      getStorePath: () => projectTrustStore.getPath(),
      getEntry: () => projectTrustStore.getEntry(process.cwd()),
      getSessionDecision: () => projectTrustSessionDecision,
    },
    runLogin: async (provider) => {
      await runTuiOAuthLogin(provider, {
        chatLog,
        tui,
        editor,
        openOverlay: openCommandOverlay,
        closeOverlay: closeCommandOverlay,
        keybindings,
      });
      await client.refreshModels?.();
      await refreshModelChoices();
    },
  });

  const { runLocalShellLine } = createLocalShellRunner({
    prepareCommand: async (command, cwd) => {
      const policy = await client.getInteractionPolicy(state.currentConversationId);
      const readOnly = policy.mode === 'plan' || policy.access === 'read-only';
      const launch = { executable: command, args: [], shell: true };
      return readOnly || policy.sandbox === 'workspace-write'
        ? sandboxCommand(launch, { access: readOnly ? 'read-only' : 'workspace-write', network: policy.network === true, workspace: cwd })
        : launch;
    },
    chatLog,
    tui,
    editor,
    openOverlay: openCommandOverlay,
    closeOverlay: closeCommandOverlay,
    pauseStdioFilter: () => stdioFilter.pause(),
    resumeStdioFilter: () => stdioFilter.resume(),
    runWithInheritedStdio: async (work) => {
      await withTuiSuspended(tui, work);
    },
    keybindings,
    getCwd: () => {
      if (!isLocalMode) return process.cwd();
      const workspace = state.sessionInfo.effectiveWorkspacePath?.trim();
      if (!workspace) {
        throw new Error('Workspace is not loaded yet.');
      }
      return workspace;
    },
    onComplete: async (entry) => {
      await client
        .appendBashExecution(state.currentConversationId, entry)
        .catch((err: unknown) => {
          const errorMessage = err instanceof Error ? err.message : String(err);
          chatLog.addSystem(`Bash transcript append failed: ${errorMessage}`);
        })
        .finally(() => {
          updateFooter();
          tui.requestRender();
        });
    },
  });

  const enterShellMode = () => {
    editorMode = 'shell';
    editor.setText('');
    isBashMode = true;
    isBashExcludeContext = false;
    updateEditorBorderColor();
    updateFooter();
    tui.requestRender();
  };

  const exitShellMode = () => {
    if (editorMode !== 'shell') return;
    editorMode = 'chat';
    isBashMode = editor.getText().trimStart().startsWith('!');
    isBashExcludeContext = editor.getText().trimStart().startsWith('!!');
    updateEditorBorderColor();
    updateFooter();
    tui.requestRender();
  };

  const composerHistory = createTuiComposerHistory({
    currentConversationId: () => state.currentConversationId,
    load: (id) => client.getComposerInputHistory(id),
    persist: (id, text) => client.recordComposerInputHistory(id, text),
    replace: (texts) => {
      composerHistoryTexts = texts;
      defaultEditor.replaceHistory(texts);
      if (editor !== defaultEditor) {
        // Recreate extension editors that do not expose a history replacement API.
        setEditorComponent(editorComponentFactory);
      }
      tui.requestRender();
    },
  });
  const refreshComposerHistory = () => composerHistory.refresh();
  const refreshChatInputState = async (conversationId = state.currentConversationId) => {
    try {
      applyChatInputState(await client.getChatInputState(conversationId));
    } catch {
      // Keep the last revision during transient reconnect failures.
    }
  };
  const recordChatHistory = (value: string, conversationId = state.currentConversationId) => {
    composerHistory.record(value, conversationId);
  };

  const submitCore = createEditorSubmitHandler({
    editor: {
      setText: (value) => editor.setText(value),
      addToHistory: (value) => editor.addToHistory?.(value),
    },
    recordChatHistory: (value) => recordChatHistory(value),
    handleCommand,
    sendMessage,
    handleBangLine: runLocalShellLine,
    getMode: () => editorMode,
    enterShellMode,
    exitShellMode,
    isAgentBusy,
    steerWhileBusy: steerMessage,
    hasPendingAttachments: () => pendingImageAttachments.length > 0,
    defaultAttachmentMessage: 'Please analyze the attached image.',
  });

  const submitBurst = createSubmitBurstCoalescer({
    submit: submitCore,
    enabled: shouldEnableWindowsGitBashPasteFallback(),
  });
  const saveEditedQueuedInput = (text: string): boolean => {
    const target = editingQueuedInput;
    if (!target) return false;
    const content = text.trim();
    if (!content) return true;
    const conversationId = state.currentConversationId;
    void client.updateChatInput({ conversationId, inputId: target.id, version: target.version, content })
      .then(({ ok, state: inputState }) => {
        if (inputState) applyChatInputState(inputState);
        if (!ok) throw new Error('Queued input changed; refreshed latest state');
        editingQueuedInput = undefined;
        if (state.currentConversationId === conversationId && editor.getText().trim() === content) editor.setText('');
        recordChatHistory(content, conversationId);
        tui.requestRender();
      })
      .catch((error: unknown) => {
        chatLog.addSystem(theme.dim(`Edit failed: ${error instanceof Error ? error.message : String(error)}`));
        tui.requestRender();
      });
    return true;
  };

  defaultEditor.onSubmit = (text) => {
    if (!saveEditedQueuedInput(text)) submitBurst(text);
  };

  const handleFollowUp = (): boolean => {
    const text = editor.getText().trim();
    if (saveEditedQueuedInput(text)) return true;
    if (!isAgentBusy()) {
      return false;
    }
    if (!text && pendingImageAttachments.length === 0) return true;
    if (pendingImageAttachments.length > 0) {
      chatLog.addSystem(
        theme.dim(
          'Image attachments cannot be queued while the agent is busy. Wait for this reply to finish, then send.',
        ),
      );
      tui.requestRender();
      return true;
    }
    const conversationId = state.currentConversationId;
    void client.submitChatInput({ conversationId, message: text, delivery: 'next' })
      .then(({ ok, state: inputState }) => {
        if (!ok) throw new Error('Gateway did not accept the message');
        recordChatHistory(text, conversationId);
        if (state.currentConversationId === conversationId && editor.getText().trim() === text) editor.setText('');
        if (inputState) applyChatInputState(inputState);
        else void refreshChatInputState(conversationId);
      })
      .catch((error: unknown) => {
        const errorMessage = error instanceof Error ? error.message : String(error);
        chatLog.addSystem(theme.dim(`Queue failed: ${errorMessage}`));
        tui.requestRender();
      });
    return true;
  };

  const setConversationId = (key: string) => {
    closeEditorSelector();
    state.currentConversationId = resolveConversationId(key);
    composerHistory.switchSession();
    state.chatInputState = createEmptyChatInputState(state.currentConversationId);
    editingQueuedInput = undefined;
    void refreshChatInputState(state.currentConversationId);
    updateAgentFromPicker(key);
  };

  const updateAgentFromPicker = (key: string) => {
    void client.getSessionInfo(resolveConversationId(key)).then(info => {
      if (state.currentConversationId === resolveConversationId(key) && info.agentId) currentAgentId = info.agentId;
    }).catch(() => undefined);
  };

  let ctrlCHandling = false;
  const handleCtrlC = () => {
    if (ctrlCHandling) return;
    ctrlCHandling = true;
    try {
      const now = Date.now();
      const decision = resolveCtrlCAction({
        hasInput: editor.getText().trim().length > 0,
        now,
        lastCtrlCAt: state.lastCtrlCAt,
      });
      state.lastCtrlCAt = decision.nextLastCtrlCAt;
      if (decision.action === 'clear') {
        editor.setText('');
        chatLog.addStatus(theme.dim('Cleared input; press Ctrl+C again to exit.'));
        tui.requestRender();
        return;
      }
      if (decision.action === 'exit') {
        requestExit();
        return;
      }
      chatLog.addStatus(theme.dim('Press Ctrl+C again to exit.'));
      tui.requestRender();
    } finally {
      ctrlCHandling = false;
    }
  };

  const setModelChoices = (models: TuiModelChoice[]) => {
    modelChoices = models;
  };

  const pickerSvc = {
    tui,
    editor,
    openOverlay: openCommandOverlay,
    closeOverlay: closeCommandOverlay,
    chatLog,
    client,
    sendMessage,
    switchModel: switchCurrentModel,
    openEditorSelector,
    refreshSessionInfo,
    updateHeader,
    state,
    setConversationId,
    switchAgentSession,
    clearChatForSessionSwitch,
    loadSessionHistory,
    loadHistoryWindow,
    setEditorText: (text: string) => editor.setText(text),
    setModelChoices,
    getScopedModelRefs: () => state.scopedModelRefs,
    setScopedModelRefs: (refs: string[] | null) => {
      state.scopedModelRefs = refs;
      saveScopedModelRefs(refs);
    },
    refreshCycleModels,
    getTuiSettings: () => ({ ...tuiSettings }),
    applyTuiSettings,
    previewTheme,
    reloadKeybindings: reloadTuiRuntime,
    setThinkingLevel,
    getProjectTrustStore: () => projectTrustStore,
    getProjectTrustSessionDecision: () => projectTrustSessionDecision,
    setProjectTrustSessionDecision: (decision: boolean | null) => {
      projectTrustSessionDecision = decision;
    },
    onProjectTrustChanged: () => {
      void client.refreshWorkspaceTrust?.();
    },
    keybindings,
  };

  const openPicker = (work: Promise<void>) => {
    void work.catch((error: unknown) => {
      chatLog.addSystem(`Picker unavailable: ${error instanceof Error ? error.message : String(error)}`);
      tui.requestRender();
    });
  };
  uiOverlays.openModelPicker = (initialSearch?: string) => openPicker(openModelPickerOverlay(pickerSvc, initialSearch));
  uiOverlays.openAgentPicker = () => openPicker(openAgentPickerOverlay(pickerSvc));
  uiOverlays.openReviewLauncher = () => openPicker(openReviewLauncherOverlay(pickerSvc));
  uiOverlays.openSessionPicker = () => openPicker(openSessionPickerOverlay(pickerSvc));
  uiOverlays.openTimeline = (initialSearch?: string) => openPicker(openTimelineOverlay(pickerSvc, initialSearch));
  uiOverlays.openTranscriptTree = () => openPicker(openTranscriptTreeOverlay(pickerSvc));
  uiOverlays.openUserMessageFork = () => openPicker(openUserMessageForkOverlay(pickerSvc));
  uiOverlays.openScopedModels = () => openPicker(openScopedModelsOverlay(pickerSvc));
  uiOverlays.openThinkingSelector = () => openThinkingSelectorOverlay(pickerSvc);
  uiOverlays.openSettings = () => openSettingsOverlay(pickerSvc);
  uiOverlays.openProjectTrust = () => openProjectTrustOverlay(pickerSvc);

  const showSessionTree = () => {
    uiOverlays.openTranscriptTree();
  };

  const handleDoubleEscape = () => {
    switch (tuiSettings.doubleEscapeAction) {
      case 'tree':
        showSessionTree();
        break;
      case 'fork':
        uiOverlays.openUserMessageFork();
        break;
      default:
        break;
    }
  };

  defaultEditor.onEscape = () => {
    if (editorMode === 'shell') {
      editor.setText('');
      exitShellMode();
      return;
    }
    if (state.activeRunId) {
      void abortActive().catch((error: unknown) => {
        chatLog.addSystem(`Stop not confirmed: ${error instanceof Error ? error.message : String(error)}`);
        tui.requestRender();
      });
      return;
    }
    if (editor.getText().trim().length > 0) return;
    const now = Date.now();
    if (now - state.lastEscapeAt <= DOUBLE_ESCAPE_WINDOW_MS) {
      state.lastEscapeAt = 0;
      handleDoubleEscape();
      return;
    }
    state.lastEscapeAt = now;
  };
  defaultEditor.onCtrlD = () => requestExit();

  defaultEditor.onAction('app.mode.cycle', () => {
    void runControlCommand('plan', '').then((message) => { if (message) chatLog.addStatus(message); })
      .catch((error: unknown) => chatLog.addSystem(`Mode change failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => tui.requestRender());
  });
  defaultEditor.onAction('app.response.copy', () => { void copyLastAssistant(); });
  defaultEditor.onAction('app.view.clear', () => { chatLog.clearView(); tui.requestRender(); });
  defaultEditor.onAction('app.history.search', () => {
    const conversationId = state.currentConversationId;
    const entries = [...new Set(composerHistoryTexts)];
    const list = new SearchableSelectList(entries.map((text, index) => ({ value: String(index), label: text, description: '' })), 10, searchableSelectListTheme);
    list.onSelect = (item) => {
      closeCommandOverlay();
      if (conversationId === state.currentConversationId) editor.setText(entries[Number(item.value)] ?? '');
      tui.requestRender();
    };
    list.onCancel = closeCommandOverlay;
    openCommandOverlay(list);
    tui.requestRender();
  });
  defaultEditor.onAction('app.clear', handleCtrlC);
  defaultEditor.onAction('app.exit', () => requestExit());
  defaultEditor.onAction('app.suspend', handleCtrlZ);
  defaultEditor.onAction('app.thinking.cycle', () => {
    const cur = state.sessionInfo.thinkingLevel ?? opts.thinking ?? 'medium';
    void setThinkingLevel(nextThinkLevel(cur));
  });
  defaultEditor.onAction('app.model.cycleForward', () => cycleModel('forward'));
  defaultEditor.onAction('app.model.cycleBackward', () => cycleModel('backward'));
  defaultEditor.onAction('app.model.select', () => uiOverlays.openModelPicker());
  defaultEditor.onAction('app.session.resume', () => uiOverlays.openSessionPicker());
  defaultEditor.onAction('app.session.tree', showSessionTree);
  defaultEditor.onAction('app.session.fork', () => uiOverlays.openUserMessageFork());
  defaultEditor.onAction('app.tools.expand', () => {
    state.toolsExpanded = !state.toolsExpanded;
    tuiSettings = { ...tuiSettings, toolsExpanded: state.toolsExpanded };
    saveTuiSettings(tuiSettings);
    chatLog.setToolsExpanded(state.toolsExpanded);
    chatLog.addStatus(theme.dim(state.toolsExpanded ? 'Tools expanded' : 'Tools collapsed'));
    tui.requestRender();
  });
  defaultEditor.onAction('app.thinking.toggle', () => {
    state.showThinking = !state.showThinking;
    tuiSettings = { ...tuiSettings, showThinking: state.showThinking };
    saveTuiSettings(tuiSettings);
    chatLog.setShowThinking(state.showThinking);
    updateFooter();
    tui.requestRender();
  });
  defaultEditor.onAction('app.editor.external', openExternalEditor);
  defaultEditor.onPasteImage = () => {
    const conversationId = state.currentConversationId;
    void (async () => {
      const image = await readClipboardImage();
      if (conversationId !== state.currentConversationId) return;
      if (!image) {
        chatLog.addStatus(theme.dim('No image found on clipboard.'));
        tui.requestRender();
        return;
      }
      if (pendingImageAttachments.length >= MAX_CHAT_ATTACHMENTS) {
        chatLog.addSystem(`Attachment limit reached (${MAX_CHAT_ATTACHMENTS}). Send or clear the current draft first.`);
        tui.requestRender();
        return;
      }
      if (image.bytes.byteLength > MAX_WEBCHAT_ATTACHMENT_FILE_BYTES) {
        chatLog.addSystem(
          `Clipboard image is too large (${image.bytes.byteLength} bytes; max ${MAX_WEBCHAT_ATTACHMENT_FILE_BYTES}).`,
        );
        tui.requestRender();
        return;
      }
      const ext = extensionForImageMimeType(image.mimeType) ?? 'png';
      const name = `clipboard-${pendingImageAttachments.length + 1}.${ext}`;
      pendingImageAttachments.push({
        type: 'image',
        mimeType: image.mimeType,
        data: Buffer.from(image.bytes).toString('base64'),
        name,
        size: image.bytes.byteLength,
      });
      scheduleComposerDraftSave();
      updateFooter();
      chatLog.addStatus(
        theme.dim(`Attached image: ${name} (${pendingImageAttachments.length} pending). Send a message to include it.`),
      );
      tui.requestRender();
    })();
  };
  defaultEditor.onAction('app.message.followUp', handleFollowUp);
  defaultEditor.onAction('app.message.editQueued', () => {
    if (editor.getText().length > 0) return false;
    const target = findLastEditableChatInput(state.chatInputState);
    if (!target) return false;
    editingQueuedInput = { id: target.id, version: target.version };
    editor.setText(target.content);
    tui.requestRender();
    return true;
  });
  defaultEditor.onAction('app.message.deleteQueued', () => {
    const target = findLastEditableChatInput(state.chatInputState);
    if (!target) return false;
    const conversationId = state.currentConversationId;
    void client.removeChatInput({ conversationId, inputId: target.id, version: target.version })
      .then(({ ok, state: inputState }) => {
        if (inputState) applyChatInputState(inputState);
        if (!ok) throw new Error('Queued input changed; refreshed latest state');
        if (editingQueuedInput?.id === target.id) editingQueuedInput = undefined;
        tui.requestRender();
      })
      .catch((error: unknown) => {
        chatLog.addSystem(theme.dim(`Delete failed: ${error instanceof Error ? error.message : String(error)}`));
        tui.requestRender();
      });
    return true;
  });
  const openTranscriptOverlay = (initialMode: 'transcript' | 'raw') => {
    if (!client.loadHistoryWindow) {
      chatLog.addSystem('Transcript paging is unavailable for this backend.');
      tui.requestRender();
      return;
    }
    let close = () => {};
    const overlay = new TranscriptOverlay({
      keybindings,
      initialMode,
      viewportRows: () => tui.terminal.rows,
      onClose: () => close(),
      onRender: () => tui.requestRender(),
      loadWindow: (rowNumber) => client.loadHistoryWindow!({
        conversationId: state.currentConversationId,
        rowNumber,
        before: 120,
        after: 0,
      }),
    });
    close = openEditorSelector(overlay, overlay);
    void overlay.initialize().catch((error: unknown) => {
      close();
      chatLog.addSystem(`Transcript failed: ${error instanceof Error ? error.message : String(error)}`);
      tui.requestRender();
    });
  };
  defaultEditor.onAction('app.transcript.open', () => openTranscriptOverlay('transcript'));
  defaultEditor.onAction('app.transcript.raw', () => openTranscriptOverlay('raw'));

  streamWatchdogId = setInterval(() => {
    const now = Date.now();
    if (!isActiveRunStreamStale(state, now, DEFAULT_STREAMING_WATCHDOG_MS)) return;
    if (!markActiveRunStalled(state, now)) return;
    state.progressMessage = 'Reconnecting output';
    setActivityStatus('stalled');
    void recoverActiveRunFromHistory('stream watchdog');
    tui.requestRender();
  }, 5000);

  const countedStarPromptRunIds = new Set<string>();
  const runsWithReply = new Set<string>();

  const onAgentRunEnded = () => {
    state.progressMessage = null;
    void refreshSessionInfoWithBorder().finally(() => {
      if (!state.isCompacting && !state.activeRunId && state.compactionQueue.length > 0) {
        const nextQueued = state.compactionQueue.shift();
        if (nextQueued) sendMessage(nextQueued);
      }
      updateFooter();
      tui.requestRender();
    });
  };

  client.onEvent = (evt: TuiEvent) => {
    const data = (evt.data ?? {}) as Record<string, unknown>;
    if (typeof data.conversationId === 'string' && data.conversationId !== state.currentConversationId) return;
    if (evt.event === 'clarify_request') void showPendingClarification();
    if (evt.event === 'session.input-state') {
      if (data.conversationId === state.currentConversationId && Array.isArray(data.inputs) && typeof data.revision === 'number') {
        applyChatInputState(data as unknown as TuiChatInputState);
      }
      return;
    }
    if (evt.event === 'composer-history.appended') {
      composerHistory.append(data as unknown as TuiComposerHistoryItem);
      return;
    }
    if (evt.event === 'composer-history.cleared') {
      if (typeof data.conversationId === 'string') composerHistory.clear(data.conversationId);
      return;
    }

    dispatchAgentEvent(
      evt.event,
      data,
      state,
      chatLog,
      tui,
      setActivityStatus,
      touchStreamingActivity,
      (runId, succeeded) => {
        if (runsWithReply.delete(runId) && succeeded && !countedStarPromptRunIds.has(runId)) {
          if (runId !== 'default') countedStarPromptRunIds.add(runId);
          recordCompletedConversationTurn();
        }
        onAgentRunEnded();
      },
      (message, { runId, errorMessage }) => {
        const text = assistantMessagePlainText(message);
        sessionSnapshot.appendMessage('assistant', text);
        if (!errorMessage && text.trim()) runsWithReply.add(runId);
      },
      evt.source,
    );
  };

  let startupSessionPickerOpened = false;
  let startupConversationCreated = Boolean(opts.session?.trim());

  client.onConnected = () => {
    state.isConnected = true;
    setConnectionStatus(isLocalMode ? 'local ready' : 'gateway connected');
    touchStreamingActivity();
    void (async () => {
      if (!composerDrafts) {
        composerDrafts = new TuiDraftFileStore(await client.getComposerDraftDirectory());
        restoreComposerDraft();
      }
      if (!startupConversationCreated) {
        await client.createConversation(currentAgentId, state.currentConversationId);
        startupConversationCreated = true;
      }
      await refreshComposerHistory();
      if (opts.openSessionPickerOnStart && !startupSessionPickerOpened) {
        startupSessionPickerOpened = true;
        await openSessionPickerOverlay(pickerSvc, {
          onCancel: () => requestExit({ showResumeHint: false }),
          onEmpty: () => requestExit({ showResumeHint: false }),
          onResume: () => {
            void refreshStartupResources().then(() => {
              updateFooter();
              tui.requestRender();
            });
          },
        });
        return;
      }
      try {
        await applyStartupWorkingDirectory();
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        chatLog.addSystem(`Working directory not changed: ${errorMessage}`);
      }
      try {
        await applyStartupProject();
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        chatLog.addSystem(`Project not selected: ${errorMessage}`);
      }
      if (!opts.session?.trim() && isGeneratedTuiConversationId(state.currentConversationId)) {
        const initialAgentConfig = tuiInitialAgentConfig(
          tuiSettings,
          newSessionPreferenceKey,
          currentAgentId,
        );
        if (initialAgentConfig || opts.thinking?.trim()) {
          await client.patchSession(state.currentConversationId, {
            ...initialAgentConfig,
            ...(opts.thinking?.trim() ? { thinkingLevel: opts.thinking.trim() } : {}),
          });
        }
      }
      await refreshSessionInfoWithBorder();
      persistCurrentNewSessionContext();
      try {
        applyChatInputState(await client.getChatInputState(state.currentConversationId));
      } catch {
        // Keep the last accepted revision until the next state event.
      }
      await refreshModelChoices();
      await loadSessionHistory({ merge: true });
      void showPendingClarification();
      showStartupCardOnce();
      void refreshStartupResources().then(() => {
        updateFooter();
        tui.requestRender();
      });
      if (state.activeRunId) {
        void recoverActiveRunFromHistory('realtime reconnect');
      }
      updateHeader();
      updateFooter();
      tui.requestRender();
      if (!state.autoMessageSent && opts.message) {
        state.autoMessageSent = true;
        sendMessage(opts.message);
      }
    })().catch((error: unknown) => {
      chatLog.addSystem(`Session initialization failed: ${error instanceof Error ? error.message : String(error)}. Use /recover to retry.`);
      tui.requestRender();
    });
  };

  client.onDisconnected = (reason: string) => {
    const wasConnected = state.isConnected;
    state.isConnected = false;
    touchStreamingActivity();
    if (isLocalMode) {
      setConnectionStatus(`local stopped: ${reason}`);
    } else {
      const hint =
        wasConnected || state.historyLoaded
          ? ` (${reason}). Reconnecting realtime stream…`
          : `. Ensure gateway is running (xopc gateway) or use --local.`;
      setConnectionStatus(`disconnected${hint}`);
      if (!wasConnected && !state.historyLoaded) {
        const gatewayUrl = opts.url ?? 'http://localhost:3120';
        chatLog.addSystem(
          `Cannot reach gateway at ${gatewayUrl}.\n` +
            'Start the gateway (`xopc gateway`) or run `xopc tui --local` for embedded mode.',
        );
      }
    }
    tui.requestRender();
  };

  client.onGap = (info) => {
    chatLog.addSystem(
      `⚠️ Event gap: expected ${info.expected}, received ${info.received}. Some updates may be missing.`,
    );
    setConnectionStatus(`event gap: expected ${info.expected}, got ${info.received}`);
    if (state.activeRunId) {
      void recoverActiveRunFromHistory('realtime event gap');
    } else {
      void loadSessionHistory({ merge: true });
    }
    void refreshComposerHistory();
    tui.requestRender();
  };

  const sigintHandler = () => handleCtrlC();
  const sigtermHandler = () => requestExit();
  process.on('SIGINT', sigintHandler);
  process.on('SIGTERM', sigtermHandler);

  updateHeader();
  updateEditorBorderColor();
  setConnectionStatus(isLocalMode ? 'starting local runtime' : 'connecting');
  updateFooter();
  await extensionRuntime.activate();
  tui.start();
  client.start();

  await new Promise<void>((resolve) => {
    finishTui = () => {
      process.removeListener('SIGINT', sigintHandler);
      process.removeListener('SIGTERM', sigtermHandler);
      if (streamWatchdogId) {
        clearInterval(streamWatchdogId);
        streamWatchdogId = null;
      }
      finishTui = null;
      resolve();
    };
  });

  return exitResult;
}
