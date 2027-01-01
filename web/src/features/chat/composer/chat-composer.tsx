import { useGatewayStore } from '@/stores/gateway-store';
import type { ChatSchedule, SessionInputControlView } from '@xopcai/gateway-contract';
import type { ComposerMode } from './composer.types';
import { parseUserTurnDocument, userTurnDocumentRefIds } from '@xopcai/gateway-contract';
import { Loader2 } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type ReactNode } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

import { useSideChatStore } from '@/stores/side-chat-store';
import { useMediaQuery } from '@/lib/use-media-query';
import { ConnectionActionBar } from '../connections/connection-action-bar';
import { AsyncHandlesBar } from '../async-handles/async-handles-bar';
import { MAX_CHAT_ATTACHMENTS } from '@/features/chat/attachments/attachment-utils';
import type { Attachment } from '@/features/chat/attachments/attachment-utils';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ChatComposerInput, type ComposerKbdContext } from '@/features/chat/composer/chat-composer-input';
import { ComposerFrame } from '@/features/chat/composer/composer-frame';
import { shouldRouteGlobalComposerPaste } from '@/features/chat/composer/composer-global-paste';
import { insertComposerText } from '@/features/chat/composer/composer-editor-scroll';
import { applyComposerPaste, resolveComposerPaste } from '@/features/chat/composer/composer-paste';
import { ChatPendingFollowUpStack } from '@/features/chat/follow-up/chat-pending-follow-up-stack';
import { useSidebarSessionAgentRun } from '@/features/chat/session/use-sidebar-session-agent-run';
import { SessionPreparationStatus } from '@/features/chat/session/session-preparation-status';
import { ComposerAttachmentChips } from '@/features/chat/composer/composer-attachment-chips';
import { ComposerContextChips } from '@/features/chat/composer/composer-context-chips';
import { ComposerContextBar, type ComposerContextBarProps } from '@/features/chat/composer/composer-context-bar';
import { takeComposerAttachmentHandoff } from '@/features/chat/composer/composer-attachment-handoff';
import type { ComposerAddActions } from './composer-add-menu';
import { ComposerToolbar } from '@/features/chat/composer/composer-toolbar';
import type { PreparedApprovalPolicy } from '@/features/chat/composer/composer-approval-tier-control';
import { AssistantComposerActions, AssistantComposerAttachButton } from '@/features/chat/composer/assistant-composer-controls';
import {
  findPromptSlots,
  getSlotSelectionRange,
  initialSlotIndex,
  nextSlotIndex,
  replaceSlotAt,
  resolveActiveSlotSession,
  type ActiveIdeaSlotSession,
  type AssistantIdeaItem,
} from '@/features/assistant/assistant-ideas';
import { AssistantIdeasTray } from '@/features/assistant/assistant-ideas-tray';
import { readLocalSessionDraft } from '../session/local-session-drafts';
import { wireFollowUpAttachmentsToComposer } from '@/features/chat/composer/follow-up-attachments-wire';
import { MAX_PENDING_FOLLOW_UPS } from '@/features/chat/follow-up/pending-follow-up.types';
import { AtMentionPicker } from '@/features/chat/palette/at-mention-picker';
import { DevicePairingWizard } from '@/features/endpoint-tools/device-pairing-wizard';
import { CommandPalette } from '@/features/chat/palette/command-palette';
import {
  addSkillToAgentAllowlist,
  fetchCommandsCached,
  getWorkspaceTrust,
  setWorkspaceTrust,
  type WorkspaceTrustState,
} from '@/features/chat/palette/command-palette-api';
import type { PendingFollowUp } from '@/features/chat/follow-up/pending-follow-up.types';
import {
  interpolate,
  MAX_COMPOSER_CONTEXT_REFS,
  type ComposerAttachmentSummary,
  type ComposerContextRef,
  type ComposerDispatchReceipt,
  type ComposerDraft,
  type ComposerSendHandler,
  type WireAttachment,
} from '@/features/chat/composer/composer.types';
import type { FillChatComposerDetail } from '@/features/chat/composer/fill-composer-dispatch';
import { useComposerInputHistoryWalk } from '@/features/chat/composer/use-composer-input-history-walk';
import type { WelcomeSuggestionSelection } from '@/features/chat/welcome/welcome-suggestions';
import { useComposerActions } from '@/features/chat/composer/use-composer-actions';
import { commitAcceptedSend } from '@/features/chat/composer/commit-accepted-send';
import { useComposerAttachments } from '@/features/chat/composer/use-composer-attachments';
import { usePersistedComposer } from './use-persisted-composer';
import { useComposerEditor, type ComposerDraftSeed } from '@/features/chat/composer/use-composer-editor';
import { useNextTurnSuggestion } from '@/features/chat/composer/use-next-turn-suggestion';
import { useComposerPickers } from '@/features/chat/composer/use-composer-pickers';
import { appendTranscriptToDraft } from '@/features/chat/composer/append-transcript-to-draft';
import { ComposerReplyBar } from '@/features/chat/reply/composer-reply-bar';
import type { ComposerReplyTarget } from '@/features/chat/reply/message-reply-utils';
import { ComposerVoiceInputBar } from '@/features/chat/composer/composer-voice-input-bar';
import { useVoiceDictation } from '@/features/voice/dictation/use-voice-dictation';
import { useVoiceCall } from '@/features/voice/realtime/voice-call-context';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { ReviewLauncherDialog } from '@/features/chat/review/review-launcher-dialog';
import { dispatchOpenChatScheduleDialog } from '@/features/chat/schedules/chat-schedule-api';
import { inferMimeTypeFromFileName } from '@/features/chat/attachments/attachment-utils-core';
import { fetchWorkspaceFileBlob } from '@/features/workspace/workspace-api';
import { hasWorkspaceFileDrag, readWorkspaceFileDrag } from '@/features/workspace/workspace-file-drag';
import {
  takePendingVoiceInputToggle,
  queuePendingVoiceInputToggle,
  type VoiceInputShortcutTarget,
  VOICE_INPUT_CANCEL_EVENT,
  VOICE_INPUT_TOGGLE_EVENT,
} from '@/features/voice/voice-input-shortcut-events';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';

import { CHAT_COMPOSER_CAPABILITIES, PERSONAL_COMPOSER_CAPABILITIES } from './composer-capabilities';
import { useLocaleStore } from '@/stores/locale-store';

function composerAttachmentFromWire(attachment: WireAttachment): Attachment {
  const mimeType = attachment.mimeType || 'application/octet-stream';
  const type: Attachment['type'] = attachment.type === 'voice' || mimeType.startsWith('audio/')
    ? 'voice'
    : attachment.type === 'pasted_text'
      ? 'pasted_text'
      : mimeType.startsWith('image/')
        ? 'image'
        : 'document';
  return {
    id: attachment.id,
    type,
    name: attachment.name || 'file',
    mimeType,
    size: attachment.size ?? 0,
    content: attachment.data ?? '',
    data: attachment.data,
    uri: attachment.uri,
    durationSeconds: attachment.durationSeconds,
  };
}

export type TouchNextTurnSuggestion = {
  id: string;
  prompt: string;
  disabled: boolean;
  onSend: () => void;
};

function isSingleDroppedDirectory(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer || dataTransfer.files.length !== 1) return false;
  const item = dataTransfer.items?.[0];
  const entry = item && typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
  return entry?.isDirectory === true;
}

export const ChatComposer = memo(function ChatComposer({
  personal = false,
  personalColdStart = false,
  onNavigateToPath,
  placeholder,
  nextTurnSuggestionsEnabled = false,
  onTouchNextTurnSuggestionChange,
  disabled,
  sendDisabled = false,
  sending,
  streaming,
  conversationId,
  composerContext,
  pageContextPreview,
  contextRefs,
  maxContextRefs = MAX_COMPOSER_CONTEXT_REFS,
  setContextRefs,
  replyTo = null,
  onClearReplyTo,
  onDraftAttachmentsChange,
  thinkingLevel,
  modelSupportsThinking,
  onThinkingChange,
  onSend: submit,
  onPersonalSendDispatched,
  onAbort,
  onAddPendingFollowUp,
  pendingFollowUps,
  editingFollowUpId,
  onBeginEditFollowUp,
  onCancelEditFollowUp,
  onCommitEditFollowUp,
  onPendingFollowUpRemove,
  onPendingFollowUpMove,
  onPendingFollowUpReorder,
  onPendingFollowUpSteer, onPendingFollowUpSend,
  steeringFollowUpId,
  welcomeDraftSeed,
  welcomeIdeas,
  onDropWorkspaceFolder,
  addActions,
  welcomeSuggestion,
  onAcceptWelcomeSuggestion,
  sessionModel,
  showModelSelector,
  onModelChange,
  modelDisabled,
  agentSelector,
  externalAgentId,
  serviceTier,
  onServiceTierChange,
  preparedApprovalPolicy,
  onChatAgentChange,
  currentAgentId,
  voiceAgentName,
  voiceTaskId,
  prepareVoiceSession,
  prepareContextSession,
  unboundDraftKey,
  getDraftHandoffTarget,
  shouldPreserveUnboundDraft,
  attachmentHandoffReady,
  embeddedAttachmentHandoffId,
  editingUserTurnId,
  composerMode, inputControl, stopping = false, stoppingForEdit = false, onResumeQueue, onRestoreEditor, onReacquireEdit, onComposerHydrated,
  onCancelUserMessageEdit,
  scheduleAvailable = false,
  schedule,
}: {
  personal?: boolean;
  personalColdStart?: boolean;
  onNavigateToPath?: (path: string) => void;
  placeholder?: string;
  nextTurnSuggestionsEnabled?: boolean;
  onTouchNextTurnSuggestionChange?: (suggestion: TouchNextTurnSuggestion | null) => void;
  disabled: boolean;
  sendDisabled?: boolean;
  sending: boolean;
  streaming: boolean;
  conversationId: string | null;
  composerContext?: Omit<ComposerContextBarProps, 'conversationId' | 'disabled'> & { disabled?: boolean };
  pageContextPreview?: ReactNode;
  contextRefs: ComposerContextRef[];
  maxContextRefs?: number;
  setContextRefs: Dispatch<SetStateAction<ComposerContextRef[]>>;
  replyTo?: ComposerReplyTarget | null;
  onClearReplyTo?: () => void;
  onDraftAttachmentsChange?: (attachments: ComposerAttachmentSummary[]) => void;
  addActions?: ComposerAddActions;
  welcomeDraftSeed?: ComposerDraftSeed | null;
  welcomeIdeas?: ReactNode;
  onDropWorkspaceFolder?: (path: string) => void | Promise<void>;
  welcomeSuggestion?: WelcomeSuggestionSelection | null;
  onAcceptWelcomeSuggestion?: (selection: WelcomeSuggestionSelection) => void;
  sessionModel: string;
  showModelSelector: boolean;
  onModelChange: (modelId: string, thinkingLevel?: string) => void | Promise<void>;
  modelDisabled: boolean;
  agentSelector?: ReactNode;
  externalAgentId?: string;
  serviceTier?: string;
  onServiceTierChange?: (tier: string) => void | Promise<void>;
  preparedApprovalPolicy?: PreparedApprovalPolicy;
  thinkingLevel: string;
  modelSupportsThinking: boolean;
  onThinkingChange: (level: string) => void | Promise<void>;
  onSend: ComposerSendHandler;
  onPersonalSendDispatched?: (receipt: ComposerDispatchReceipt, source: DOMRect, draft: ComposerDraft) => void;
  onAbort: () => void;
  onAddPendingFollowUp?: (
    text: string,
    attachments?: WireAttachment[],
    contextRefs?: ComposerContextRef[],
    interrupt?: boolean,
    delivery?: 'next' | 'steer',
    replyTo?: ComposerReplyTarget | null,
  ) => void | Promise<void>;
  pendingFollowUps: PendingFollowUp[];
  editingFollowUpId: string | null;
  onBeginEditFollowUp: (id: string) => void;
  onCancelEditFollowUp: () => void;
  onCommitEditFollowUp: (
    id: string,
    text: string,
    attachments?: PendingFollowUp['attachments'],
    thinkingLevel?: string,
    contextRefs?: ComposerContextRef[],
  ) => void | boolean | Promise<boolean>;
  onPendingFollowUpRemove: (id: string) => void;
  onPendingFollowUpMove: (id: string, dir: 'up' | 'down') => void;
  onPendingFollowUpReorder: (fromIndex: number, toIndex: number) => void;
  onPendingFollowUpSteer: (id: string) => void;
  onPendingFollowUpSend?: (id: string) => void;
  steeringFollowUpId: string | null;
  /** Optional: when provided, `/` palette lists agents and selecting one switches the active agent. */
  onChatAgentChange?: (agentId: string) => void;
  /** Active session agent id; the matching agent row in `/` palette gets a "current" badge. */
  currentAgentId?: string;
  voiceAgentName?: string;
  voiceTaskId?: string;
  prepareVoiceSession?: () => Promise<string | null>;
  prepareContextSession?: () => Promise<string | null>;
  unboundDraftKey?: string;
  getDraftHandoffTarget?: () => string | undefined;
  shouldPreserveUnboundDraft?: () => boolean;
  attachmentHandoffReady?: boolean;
  embeddedAttachmentHandoffId?: string;
  editingUserTurnId?: string | null;
  composerMode?: ComposerMode;
  onRestoreEditor?: (mode: ComposerMode) => void;
  onComposerHydrated?: () => void;
  onReacquireEdit?: (draft: ComposerDraft) => void;
  inputControl?: SessionInputControlView;
  stopping?: boolean;
  stoppingForEdit?: boolean;
  onResumeQueue?: () => void;
  onCancelUserMessageEdit?: () => void;
  scheduleAvailable?: boolean;
  schedule?: Pick<ChatSchedule, 'mode' | 'status'>;
}) {
  const call = useVoiceCall();
  const preparingCallRef = useRef(false);
  disabled = disabled || call.conversationId === conversationId && call.active;
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const [searchParams, setSearchParams] = useSearchParams();
  const { state: locationState } = useLocation();
  useEffect(() => {
    void fetchCommandsCached();
  }, []);
  const onSend: ComposerSendHandler = (...args) => sendDisabled ? false : submit(...args);
  const shouldSyncSelectionRef = useRef(false);
  const commandPalettePanelRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastLoadedEditFollowUpIdRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [devicePairingOpen, setDevicePairingOpen] = useState(false);
  const [workspaceTrustPrompt, setWorkspaceTrustPrompt] = useState<WorkspaceTrustState | null>(null);
  const [workspaceTrustDismissedFor, setWorkspaceTrustDismissedFor] = useState<string | null>(null);
  const [workspaceTrustSaving, setWorkspaceTrustSaving] = useState(false);
  const onSendRef = useRef(onSend);
  const thinkingLevelRef = useRef(thinkingLevel);
  onSendRef.current = onSend;
  thinkingLevelRef.current = thinkingLevel;

  useEffect(() => {
    if (!conversationId || workspaceTrustDismissedFor === conversationId) {
      setWorkspaceTrustPrompt(null);
      return;
    }
    let cancelled = false;
    void readLocalSessionDraft(conversationId).then(draft => draft ? null : getWorkspaceTrust(conversationId))
      .then((state) => {
        if (cancelled) return;
        setWorkspaceTrustPrompt(state && state.required && !state.trusted && state.decision === null ? state : null);
      })
      .catch(() => {
        if (!cancelled) setWorkspaceTrustPrompt(null);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, workspaceTrustDismissedFor]);

  const trustWorkspace = useCallback(() => {
    if (!conversationId || workspaceTrustSaving) return;
    setWorkspaceTrustSaving(true);
    void setWorkspaceTrust(conversationId, true)
      .then(() => {
        setWorkspaceTrustPrompt(null);
      })
      .catch((err) => {
        showComposerNotification(
          'error',
          m.chat.commandPalette.workspaceTrustFailed,
          { error: err instanceof Error ? err.message : String(err) },
        );
      })
      .finally(() => setWorkspaceTrustSaving(false));
  }, [m.chat.commandPalette, conversationId, workspaceTrustSaving]);

  const att = useComposerAttachments({
    conversationId: conversationId ?? 'new',
    chat: m.chat,
    onAttachmentsChange: (attachments) => onDraftAttachmentsChange?.(attachments.map((attachment, index) => ({
      id: attachment.uri || attachment.id || `draft:${index}:${attachment.name}`,
      title: attachment.name,
    }))),
  });
  const contextRefsRef = useRef(contextRefs);
  contextRefsRef.current = contextRefs;
  const resolveContextRef = useCallback((refId: string) => {
    const ref = contextRefs.find((candidate) => candidate.refId === refId);
    return ref
      ? { title: ref.title, kind: ref.kind, fileKind: ref.fileKind }
      : undefined;
  }, [contextRefs]);
  const onExternalTextReplace = useCallback((detail?: FillChatComposerDetail) => {
    const nextRefs = detail?.contextRefs ?? [];
    contextRefsRef.current = nextRefs;
    setContextRefs(nextRefs);
    if (detail?.attachments) {
      att.setAttachments(detail.attachments.map(composerAttachmentFromWire));
      return;
    }
    att.clearAttachments();
  }, [att.clearAttachments, att.setAttachments, setContextRefs]);

  const addContextRef = useCallback((ref: ComposerContextRef): ComposerContextRef | null => {
    const current = contextRefsRef.current;
    const existing = current.find((item) => item.kind === ref.kind && item.sourceId === ref.sourceId);
    if (existing) {
      if (existing.refId) return existing;
      const upgraded = { ...existing, refId: ref.refId };
      const next = current.map(item => item === existing ? upgraded : item);
      contextRefsRef.current = next;
      setContextRefs(next);
      return upgraded;
    }
    if (current.length >= maxContextRefs) {
      showComposerNotification('warning', m.chat.commandPalette.contextLimitReached, {
        max: maxContextRefs,
      });
      return null;
    }
    const next = [...current, ref];
    contextRefsRef.current = next;
    setContextRefs(next);
    return ref;
  }, [m.chat.commandPalette.contextLimitReached, maxContextRefs, setContextRefs]);

  useEffect(() => {
    const selectResult = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId: string; reference: ComposerContextRef }>).detail;
      if (detail?.conversationId !== conversationId || detail.reference.kind !== 'result') return;
      addContextRef(detail.reference);
    };
    window.addEventListener('chat-result-reference', selectResult);
    return () => window.removeEventListener('chat-result-reference', selectResult);
  }, [conversationId, addContextRef]);

  const onUnavailableSkill = useCallback(
    (item: import('@/features/chat/palette/command-palette.types').SkillPaletteItem) => {
      const reason = item.availability.status === 'agent-denied'
        ? m.chat.commandPalette.skillAgentDeniedReason
        : m.chat.commandPalette.skillDisabledReason;
      const message = interpolate(m.chat.commandPalette.skillUnavailableMessage, {
        name: item.name,
        agent: currentAgentId || 'main',
        reason,
      });
      if (item.availability.status === 'agent-denied' && window.confirm(`${message}\n\n${m.chat.commandPalette.skillAddToAllowlistConfirm}`)) {
        void addSkillToAgentAllowlist(currentAgentId, item.canonicalName, conversationId).catch((err) => {
          window.alert(err instanceof Error ? err.message : String(err));
        });
        return;
      }
      window.alert(message);
    },
    [currentAgentId, m.chat.commandPalette, conversationId],
  );

  const editor = useComposerEditor({
    capabilities: personal ? PERSONAL_COMPOSER_CAPABILITIES : CHAT_COMPOSER_CAPABILITIES,
    disabled,
    agentId: currentAgentId,
    externalAgentId,
    conversationId,
    autoFocusKey: conversationId,
    welcomeDraftSeed,
    onExternalTextReplace,
    shouldSyncSelectionRef,
    resolveContextRef,
  });

  const attachmentHandoffId = embeddedAttachmentHandoffId ?? searchParams.get('attachmentHandoff');

  useEffect(() => {
    if (!attachmentHandoffReady || !attachmentHandoffId) return;
    const file = takeComposerAttachmentHandoff(attachmentHandoffId);
    // Replacing the /new URL invalidates the active project preparation.
    if (conversationId && !embeddedAttachmentHandoffId) {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete('attachmentHandoff');
          return next;
        },
        { replace: true, state: locationState },
      );
    }
    if (!file) return;
    void att.processFiles([file]).then(() => editor.editorRef.current?.focus({ preventScroll: true }));
  }, [attachmentHandoffReady, attachmentHandoffId, embeddedAttachmentHandoffId, att.processFiles, editor.editorRef, conversationId, locationState, setSearchParams]);

  const { onUserTextCommitted, onWireInputClearWalk, tryInputHistoryArrow } =
    useComposerInputHistoryWalk({
      conversationId,
      editorRef: editor.editorRef,
      valueRef: editor.valueRef,
      resetEditor: editor.resetEditor,
      onWireInput: editor.onWireInput,
    });
  const [escAbortArmed, setEscAbortArmed] = useState(false);
  const escAbortArmedRef = useRef(false);
  const escAbortTimerRef = useRef<number | null>(null);
  const clearEscAbortArm = useCallback(() => {
    if (escAbortTimerRef.current !== null) {
      window.clearTimeout(escAbortTimerRef.current);
      escAbortTimerRef.current = null;
    }
    escAbortArmedRef.current = false;
    setEscAbortArmed(false);
  }, []);

  const onComposerWireInput = useCallback((wire: string, caret: number) => {
    clearEscAbortArm();
    onWireInputClearWalk(wire, caret);
    if (personal && findPromptSlots(wire).length === 0) {
      setSlotState((current) => (current ? null : current));
    }
    const document = parseUserTurnDocument(wire);
    const inlineIds = new Set(document ? userTurnDocumentRefIds(document) : []);
    const current = contextRefsRef.current;
    const next = current.filter(ref => !ref.refId || inlineIds.has(ref.refId));
    if (next.length !== current.length) {
      contextRefsRef.current = next;
      setContextRefs(next);
    }
  }, [clearEscAbortArm, onWireInputClearWalk, personal, setContextRefs]);

  const agentRunActive = useSidebarSessionAgentRun(conversationId ?? '');
  const stoppingRun = stopping || inputControl?.phase === 'stopping';
  const runBusy = sending || streaming || agentRunActive || inputControl?.phase === 'running' || stoppingRun;
  busyRef.current = runBusy;

  const armOrAbortOnEscape = useCallback(() => {
    if (stoppingRun) return;
    if (escAbortArmedRef.current) {
      clearEscAbortArm();
      onAbort();
      return;
    }
    escAbortArmedRef.current = true;
    setEscAbortArmed(true);
    if (escAbortTimerRef.current !== null) window.clearTimeout(escAbortTimerRef.current);
    escAbortTimerRef.current = window.setTimeout(() => {
      escAbortTimerRef.current = null;
      escAbortArmedRef.current = false;
      setEscAbortArmed(false);
    }, 1500);
  }, [clearEscAbortArm, onAbort, stoppingRun]);

  useEffect(() => () => clearEscAbortArm(), [clearEscAbortArm]);

  const openReviewLauncher = useCallback(() => {
    if (busyRef.current) return;
    setReviewOpen(true);
  }, []);

  const sendReviewCommand = useCallback(
    (command: string) => {
      commitAcceptedSend(onSendRef.current(command, undefined, thinkingLevelRef.current, contextRefs), (targetConversationId) => {
        onUserTextCommitted?.(command, targetConversationId);
        setContextRefs([]);
      });
    },
    [contextRefs, onUserTextCommitted, setContextRefs],
  );

  const pickers = useComposerPickers({
    capabilities: personal ? PERSONAL_COMPOSER_CAPABILITIES : CHAT_COMPOSER_CAPABILITIES,
    conversationId,
    editorValue: editor.value,
    editorCursor: editor.cursor,
    isComposing: editor.isComposing,
    runBusy,
    thinkingLevel,
    editorRef: editor.editorRef,
    valueRef: editor.valueRef,
    resetEditor: editor.resetEditor,
    clearAttachments: att.clearAttachments,
    onSend,
    onUserTextCommitted,
    onChatAgentChange,
    currentAgentId,
    prepareSession: prepareContextSession,
    contextRefs,
    onAddContextRef: addContextRef,
    onUnavailableSkill,
    onReviewLauncher: openReviewLauncher,
    onOpenDevicePairing: () => setDevicePairingOpen(true),
    onAddPendingFollowUp,
    onAbort,
    pendingFollowUpsCount: pendingFollowUps.length,
    maxPendingFollowUps: MAX_PENDING_FOLLOW_UPS,
    clearContextRefs: () => setContextRefs([]),
    commandPalettePanelRef,
  });

  shouldSyncSelectionRef.current = pickers.shouldSyncSelection;

  const voice = useVoiceDictation({
    disabled: disabled || call.active,
    chat: m.chat,
    onTranscript: (text) => {
      const prev = editor.valueRef.current;
      const next = appendTranscriptToDraft(prev, text);
      editor.resetEditor({ nextText: next, caretOffset: next.length, focus: true });
    },
  });
  const {
    phase: voicePhase,
    voiceActive,
    startVoiceInput,
    cancelVoiceInput: cancelVoiceCapture,
    confirmVoiceInput,
    retryVoiceInput,
  } = voice;

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const editorHidden = voiceActive && voicePhase !== 'error';
      if (!shouldRouteGlobalComposerPaste(event, { disabled, editorHidden })) return;

      const action = resolveComposerPaste(event.clipboardData);
      if (!action) return;

      event.preventDefault();
      editor.focusForExternalPaste();
      void applyComposerPaste(action, {
        processFiles: att.processFiles,
        processPastedText: att.processPastedText,
        insertText: (text) => insertComposerText(editor.editorRef.current, text, editor.adjustHeight),
        onUnsupportedFiles: () =>
          showComposerNotification('warning', m.chat.clipboardFileTypeUnsupported),
      });
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [
    att.processFiles,
    att.processPastedText,
    disabled,
    editor.adjustHeight,
    editor.editorRef,
    editor.focusForExternalPaste,
    m.chat.clipboardFileTypeUnsupported,
    voiceActive,
    voicePhase,
  ]);

  useEffect(() => {
    const toggleVoiceInput = (event?: Event) => {
      const detail = (event as CustomEvent<{ target?: VoiceInputShortcutTarget; action?: 'toggle' | 'press' | 'release' }> | undefined)?.detail;
      if (detail?.target && detail.target !== 'chat') return;
      event?.preventDefault();
      if (disabled) return;
      const action = detail?.action ?? 'toggle';
      const pendingStartup = voicePhase === 'requesting' || voicePhase === 'connecting' || voicePhase === 'starting';
      if (action === 'release') {
        if (voicePhase === 'recording') confirmVoiceInput();
        else if (pendingStartup) cancelVoiceCapture();
        return;
      }
      if (voicePhase === 'recording') {
        if (action === 'toggle') confirmVoiceInput();
        return;
      }
      if (pendingStartup) {
        if (action === 'toggle') cancelVoiceCapture();
        return;
      }
      if (voicePhase === 'idle') {
        editor.editorRef.current?.focus({ preventScroll: true });
        void startVoiceInput();
      } else if (voicePhase === 'error') {
        editor.editorRef.current?.focus({ preventScroll: true });
        retryVoiceInput();
      }
    };
    const cancelVoiceInput = (event: Event) => {
      const target = (event as CustomEvent<{ target?: VoiceInputShortcutTarget }>).detail?.target;
      if ((target && target !== 'chat') || !voiceActive) return;
      event.preventDefault();
      cancelVoiceCapture();
      editor.editorRef.current?.focus({ preventScroll: true });
    };

    window.addEventListener(VOICE_INPUT_TOGGLE_EVENT, toggleVoiceInput);
    window.addEventListener(VOICE_INPUT_CANCEL_EVENT, cancelVoiceInput);
    const pendingTimer = window.setTimeout(() => {
      if (!takePendingVoiceInputToggle()) return;
      if (disabled) {
        queuePendingVoiceInputToggle();
        return;
      }
      toggleVoiceInput();
    }, 0);
    return () => {
      window.clearTimeout(pendingTimer);
      window.removeEventListener(VOICE_INPUT_TOGGLE_EVENT, toggleVoiceInput);
      window.removeEventListener(VOICE_INPUT_CANCEL_EVENT, cancelVoiceInput);
    };
  }, [
    cancelVoiceCapture,
    confirmVoiceInput,
    disabled,
    editor.editorRef,
    retryVoiceInput,
    startVoiceInput,
    voiceActive,
    voicePhase,
  ]);

  const clearEditFollowUpRef = useCallback(() => {
    lastLoadedEditFollowUpIdRef.current = null;
  }, []);

  const hasFinePointer = useMediaQuery('(hover: hover) and (pointer: fine)');
  const inlineNextTurnSuggestion = hasFinePointer || !onTouchNextTurnSuggestionChange;
  const suggestionEligible = nextTurnSuggestionsEnabled && !disabled && !sendDisabled && !runBusy
    && !editingFollowUpId && !editingUserTurnId && !voice.voiceActive && !editor.isComposing
    && editor.value.length === 0 && pendingFollowUps.length === 0;
  const nextTurn = useNextTurnSuggestion({ conversationId, agentId: currentAgentId,
    locale: language, enabled: nextTurnSuggestionsEnabled, draftText: editor.value, canShow: suggestionEligible });
  const acceptNextTurnSuggestion = () => {
    if (!suggestionEligible || editor.valueRef.current.length > 0) return false;
    const text = nextTurn.accept();
    if (!text) return false;
    editor.resetEditor({ nextText: text, focus: true });
    return true;
  };

  const draftGateway = useGatewayStore(state => state.conversationId);
  const draftScope = useMemo(() => ({ gatewayIdentity: draftGateway, conversationId, unboundDraftKey }), [draftGateway, conversationId, unboundDraftKey]);
  const editDrafts = useRef(new Map<string, ComposerDraft>());
  const previousEditorKey = useRef('compose');
  const currentMode = composerMode ?? (editingFollowUpId
    ? { kind: 'editFollowUp' as const, inputId: editingFollowUpId, version: 0 } : { kind: 'compose' as const });
  const editorKey = currentMode.kind === 'editTurn' ? `turn:${currentMode.turnId}`
    : currentMode.kind === 'editFollowUp' ? `input:${currentMode.inputId}` : 'compose';
  useLayoutEffect(() => { editDrafts.current.clear(); previousEditorKey.current = 'compose'; }, [draftScope]);
  usePersistedComposer(conversationId, editor, att, contextRefs, setContextRefs, {
    ready: onComposerHydrated,
    snapshot: () => ({ mode: currentMode, drafts: Object.fromEntries(editDrafts.current) }),
    restore: saved => {
      editDrafts.current = new Map(Object.entries(saved.drafts));
      previousEditorKey.current = saved.mode.kind === 'editTurn' ? `turn:${saved.mode.turnId}`
        : saved.mode.kind === 'editFollowUp' ? `input:${saved.mode.inputId}` : 'compose';
      onRestoreEditor?.(saved.mode);
    },
  }, unboundDraftKey, getDraftHandoffTarget, shouldPreserveUnboundDraft);

  const replyToRef = useRef(replyTo);
  replyToRef.current = replyTo;

  const editNeedsPause = currentMode.kind !== 'compose' && Boolean(inputControl && !inputControl.paused);
  const actions = useComposerActions({
    chat: m.chat,
    runBusy, draftScope, queuePaused: inputControl?.paused,
    editingUserTurnId, blocked: disabled || sendDisabled || editNeedsPause || inputControl?.phase === 'stopping',
    onFinishUserEdit: onCancelUserMessageEdit, onFinishFollowUpEdit: onCancelEditFollowUp,
    voiceActive: voice.voiceActive,
    cancelVoiceInput: voice.cancelVoiceInput,
    editingFollowUpId,
    getTextValue: () => editor.valueRef.current,
    getAttachmentCount: () => att.attachmentsRef.current.length,
    wireAttachmentsPayload: att.wireAttachmentsPayload,
    getContextRefs: () => contextRefs,
    getReplyTo: () => replyToRef.current,
    getThinkingLevel: () => thinkingLevelRef.current,
    onSend,
    onDispatched: personal && onPersonalSendDispatched
      ? (receipt, draft) => {
          const source = editor.editorRef.current?.getBoundingClientRect();
          if (source) onPersonalSendDispatched(receipt, source, draft);
        }
      : undefined,
    onAddPendingFollowUp,
    onCommitEditFollowUp,
    pendingFollowUpsCount: pendingFollowUps.length,
    resetEditor: () => {
      setSlotState(null);
      editor.resetEditor();
    },
    clearAttachments: att.clearAttachments,
    clearContextRefs: () => setContextRefs([]),
    clearReplyTo: onClearReplyTo,
    clearEditFollowUpRef,
    onUserTextCommitted,
  });

  const openFollowUpInSideChat = useCallback((item: PendingFollowUp, preview: string) => {
    if (!conversationId || conversationId === 'new') return;
    useSideChatStore.getState().requestCreate(conversationId, [{
      id: item.id, type: 'text', text: preview, label: m.chat.followUpQueueHeading,
    }]);
  }, [conversationId, m.chat.followUpQueueHeading]);

  useLayoutEffect(() => {
    if (previousEditorKey.current === editorKey) return;
    editDrafts.current.set(previousEditorKey.current, { text: editor.valueRef.current,
      attachments: att.wireAttachmentsPayload(), contextRefs: contextRefsRef.current, thinkingLevel: thinkingLevelRef.current });
    previousEditorKey.current = editorKey;
    const row = currentMode.kind === 'editFollowUp' ? pendingFollowUps.find(item => item.id === currentMode.inputId) : undefined;
    if (row?.thinkingLevel && modelSupportsThinking) onThinkingChange(row.thinkingLevel);
    const draft: ComposerDraft | undefined = (currentMode.kind === 'compose' ? currentMode.draft : undefined) ?? editDrafts.current.get(editorKey) ?? (currentMode.kind === 'editTurn' ? currentMode.draft : row
      ? { text: row.text, attachments: row.attachments ?? [], contextRefs: row.contextRefs ?? [] } : undefined);
    if (draft?.thinkingLevel && modelSupportsThinking) onThinkingChange(draft.thinkingLevel);
    att.setAttachments(wireFollowUpAttachmentsToComposer(draft?.attachments ?? []));
    setContextRefs(draft?.contextRefs ?? []);
    editor.resetEditor({ nextText: draft?.text ?? '', focus: true });
  }, [editorKey, currentMode, pendingFollowUps, att, editor, setContextRefs]);


  const openFollowUpInComposer = useCallback(
    (id: string) => {
      onBeginEditFollowUp(id);
    },
    [onBeginEditFollowUp],
  );

  const sendTouchNextTurnSuggestionRef = useRef<() => void>(() => {});
  sendTouchNextTurnSuggestionRef.current = () => {
    if (!suggestionEligible || disabled || sendDisabled || editNeedsPause
      || editor.valueRef.current.length > 0 || att.attachmentsRef.current.length > 0 || contextRefsRef.current.length > 0) return;
    const text = nextTurn.accept();
    if (!text) return;
    editor.editorRef.current?.blur();
    void onSend(text, [], thinkingLevelRef.current);
  };
  const touchSuggestionDisabled = disabled || sendDisabled || editNeedsPause;
  useEffect(() => {
    if (!onTouchNextTurnSuggestionChange) return;
    if (!inlineNextTurnSuggestion && suggestionEligible && att.attachments.length === 0 && contextRefs.length === 0 && nextTurn.suggestion && !pickers.palette.open) {
      onTouchNextTurnSuggestionChange({
        id: nextTurn.suggestion.id,
        prompt: nextTurn.suggestion.prompt,
        disabled: touchSuggestionDisabled,
        onSend: () => sendTouchNextTurnSuggestionRef.current(),
      });
    } else {
      onTouchNextTurnSuggestionChange(null);
    }
    return () => onTouchNextTurnSuggestionChange(null);
  }, [
    att.attachments.length,
    contextRefs.length,
    inlineNextTurnSuggestion,
    nextTurn.suggestion,
    onTouchNextTurnSuggestionChange,
    pickers.palette.open,
    suggestionEligible,
    touchSuggestionDisabled,
  ]);

  const slotScopeKey = `${conversationId ?? ''}:${personal ? '1' : '0'}`;
  const [slotState, setSlotState] = useState<{ scopeKey: string; session: ActiveIdeaSlotSession } | null>(null);
  const activeSlotSession = slotState?.scopeKey === slotScopeKey ? slotState.session : null;

  const resolvedSlotSession = useMemo(
    () => (personal ? resolveActiveSlotSession(activeSlotSession, editor.value) : null),
    [activeSlotSession, editor.value, personal],
  );

  const handleApplyPersonalIdea = useCallback(
    (item: AssistantIdeaItem, directSend: boolean) => {
      if (item.navigateHref) {
        setSlotState(null);
        onNavigateToPath?.(item.navigateHref);
        return;
      }
      if (directSend && !disabled && !sendDisabled && !runBusy) {
        setSlotState(null);
        const source = editor.editorRef.current?.getBoundingClientRect();
        const dispatched = onSendRef.current(item.prompt, [], thinkingLevelRef.current, [], {
          submittedAt: performance.now(),
          onDispatched: onPersonalSendDispatched && source
            ? (receipt) => onPersonalSendDispatched(receipt, source, {
                text: item.prompt,
                attachments: [],
                contextRefs: [],
                thinkingLevel: thinkingLevelRef.current,
              })
            : undefined,
        });
        commitAcceptedSend(dispatched, (targetConversationId) => {
          editor.resetEditor();
          onClearReplyTo?.();
          onUserTextCommitted?.(item.prompt, targetConversationId);
        });
        return;
      }
      const matches = findPromptSlots(item.prompt);
      if (item.slots?.length && matches.length > 0) {
        const initIdx = Math.min(
          initialSlotIndex(item.prompt),
          item.slots.length - 1,
          matches.length - 1,
        );
        const range = getSlotSelectionRange(item.prompt, initIdx);
        setSlotState({ scopeKey: slotScopeKey, session: { item, slotIndex: initIdx } });
        editor.resetEditor({
          nextText: item.prompt,
          caretOffset: range?.start ?? item.prompt.length,
          selectionEnd: range?.end,
          focus: true,
        });
      } else {
        setSlotState(null);
        editor.resetEditor({ nextText: item.prompt, focus: true });
      }
    },
    [disabled, editor, onClearReplyTo, onNavigateToPath, onPersonalSendDispatched, onUserTextCommitted, runBusy, sendDisabled, slotScopeKey],
  );

  const handleSelectPersonalSlotOption = useCallback(
    (option: string) => {
      const current = resolveActiveSlotSession(activeSlotSession, editor.valueRef.current);
      if (!current?.item.slots?.length) {
        setSlotState(null);
        return;
      }
      const replaced = replaceSlotAt(editor.valueRef.current, current.slotIndex, option);
      if (!replaced) {
        setSlotState(null);
        return;
      }
      const nextMatches = findPromptSlots(replaced.nextText);
      const total = Math.min(current.item.slots.length, nextMatches.length);
      if (current.slotIndex + 1 < total) {
        const nextIdx = current.slotIndex + 1;
        const range = getSlotSelectionRange(replaced.nextText, nextIdx);
        setSlotState({ scopeKey: slotScopeKey, session: { item: current.item, slotIndex: nextIdx } });
        editor.resetEditor({
          nextText: replaced.nextText,
          caretOffset: range?.start ?? replaced.caretOffset,
          selectionEnd: range?.end,
          focus: true,
        });
      } else {
        setSlotState(null);
        editor.resetEditor({
          nextText: replaced.nextText,
          caretOffset: replaced.nextText.length,
          focus: true,
        });
      }
    },
    [activeSlotSession, editor, slotScopeKey],
  );

  const cyclePersonalIdeaSlot = useCallback(
    (direction: 1 | -1) => {
      const current = resolveActiveSlotSession(activeSlotSession, editor.valueRef.current);
      if (!current?.item.slots?.length) return false;
      const matches = findPromptSlots(editor.valueRef.current);
      const total = Math.min(current.item.slots.length, matches.length);
      if (total <= 1) return false;
      const nextIdx = nextSlotIndex(current.slotIndex, total, direction);
      const range = getSlotSelectionRange(editor.valueRef.current, nextIdx);
      if (!range) return false;
      setSlotState({ scopeKey: slotScopeKey, session: { item: current.item, slotIndex: nextIdx } });
      editor.resetEditor({
        nextText: editor.valueRef.current,
        caretOffset: range.start,
        selectionEnd: range.end,
        focus: true,
      });
      return true;
    },
    [activeSlotSession, editor, slotScopeKey],
  );

  const dismissPersonalIdeaSlot = useCallback(() => {
    if (!resolveActiveSlotSession(activeSlotSession, editor.valueRef.current)) return false;
    setSlotState(null);
    return true;
  }, [activeSlotSession, editor.valueRef]);

  const kbdRef = useRef({} as ComposerKbdContext);

  kbdRef.current = {
    adapters: pickers.adapters,
    send: actions.send,
    runBusy,
    pendingFollowUpsCount: pendingFollowUps.length,
    submitFollowUp: actions.queueDraft,
    onEscapeWhileRunning: !stoppingRun && !personal ? armOrAbortOnEscape : undefined,
    editingFollowUpId,
    editingUserTurnId, onCancelUserMessageEdit,
    onCancelEditFollowUp,
    hasReplyTo: Boolean(replyTo),
    onClearReplyTo,
    attachmentsLen: att.attachments.length,
    contextRefsLen: contextRefs.length,
    isComposing: editor.isComposing,
    valueRef: editor.valueRef,
    adjustHeight: editor.adjustHeight,
    editorRef: editor.editorRef,
    tryInputHistoryArrow,
    cycleIdeaSlot: personal ? cyclePersonalIdeaSlot : undefined,
    onDismissIdeaSlot: personal ? dismissPersonalIdeaSlot : undefined,
    acceptEmptySuggestion:
      inlineNextTurnSuggestion && nextTurn.suggestion && suggestionEligible ? acceptNextTurnSuggestion :
      !runBusy && !disabled && !sendDisabled && !editingUserTurnId && !voice.voiceActive && welcomeSuggestion && onAcceptWelcomeSuggestion
        ? () => {
            onAcceptWelcomeSuggestion(welcomeSuggestion);
            return true;
          }
        : undefined,
  };

  const runBusyState = runBusy && !editingFollowUpId && !editingUserTurnId;
  useEffect(() => {
    if (!runBusyState || stoppingRun || voice.voiceActive) clearEscAbortArm();
  }, [clearEscAbortArm, runBusyState, stoppingRun, voice.voiceActive]);
  useEffect(() => {
    if (personal || !runBusyState || stoppingRun || voice.voiceActive || pickers.palette.open || pickers.atPicker.open) return;
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target && editor.editorRef.current?.contains(target)) return;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      event.preventDefault();
      armOrAbortOnEscape();
    };
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [armOrAbortOnEscape, editor.editorRef, personal, pickers.atPicker.open, pickers.palette.open, runBusyState, stoppingRun, voice.voiceActive]);

  const editingMode: 'turn' | 'followUp' | null = editingFollowUpId ? 'followUp' : editingUserTurnId ? 'turn' : null;
  const editingFollowUpIndex = editingFollowUpId
    ? pendingFollowUps.findIndex((item) => item.id === editingFollowUpId)
    : -1;
  const actionChat = { ...m.chat, sendMessage: editingFollowUpId ? m.chat.followUpSaveEdit
    : editingUserTurnId ? m.chat.userMessageReplaceSend : inputControl?.paused ? m.chat.sendThisMessage : m.chat.sendMessage };
  const hasDraft =
    Boolean(editor.value.trim()) || att.attachments.length > 0 || contextRefs.length > 0;
  const canSteer = hasDraft && Boolean(onAddPendingFollowUp);
  const canQueueFollowUp = hasDraft && Boolean(onAddPendingFollowUp);
  const formatSuggestionPlaceholder = (prompt: string) => {
    if (!hasFinePointer) return prompt;
    const displayPrompt = prompt.replace(/。+$/u, '');
    return `${displayPrompt} · ${m.chat.welcomeSpotlight.acceptSuggestionHint}`;
  };
  const contextualPlaceholder =
    !runBusyState && !editingFollowUpId && welcomeSuggestion
      ? formatSuggestionPlaceholder(welcomeSuggestion.prompt)
      : null;

  return (
    <div className="relative flex min-h-0 w-full flex-col">
      {conversationId ? <ConnectionActionBar key={conversationId} conversationId={conversationId} /> : null}
      {conversationId ? (
        <AsyncHandlesBar
          key={`async-${conversationId}`}
          conversationId={conversationId}
          onResumePrompt={!disabled && !sendDisabled ? (prompt) => { void submit(prompt); } : undefined}
        />
      ) : null}
      {!hasDraft && !runBusyState && !editingUserTurnId && !editingFollowUpId && !voice.voiceActive && welcomeIdeas ? welcomeIdeas : null}
      {composerContext ? <ComposerContextBar {...composerContext} conversationId={conversationId} disabled={(composerContext.disabled ?? disabled) || sending || streaming} /> : null}
      {personal && !composerContext && !editingUserTurnId && !editingFollowUpId && !voice.voiceActive ? (
        <AssistantIdeasTray
          language={language}
          isColdStart={personalColdStart}
          disabled={disabled}
          canDirectSend={!disabled && !sendDisabled && !runBusy}
          activeSlotSession={resolvedSlotSession}
          onApplyIdea={handleApplyPersonalIdea}
          onSelectSlotOption={handleSelectPersonalSlotOption}
          onDismissSlotSession={() => setSlotState(null)}
          onRestoreEditorFocus={() => editor.editorRef.current?.focus({ preventScroll: true })}
        />
      ) : null}
    <ComposerFrame
      className={personal ? 'rounded-[1.65rem]' : undefined}
      dragging={att.isDragging}
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes('Files') || hasWorkspaceFileDrag(e.dataTransfer)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          att.setIsDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.relatedTarget === null) att.setIsDragging(false);
      }}
      onDrop={async (e) => {
        e.preventDefault();
        att.setIsDragging(false);
        const files = e.dataTransfer?.files;
        if (files?.length) {
          if (onDropWorkspaceFolder && isSingleDroppedDirectory(e.dataTransfer)) {
            const folderPath = window.electronAPI?.file?.getPathForFile?.(files[0])?.trim();
            if (folderPath) {
              await onDropWorkspaceFolder(folderPath);
              return;
            }
          }
          await att.processFiles(Array.from(files));
          return;
        }
        const workspaceFile = readWorkspaceFileDrag(e.dataTransfer);
        if (!workspaceFile) return;
        try {
          const blob = await fetchWorkspaceFileBlob(workspaceFile.path, {
            conversationId: workspaceFile.conversationId,
            agentId: workspaceFile.agentId,
            projectId: workspaceFile.projectId,
          });
          const inferredMime = inferMimeTypeFromFileName(workspaceFile.name);
          const mimeType = blob.type && blob.type !== 'application/octet-stream'
            ? blob.type
            : inferredMime;
          await att.processFiles([
            new File([blob], workspaceFile.name, { type: mimeType }),
          ]);
        } catch {
          showComposerNotification('error', m.chat.attachmentLoadFailed, { name: workspaceFile.name });
        }
      }}
    >
      {att.isDragging ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-accent-soft/80 text-sm font-medium text-accent-fg backdrop-blur-[1px]">
          {m.chat.dropFiles}
        </div>
      ) : null}

      {stoppingForEdit && !editingUserTurnId && !editingFollowUpId ? (
        <div
          role="status"
          aria-live="polite"
          data-stopping-for-edit
          className="flex shrink-0 items-center gap-2 border-b border-edge-subtle bg-accent-soft/30 px-4 py-2 text-xs text-fg-muted"
        >
          <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-fg" aria-hidden />
          <span>{m.chat.inputStoppingForEdit}</span>
        </div>
      ) : null}

      {editNeedsPause ? (
        <div className="flex items-center justify-between gap-3 border-b border-edge-subtle px-4 py-2 text-xs text-fg-muted">
          <span>{m.chat.editQueueResumed}</span>
          <button
            type="button"
            disabled={disabled || sendDisabled}
            className="shrink-0 font-medium text-accent-fg hover:underline disabled:opacity-40"
            onClick={() => onReacquireEdit?.({ text: editor.valueRef.current, attachments: att.wireAttachmentsPayload(), contextRefs: contextRefsRef.current })}
          >
            {m.chat.editPauseAgain}
          </button>
        </div>
      ) : null}

      {inputControl?.paused && !editingUserTurnId && !editingFollowUpId && !stoppingForEdit
        && (pendingFollowUps.length > 0 || inputControl.reviewRequired) ? (
        <div className="flex items-center justify-between gap-3 border-b border-edge-subtle px-4 py-2 text-xs text-fg-muted">
          <span>
            {inputControl.phase === 'stopping'
              ? m.chat.inputStopping
              : inputControl.reviewRequired
                ? m.chat.queueReviewRequired
                : pendingFollowUps.length > 0
                  ? m.chat.queuePausedCount.replace('{count}', String(pendingFollowUps.length))
                  : m.chat.queuePaused}
          </span>
          <button
            type="button"
            disabled={disabled || sendDisabled || inputControl.phase !== 'idle'}
            className="shrink-0 font-medium text-accent-fg hover:underline disabled:opacity-40"
            onClick={onResumeQueue}
          >
            {m.chat.queueResume}
          </button>
        </div>
      ) : null}

      <SessionPreparationStatus conversationId={conversationId} />

      {pendingFollowUps.length > 0 ? (
        <div className="max-h-[min(30vh,11rem)] shrink-0 overflow-y-auto overflow-x-hidden border-b border-edge-subtle/80 [scrollbar-gutter:stable] dark:border-edge-subtle/70">
          <ChatPendingFollowUpStack
            items={pendingFollowUps}
            disabled={disabled || sendDisabled || Boolean(editingUserTurnId || editingFollowUpId)}
            editingFollowUpId={editingFollowUpId}
            onEditInComposer={openFollowUpInComposer}
            onRemove={onPendingFollowUpRemove}
            onMove={onPendingFollowUpMove}
            onReorder={onPendingFollowUpReorder}
            onSteer={onPendingFollowUpSteer}
            onSendSingle={onPendingFollowUpSend}
            queuePaused={inputControl?.paused}
            queueIdle={inputControl?.phase === 'idle'}
            steeringBusyId={steeringFollowUpId}
            onOpenSideChat={conversationId && conversationId !== 'new' ? openFollowUpInSideChat : undefined}
          />
        </div>
      ) : null}

      {currentMode.kind === 'editFollowUp' && pendingFollowUps.some(row => row.id === currentMode.inputId && row.version !== currentMode.version) ? (
        <div className="border-b border-edge-subtle px-4 py-2 text-xs text-fg-muted">
          <p>{m.chat.followUpEditConflict}</p>
          <p className="my-1 max-h-20 overflow-auto whitespace-pre-wrap">{pendingFollowUps.find(row => row.id === currentMode.inputId)?.text}</p>
          <button type="button" disabled={sendDisabled} className="font-medium text-accent-fg hover:underline" onClick={() => onBeginEditFollowUp(currentMode.inputId)}>
            {m.chat.followUpKeepMyEdit}
          </button>
        </div>
      ) : null}

      {editingUserTurnId || editingFollowUpId ? (
        <div
          data-composer-edit-banner={editingFollowUpId ? 'followUp' : 'turn'}
          className="flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle bg-accent-soft/40 px-4 py-2 text-xs text-fg-muted"
        >
          <span className="min-w-0 truncate">
            {editingUserTurnId
              ? m.chat.userMessageEditing
              : editingFollowUpIndex >= 0
                ? interpolate(m.chat.followUpEditingRow, { index: editingFollowUpIndex + 1 })
                : m.chat.inputPlaceholderSteeringEdit}
          </span>
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              disabled={sendDisabled}
              className="text-fg-muted hover:text-fg hover:underline disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              onClick={() => onRestoreEditor?.({
                kind: 'compose',
                draft: {
                  text: editor.valueRef.current,
                  attachments: att.wireAttachmentsPayload(),
                  contextRefs: contextRefsRef.current,
                },
              })}
            >
              {m.chat.editAsNewMessage}
            </button>
            <button
              type="button"
              className="font-medium text-accent-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              onClick={editingUserTurnId ? onCancelUserMessageEdit : onCancelEditFollowUp}
            >
              {m.chat.userMessageEditCancel}
            </button>
          </div>
        </div>
      ) : null}

      {!editingUserTurnId && !editingFollowUpId ? (
        <ComposerReplyBar
          replyTo={replyTo}
          chatLabels={m.chat}
          onClear={() => onClearReplyTo?.()}
        />
      ) : null}

      <ComposerAttachmentChips
        attachments={att.attachments}
        conversationId={conversationId}
        topPadded={pendingFollowUps.length > 0}
        onRemove={att.removeAttachment}
      />

      <ComposerContextChips
        refs={contextRefs.filter(ref => !ref.refId)}
        label={m.chat.commandPalette.contextLabel}
        onRemove={(sourceId) => setContextRefs((current) => current.filter((ref) => ref.sourceId !== sourceId))}
      />
      {pageContextPreview}


      <div className={personal ? 'flex min-h-0 shrink-0 items-end gap-1 px-1.5 py-1.5 sm:px-2' : 'flex min-h-0 shrink-0 flex-col'}>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={async (e) => {
            const files = e.target.files;
            if (files) await att.processFiles(Array.from(files));
            e.target.value = '';
          }}
        />

        {personal && !voice.voiceActive && <AssistantComposerAttachButton
          disabled={disabled || sendDisabled}
          attachmentCount={att.attachments.length}
          maxAttachments={MAX_CHAT_ATTACHMENTS}
          chat={m.chat}
          onPickFiles={() => fileInputRef.current?.click()}
          addActions={addActions}
        />}

        <div
          className={personal ? 'relative min-w-0 flex-1 px-1' : cn('relative px-4 pb-0 pt-1 @max-[30rem]/composer:px-3', att.attachments.length > 0 && 'pt-2')}
        >
          <AtMentionPicker
            open={pickers.atPicker.open}
            anchorRef={editor.editorRef}
            items={pickers.atPicker.items}
            selectedIndex={pickers.atPicker.selectedIndex}
            loading={pickers.atPicker.loading}
            query={pickers.atPicker.query}
            noResults={pickers.atPicker.error ?? m.chat.atMention.noResults}
            conversationId={conversationId}
            recentLabel={m.chat.atMention.recentBadge}
            sectionLabels={{
              file: m.chat.atMention.files,
              endpoint: m.chat.atMention.endpoints,
              note: m.chat.atMention.notes,
              session: m.chat.atMention.chats,
              skill: m.chat.atMention.skills,
              agent: m.chat.atMention.agents,
              browser_tab: m.chat.atMention.browserTabs,
            }}
            ariaLabel={m.chat.atMention.placeholder}
            onSelectItem={pickers.applyAtMention}
          />
          <CommandPalette
            open={pickers.palette.open}
            anchorRef={editor.editorRef}
            panelRef={commandPalettePanelRef}
            sections={pickers.palette.loadError ? [] : pickers.palette.sections}
            flatItems={pickers.palette.loadError ? [] : pickers.palette.flatItems}
            loading={pickers.palette.loading}
            failedKinds={pickers.palette.failedKinds}
            selectedIndex={pickers.palette.selectedIndex}
            noResults={pickers.palette.loadError ?? m.chat.commandPalette.noResults}
            sectionLoadFailedLabel={m.chat.commandPalette.sectionLoadFailed}
            query={pickers.palette.query}
            skillsLabel={m.chat.commandPalette.skillsSection}
            commandsLabel={m.chat.commandPalette.commandsSection}
            agentsLabel={m.chat.commandPalette.agentsSection}
            currentAgentId={currentAgentId}
            currentBadgeLabel={m.chat.commandPalette.currentBadge}
            runBusy={runBusy}
            pendingFollowUpsCount={pendingFollowUps.length}
            maxPendingFollowUps={MAX_PENDING_FOLLOW_UPS}
            queueBadgeLabel={m.chat.commandPalette.queueBadge}
            queueFullBadgeLabel={m.chat.commandPalette.queueFullBadge}
            queueFullTooltip={m.chat.commandPalette.queueFullTooltip}
            skillUnavailableLabel={m.chat.commandPalette.skillUnavailableBadge}
            skillAgentDeniedLabel={m.chat.commandPalette.skillAgentDeniedBadge}
            skillSourceLabels={{
              builtin: m.chat.commandPalette.sourceBuiltin,
              workspace: m.chat.commandPalette.sourceWorkspace,
              global: m.chat.commandPalette.sourceGlobal,
              extra: m.chat.commandPalette.sourceExtra,
            }}
            onSelectItem={pickers.applyPalette}
          />
          {voice.voiceActive ? (
            <ComposerVoiceInputBar
              phase={voice.phase}
              elapsedLabel={voice.elapsedLabel}
              recordedDictation={voice.recordedDictation}
              audioLevel={voice.audioLevel}
              partialTranscript={voice.partialTranscript}
              finalTranscript={voice.finalTranscript}
              error={voice.error}
              settingsRequired={voice.settingsRequired}
              disabled={disabled}
              chat={m.chat}
              onCancel={voice.cancelVoiceInput}
              onConfirm={voice.confirmVoiceInput}
              onRetry={voice.retryVoiceInput}
            />
          ) : null}
          <ChatComposerInput
            editorRef={editor.editorRef}
            disabled={disabled}
            hidden={voice.voiceActive && voice.phase !== 'error'}
            compact={personal}
            isEmpty={editor.value.length === 0}
            ariaLabel={placeholder ?? m.chat.inputPlaceholder}
            placeholder={
              (inlineNextTurnSuggestion && suggestionEligible && nextTurn.suggestion
                ? formatSuggestionPlaceholder(nextTurn.suggestion.prompt) : null)
              ?? (replyTo && !editingUserTurnId && !editingFollowUpId ? m.chat.replyToPlaceholder : null)
              ?? placeholder ?? contextualPlaceholder ?? (stoppingRun
                ? (stoppingForEdit ? m.chat.inputStoppingForEdit : m.chat.inputStopping)
                : runBusyState
                  ? m.chat.inputPlaceholderSteering
                  : editingFollowUpId
                    ? m.chat.inputPlaceholderSteeringEdit
                    : m.chat.inputPlaceholder)
            }
            onWireInput={onComposerWireInput}
            adjustHeight={editor.adjustHeight}
            processFiles={att.processFiles}
            processPastedText={att.processPastedText}
            setIsComposing={editor.setIsComposing}
            kbdRef={kbdRef}
            chatMessages={m.chat}
          />
        </div>

        {personal ? <AssistantComposerActions
          disabled={disabled || sendDisabled || editNeedsPause}
          voiceActive={voice.voiceActive}
          hasDraft={hasDraft}
          chat={actionChat}
          onStartVoiceInput={voice.startVoiceInput}
          onSend={actions.send}
        /> : <ComposerToolbar
          disabled={disabled}
          sendDisabled={sendDisabled || editNeedsPause}
          sending={sending}
          streaming={streaming}
          runBusy={runBusyState}
          stopping={stoppingRun}
          chat={actionChat}
          hasDraft={hasDraft}
          canSteer={canSteer}
          canQueueFollowUp={canQueueFollowUp}
          editingMode={editingMode}
          escAbortArmed={escAbortArmed}
          attachmentCount={att.attachments.length}
          maxAttachments={MAX_CHAT_ATTACHMENTS}
          onPickFiles={() => fileInputRef.current?.click()}
          addActions={addActions}
          thinkingLevel={thinkingLevel}
          onThinkingChange={onThinkingChange}
          voiceActive={voice.voiceActive}
          onStartVoiceInput={voice.startVoiceInput}
          voiceConversationEnabled={Boolean(conversationId || prepareVoiceSession)}
          onStartVoiceConversation={() => {
            if (preparingCallRef.current) return;
            if (conversationId) { call.open({ conversationId, name: voiceAgentName || currentAgentId || 'xopc', taskId: voiceTaskId }); return; }
            if (!prepareVoiceSession) return;
            preparingCallRef.current = true;
            void prepareVoiceSession().then((key) => {
              if (key) return call.open({ conversationId: key, name: voiceAgentName || currentAgentId || 'xopc', taskId: voiceTaskId });
            })
              .catch((error: unknown) => showComposerNotification('error', error instanceof Error ? error.message : m.chat.callFailed))
              .finally(() => { preparingCallRef.current = false; });
          }}
          onSend={actions.send}
          onAbort={onAbort}
          onSteer={actions.steerDraft}
          onQueueFollowUp={actions.queueDraft}
          sessionModel={sessionModel}
          showModelSelector={showModelSelector}
          onModelChange={onModelChange}
          modelDisabled={modelDisabled}
          agentSelector={agentSelector}
          externalAgentId={externalAgentId}
          serviceTier={serviceTier}
          onServiceTierChange={onServiceTierChange}
          scheduleAvailable={Boolean(scheduleAvailable && conversationId)}
          schedule={schedule}
          conversationId={conversationId ?? undefined}
          preparedApprovalPolicy={preparedApprovalPolicy}
          onApprovePlan={conversationId && !sendDisabled ? async () => {
            await onSend(
              language === 'zh'
                ? '已批准计划，请按计划开始执行。'
                : 'Plan approved. Please proceed with execution.',
            );
          } : undefined}
          onOpenSchedule={conversationId ? () => {
            const draftText = editor.value.trim();
            dispatchOpenChatScheduleDialog({
              conversationId,
              initialTab: 'config',
              ...(draftText ? { prefill: { prompt: draftText } } : {}),
            });
          } : undefined}
        />}
      </div>
      <ReviewLauncherDialog
        open={reviewOpen}
        conversationId={conversationId}
        disabled={disabled || runBusyState}
        chat={m.chat}
        onClose={() => setReviewOpen(false)}
        onSendCommand={sendReviewCommand}
      />
      <DevicePairingWizard
        open={devicePairingOpen}
        onOpenChange={setDevicePairingOpen}
      />
      <ConfirmDialog
        open={workspaceTrustPrompt !== null}
        title={m.chat.commandPalette.workspaceTrustTitle}
        description={interpolate(m.chat.commandPalette.workspaceTrustDescription, {
          path: workspaceTrustPrompt?.workspacePath ?? '',
        })}
        confirmLabel={workspaceTrustSaving
          ? m.chat.commandPalette.workspaceTrustSaving
          : m.chat.commandPalette.workspaceTrustConfirm}
        cancelLabel={m.chat.commandPalette.workspaceTrustCancel}
        onConfirm={trustWorkspace}
        onCancel={() => {
          setWorkspaceTrustPrompt(null);
          setWorkspaceTrustDismissedFor(conversationId);
        }}
      />
    </ComposerFrame>
    </div>
  );
});
