import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  AlignLeft,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  AudioLines,
  Check,
  ChevronDown,
  Code2,
  Eye,
  FileText,
  History,
  Loader2,
  Maximize2,
  Mic,
  MonitorSpeaker,
  MoreHorizontal,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import type { NoteRecording } from '@xopcai/gateway-contract';

import type { EditorTextSelection } from '@/components/editor-text-selection';
import { APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ProductAutomationFeedback } from '@/features/automations/product-automation-feedback';
import { pageContextDraftKey, pageContextDrafts } from '@/features/chat/context/page-context-draft';
import { SessionManager } from '@/features/chat/session/session-manager';
import type { WelcomeIdeaItem } from '@/features/chat/welcome/welcome-ideas';
import { useReadAloudStore } from '@/features/voice/read-aloud-store';
import { detectSpeechLanguage } from '@/features/voice/read-aloud-text';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { isElectron } from '@/lib/electron-env';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { useThemeStore } from '@/stores/theme-store';

import {
  deleteNote,
  getNote,
  getNoteSnapshot,
  openNoteChat,
  updateNote,
  type Note,
  type NoteSnapshot,
  type NoteSnapshotEntry,
} from './notes-api';
import { NoteFullscreenReader } from './note-fullscreen-reader';
import { NoteHistoryPanel } from './note-history-panel';
import { NoteImageLightboxProvider, useNoteImageLightbox } from './note-image-lightbox';
import { NoteMarkdownView, toggleMarkdownTaskAtIndex } from './note-markdown-view';
import { NoteOutlineDialog, NoteOutlinePopover, useNoteOutline } from './note-outline';
import { buildNoteReadAloudText } from './note-read-aloud';
import { NoteReadAloudControls } from './note-read-aloud-controls';
import { NoteSelectionActions } from './note-selection-actions';
import { NoteShareDialog } from './note-share-dialog';
import { NoteBacklinksSection, NoteTagBar } from './note-tag-bar';
import { isSystemAudioMixSupported, type NoteAudioCaptureMode } from './recordings/audio-capture-mixer';
import { NoteLiveRecorderBar } from './recordings/note-live-recorder-bar';
import { NotePostRecordSuggestions } from './recordings/note-post-record-suggestions';
import { deleteNoteRecording, listNoteRecordings, retryNoteTranscription } from './recordings/note-recordings-api';
import { NoteRecordingsBar, type PlaybackSeekRequest } from './recordings/note-recordings-bar';
import { NoteTranscriptDrawer } from './recordings/note-transcript-drawer';
import { useNoteRecorder } from './recordings/use-note-recorder';

type EditorMode = 'wysiwyg' | 'source' | 'preview';
type RightDrawerMode = 'ai' | 'transcript' | 'history' | null;

const loadBlockEditor = () => import('@/components/block-editor');
const loadMarkdownEditor = () => import('@/components/markdown/markdown-editor');

const NoteAssistantChat = lazy(() =>
  import('@/features/chat/chat-page').then((module) => ({ default: module.ChatPage })),
);
const BlockEditor = lazy(() => loadBlockEditor().then((m) => ({ default: m.BlockEditor })));
const MarkdownEditor = lazy(() => loadMarkdownEditor().then((m) => ({ default: m.MarkdownEditor })));

const TIMESTAMP_REF_RE = /\[(?:录音|Clip\s*)(\d+)\s*[·:]\s*(\d{1,2}):(\d{2})\]/i;

function EditorFallback() {
  return (
    <div className="flex h-full min-h-0 flex-col px-6 py-4" aria-busy>
      <div className="h-8 w-56 max-w-full animate-pulse rounded-md bg-surface-hover" />
      <div className="mt-6 h-4 w-11/12 animate-pulse rounded bg-surface-hover" />
      <div className="mt-3 h-4 w-9/12 animate-pulse rounded bg-surface-hover" />
      <div className="mt-3 h-4 w-10/12 animate-pulse rounded bg-surface-hover" />
    </div>
  );
}

export type NoteDetailPanelProps = {
  noteId: string;
  onBack: () => void;
  onSaved?: () => void;
  showBackButton?: boolean;
  backButtonClassName?: string;
  leadingHeaderAction?: ReactNode;
  managePageHeader?: boolean;
  clearHeaderOnCleanup?: boolean;
  onOpenSearch?: () => void;
  autoFocus?: boolean;
  autoStartRecording?: boolean;
  initialMode?: EditorMode;
  onAutoFocusConsumed?: () => void;
  onAutoRecordConsumed?: () => void;
};

export function NoteDetailPanel({
  noteId,
  onBack,
  onSaved,
  showBackButton = true,
  backButtonClassName,
  leadingHeaderAction,
  managePageHeader = true,
  clearHeaderOnCleanup = true,
  onOpenSearch,
  autoFocus = false,
  autoStartRecording = false,
  initialMode,
  onAutoFocusConsumed,
  onAutoRecordConsumed,
}: NoteDetailPanelProps) {
  const language = useLocaleStore((s) => s.language);
  const closeLabel = messages(language).notes.lightboxClose;

  return (
    <NoteImageLightboxProvider closeLabel={closeLabel}>
      <NoteDetailPanelInner
        key={noteId}
        noteId={noteId}
        onBack={onBack}
        onSaved={onSaved}
        showBackButton={showBackButton}
        backButtonClassName={backButtonClassName}
        leadingHeaderAction={leadingHeaderAction}
        managePageHeader={managePageHeader}
        clearHeaderOnCleanup={clearHeaderOnCleanup}
        onOpenSearch={onOpenSearch}
        autoFocus={autoFocus}
        autoStartRecording={autoStartRecording}
        initialMode={initialMode}
        onAutoFocusConsumed={onAutoFocusConsumed}
        onAutoRecordConsumed={onAutoRecordConsumed}
      />
    </NoteImageLightboxProvider>
  );
}

function NoteDetailPanelInner({
  noteId,
  onBack,
  onSaved,
  showBackButton = true,
  backButtonClassName,
  leadingHeaderAction,
  managePageHeader = true,
  clearHeaderOnCleanup = true,
  onOpenSearch,
  autoFocus = false,
  autoStartRecording = false,
  initialMode = 'wysiwyg',
  onAutoFocusConsumed,
  onAutoRecordConsumed,
}: NoteDetailPanelProps) {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const n = messages(language).notes;
  const contextLabels = messages(language).chat.pageContext;
  const navigate = useNavigate();
  const isDark = useThemeStore((s) => s.resolved) === 'dark';
  const { openImage } = useNoteImageLightbox();

  const [mode, setMode] = useState<EditorMode>(initialMode);
  const [rightDrawer, setRightDrawer] = useState<RightDrawerMode>(null);
  const [textSelection, setTextSelection] = useState<EditorTextSelection | null>(null);
  const dismissSelection = useCallback(() => setTextSelection(null), []);
  const [previewSnapshot, setPreviewSnapshot] = useState<NoteSnapshot | null>(null);
  const [populatedGen, setPopulatedGen] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reviewingConflict, setReviewingConflict] = useState(false);
  const [conflictingNote, setConflictingNote] = useState<Note | null>(null);
  const [title, setTitle] = useState('');
  const [sidePanelWidth, setSidePanelWidth] = useState(380);
  const [resizingDrawer, setResizingDrawer] = useState(false);

  const [openingChat, setOpeningChat] = useState(false);
  const [assistantBinding, setAssistantBinding] = useState<{
    noteId: string;
    gatewayUrl: string;
    gatewayToken?: string;
    conversationId: string;
  } | null>(null);
  const [assistantDraft, setAssistantDraft] = useState<{ id: number; text: string } | null>(null);
  const assistantGeneration = useRef(0);
  const gatewayUrl = useGatewayStore((state) => state.baseUrl);
  const gatewayToken = useGatewayStore((state) => state.conversationId);
  const assistantConversationId =
    assistantBinding?.noteId === noteId
    && assistantBinding.gatewayUrl === gatewayUrl
    && assistantBinding.gatewayToken === gatewayToken
      ? assistantBinding.conversationId
      : null;

  const [actionError, setActionError] = useState<string | null>(null);
  const [fullscreenReading, setFullscreenReading] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [shareNote, setShareNote] = useState<Note | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Multi-clip recording playback & post-recording suggestion strip
  const [justFinishedRecording, setJustFinishedRecording] = useState<NoteRecording | null>(null);
  const [playbackRequest, setPlaybackRequest] = useState<PlaybackSeekRequest | null>(null);
  const [activePlayback, setActivePlayback] = useState<{
    recordingId: string;
    positionMs: number;
    playing: boolean;
  } | null>(null);

  const titleComposingRef = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlightRef = useRef<Promise<Note | null> | null>(null);
  const pendingMarkdownRef = useRef<string | null>(null);
  const pendingTitleRef = useRef<string | null>(null);
  const pendingEditRevision = useRef<number | undefined>(undefined);
  const saveConflictRef = useRef(false);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const sidePanelShellRef = useRef<HTMLDivElement>(null);
  const sidePanelInnerRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const didAutoFocusRef = useRef<string | null>(null);
  const didAutoRecordRef = useRef<string | null>(null);
  const captureGeneration = useRef(0);
  const lastLoadedMarkdownRef = useRef<string>('');

  const [outlineRoot, setOutlineRoot] = useState<HTMLDivElement | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const { headings, current: currentHeading, wide: wideOutline, goTo: goToHeading } = useNoteOutline(outlineRoot);

  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);

  const { data: note, mutate, error: loadError } = useSWR(
    noteId ? ['note-detail', noteId] : null,
    () => getNote(noteId),
  );
  const { data: recordings = [], mutate: mutateRecordings } = useSWR<NoteRecording[]>(
    noteId ? ['note-recordings', noteId] : null,
    () => listNoteRecordings(noteId),
    { refreshInterval: clips => clips?.some(clip => clip.transcriptionStatus === 'transcribing') ? 3000 : 0 },
  );

  const finishedClip = recordings.find(clip => clip.id === justFinishedRecording?.id
    && clip.status === 'ready' && (!clip.transcriptionStatus || clip.transcriptionStatus === 'ready')
    && clip.transcriptText.trim());

  const recorder = useNoteRecorder({
    noteId,
    noteTitle: title || note?.title || null,
    language: zh ? 'zh' : 'en',
    onFinished: (finished) => {
      setJustFinishedRecording(finished);
      void mutateRecordings();
      void mutate();
      onSaved?.();
    },
  });

  // Auto-start recording when navigated with ?record=1
  useEffect(() => {
    if (
      !autoStartRecording
      || !note
      || recorder.isActive
      || recorder.isActiveElsewhere
      || didAutoRecordRef.current === noteId
    ) {
      return;
    }
    didAutoRecordRef.current = noteId;
    onAutoRecordConsumed?.();
    void recorder.start('microphone');
  }, [autoStartRecording, note, noteId, onAutoRecordConsumed, recorder]);

  useEffect(() => {
    assistantGeneration.current++;
    setRightDrawer(null);
    setAssistantBinding(null);
    setOpeningChat(false);
    setAssistantDraft(null);
    setJustFinishedRecording(null);
    setPlaybackRequest(null);
    setActivePlayback(null);
    setTextSelection(null);
    setTitle('');
    setPreviewSnapshot(null);
    setFullscreenReading(false);
    titleComposingRef.current = false;
    didAutoFocusRef.current = null;
    didAutoRecordRef.current = null;
    return () => {
      assistantGeneration.current++;
      captureGeneration.current += 1;
    };
  }, [noteId, gatewayUrl, gatewayToken]);

  useEffect(() => {
    setTextSelection(null);
  }, [mode]);

  const showRefreshError = useCallback(
    (error: unknown) => {
      setActionError(`${n.refreshFailed}: ${error instanceof Error ? error.message : n.quickCaptureFailedHint}`);
    },
    [n.quickCaptureFailedHint, n.refreshFailed],
  );

  useEffect(() => {
    if (!noteId) return undefined;
    const onNoteUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId?: string }>).detail;
      if (detail?.noteId === noteId) {
        void mutate().then((latest) => {
          if (
            latest
            && pendingMarkdownRef.current === null
            && latest.markdown !== lastLoadedMarkdownRef.current
          ) {
            lastLoadedMarkdownRef.current = latest.markdown;
            setPopulatedGen((c) => c + 1);
          }
        }).catch(showRefreshError);
        void mutateRecordings();
      }
    };
    window.addEventListener('note-updated', onNoteUpdated);
    return () => window.removeEventListener('note-updated', onNoteUpdated);
  }, [mutate, mutateRecordings, noteId, showRefreshError]);

  useEffect(() => {
    if (!note || saving || pendingTitleRef.current !== null || titleComposingRef.current) return;
    setTitle(note.title ?? '');
    if (pendingMarkdownRef.current === null) {
      lastLoadedMarkdownRef.current = note.markdown ?? '';
    }
  }, [note, saving]);

  useEffect(() => {
    if (!saving && pendingMarkdownRef.current === null && pendingTitleRef.current === null) {
      pendingEditRevision.current = note?.remoteVersion ?? 1;
    }
  }, [noteId, note?.remoteVersion, saving]);

  const attachTitleInput = useCallback(
    (element: HTMLInputElement | null) => {
      titleInputRef.current = element;
      if (!element || !autoFocus || didAutoFocusRef.current === noteId) return;
      window.requestAnimationFrame(() => {
        if (titleInputRef.current !== element || didAutoFocusRef.current === noteId) return;
        didAutoFocusRef.current = noteId;
        element.focus({ preventScroll: true });
        onAutoFocusConsumed?.();
      });
    },
    [autoFocus, noteId, onAutoFocusConsumed],
  );

  const stopNoteReading = useCallback(() => {
    const player = useReadAloudStore.getState();
    if (player.source?.type === 'note' && player.source.id === noteId) player.stop();
  }, [noteId]);

  const handleModeChange = useCallback(
    (nextMode: EditorMode) => {
      if (nextMode === mode) return;
      if (nextMode !== 'preview') stopNoteReading();
      setMode(nextMode);
    },
    [mode, stopNoteReading],
  );

  const persistEditorPatch = useCallback(
    async (patch: Partial<Note>, expectedRevision?: number) => {
      const expected = expectedRevision ?? pendingEditRevision.current ?? note?.remoteVersion ?? 1;
      const saved = await updateNote(noteId, patch, expected);
      pendingEditRevision.current = saved.remoteVersion ?? expected + 1;
      return saved;
    },
    [noteId, note?.remoteVersion],
  );

  const flushPendingSave = useCallback(
    async (reviewedRevision?: number): Promise<Note | null> => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = null;

      while (saveInFlightRef.current) {
        const saved = await saveInFlightRef.current;
        if (!saved || (pendingMarkdownRef.current === null && pendingTitleRef.current === null)) return saved;
      }
      if (saveConflictRef.current && reviewedRevision === undefined) return null;

      const markdown = pendingMarkdownRef.current;
      const pendingTitle = titleComposingRef.current ? null : pendingTitleRef.current;
      const patch: Partial<Note> = {};
      if (markdown !== null) patch.markdown = markdown;
      if (pendingTitle !== null) patch.title = pendingTitle;
      if (markdown === null && pendingTitle === null) return note ?? null;

      setSaving(true);
      setSaveError(null);
      const request = persistEditorPatch(patch, reviewedRevision)
        .then(async (saved) => {
          lastLoadedMarkdownRef.current = saved.markdown ?? '';
          await mutate(saved, { revalidate: false });
          saveConflictRef.current = false;
          if (pendingMarkdownRef.current === markdown) pendingMarkdownRef.current = null;
          if (pendingTitleRef.current === pendingTitle) pendingTitleRef.current = null;
          onSaved?.();
          return saved;
        })
        .catch((err: unknown) => {
          if (err instanceof Error && 'status' in err && err.status === 409) {
            saveConflictRef.current = true;
            setSaveError(n.saveConflict);
          } else {
            setSaveError(`${n.saveFailed}: ${err instanceof Error ? err.message : n.saveFailedHint}`);
          }
          return null;
        })
        .finally(() => {
          saveInFlightRef.current = null;
          setSaving(false);
        });
      saveInFlightRef.current = request;
      return request;
    },
    [mutate, n.saveConflict, n.saveFailed, n.saveFailedHint, note, onSaved, persistEditorPatch],
  );

  const flushPendingSaveRef = useRef(flushPendingSave);
  flushPendingSaveRef.current = flushPendingSave;

  useEffect(() => {
    return () => {
      void flushPendingSaveRef.current();
    };
  }, []);

  const scheduleSave = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void flushPendingSaveRef.current(), 600);
  }, []);

  const handleTitleChange = useCallback(
    (value: string) => {
      stopNoteReading();
      setTitle(value);
      pendingTitleRef.current = value;
      if (!titleComposingRef.current) scheduleSave();
    },
    [scheduleSave, stopNoteReading],
  );

  const finishTitleComposition = () => {
    titleComposingRef.current = false;
    if (pendingTitleRef.current !== null) scheduleSave();
  };

  const handleSave = useCallback(
    (content: string) => {
      stopNoteReading();
      pendingMarkdownRef.current = content;
      scheduleSave();
    },
    [scheduleSave, stopNoteReading],
  );

  const reviewConflict = async () => {
    setReviewingConflict(true);
    try {
      const latest = await getNote(noteId);
      if (!latest) throw new Error(n.saveConflictMissing);
      setConflictingNote(latest);
      setSaveError(n.saveConflict);
    } catch (error) {
      setSaveError(`${n.saveFailed}: ${error instanceof Error ? error.message : n.saveFailedHint}`);
    } finally {
      setReviewingConflict(false);
    }
  };

  const beforeAssistantSend = useCallback(async () => {
    if (saving) {
      setActionError(zh ? '笔记正在保存，请稍后发送。' : 'The note is saving. Please send again shortly.');
      return false;
    }
    const saved = await flushPendingSave();
    return Boolean(saved) && pendingMarkdownRef.current === null && pendingTitleRef.current === null;
  }, [flushPendingSave, saving, zh]);

  const handleOpenNoteChat = useCallback(
    async (forceNew = false, draftText?: string) => {
      setRightDrawer('ai');
      if (draftText) {
        setAssistantDraft({ id: Date.now(), text: draftText });
      }
      if (openingChat || (!forceNew && assistantConversationId)) return;
      const generation = ++assistantGeneration.current;
      setOpeningChat(true);
      setActionError(null);
      try {
        if (!(await beforeAssistantSend())) return;
        const result = await openNoteChat(noteId, { forceNew });
        if (generation !== assistantGeneration.current) return;
        setAssistantBinding({ noteId, gatewayUrl, gatewayToken, conversationId: result.conversationId });
        await mutate();
      } catch (err) {
        if (generation === assistantGeneration.current) {
          setActionError(`${n.chatOpenFailedTitle}: ${err instanceof Error ? err.message : n.chatOpenFailedMessage}`);
        }
      } finally {
        if (generation === assistantGeneration.current) setOpeningChat(false);
      }
    },
    [
      assistantConversationId,
      beforeAssistantSend,
      gatewayToken,
      gatewayUrl,
      mutate,
      n.chatOpenFailedMessage,
      n.chatOpenFailedTitle,
      noteId,
      openingChat,
    ],
  );

  const handleCaptureContext = useCallback(async () => {
    if (!note || openingChat || saving) return;
    setOpeningChat(true);
    setActionError(null);
    const gateway = useGatewayStore.getState();
    const generation = ++captureGeneration.current;
    const isCurrent = () =>
      captureGeneration.current === generation
      && useGatewayStore.getState().baseUrl === gateway.baseUrl
      && useGatewayStore.getState().conversationId === gateway.conversationId;
    try {
      const saved = await flushPendingSave();
      if (!saved || !isCurrent()) return;
      const draft = pageContextDrafts.capture({
        title: saved.title || saved.id,
        text: saved.markdown,
        resourceRefs: [{ kind: 'note', id: saved.id, revision: String(saved.remoteVersion ?? 1) }],
      });
      const session = await new SessionManager().createSession();
      if (!isCurrent()) return;
      const key = pageContextDraftKey(gateway.baseUrl, gateway.conversationId, session.key);
      if (!pageContextDrafts.put(key, draft)) throw new Error(contextLabels.unavailable);
      navigate(`/chat/${encodeURIComponent(session.key)}`);
    } catch {
      if (isCurrent()) setActionError(contextLabels.unavailable);
    } finally {
      if (captureGeneration.current === generation) setOpeningChat(false);
    }
  }, [contextLabels.unavailable, flushPendingSave, navigate, note, openingChat, saving]);

  const handleShare = useCallback(async () => {
    setActionError(null);
    const saved = await flushPendingSave();
    if (!saved) return;
    setShareNote(saved);
    setShareDialogOpen(true);
  }, [flushPendingSave]);

  const handleStatusUpdate = useCallback(
    async (nextStatus: 'inbox' | 'archived' | 'trashed') => {
      if (deleting || saving) return;
      setDeleting(true);
      setActionError(null);
      try {
        await flushPendingSave();
        await updateNote(noteId, { status: nextStatus });
        window.dispatchEvent(new CustomEvent('note-updated', { detail: { noteId } }));
        await mutate();
        onSaved?.();
        if (nextStatus === 'trashed') onBack();
      } catch (err) {
        setActionError(`${n.actionFailed}: ${err instanceof Error ? err.message : n.quickCaptureFailedHint}`);
      } finally {
        setDeleting(false);
      }
    },
    [deleting, flushPendingSave, mutate, n.actionFailed, n.quickCaptureFailedHint, noteId, onBack, onSaved, saving],
  );

  const handleDelete = useCallback(async () => {
    if (deleting || saving) return;
    setDeleteConfirmOpen(false);
    setDeleting(true);
    setActionError(null);
    stopNoteReading();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = null;
    pendingMarkdownRef.current = null;
    pendingTitleRef.current = null;
    try {
      await deleteNote(noteId);
      window.dispatchEvent(new CustomEvent('note-deleted', { detail: { noteId } }));
      onSaved?.();
      onBack();
    } catch (err) {
      setActionError(`${n.deleteFailed}: ${err instanceof Error ? err.message : n.quickCaptureFailedHint}`);
    } finally {
      setDeleting(false);
    }
  }, [deleting, n.deleteFailed, n.quickCaptureFailedHint, noteId, onBack, onSaved, saving, stopNoteReading]);

  const handleDeleteRecordingClip = useCallback(
    async (recordingId: string) => {
      const confirmed = window.confirm(
        language === 'zh'
          ? '确定删除这段录音及其转写文本吗？此操作无法撤销。'
          : 'Delete this recording clip and its transcript? This cannot be undone.',
      );
      if (!confirmed) return;
      try {
        await deleteNoteRecording(noteId, recordingId);
        if (justFinishedRecording?.id === recordingId) setJustFinishedRecording(null);
        await mutateRecordings();
        await mutate();
        onSaved?.();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    },
    [justFinishedRecording?.id, language, mutate, mutateRecordings, noteId, onSaved],
  );

  const handleStartRecording = useCallback(
    (captureMode: NoteAudioCaptureMode) => {
      setJustFinishedRecording(null);
      void recorder.start(captureMode);
    },
    [recorder],
  );

  const readyRecordingsCount = useMemo(
    () => recordings.filter((r) => r.status !== 'recording').length,
    [recordings],
  );
  const hasAnyRecordings = readyRecordingsCount > 0 || recorder.isActive;
  const recordingWelcomeIdeas = useMemo<readonly WelcomeIdeaItem[] | undefined>(() => {
    if (!hasAnyRecordings) return undefined;
    return [
      {
        id: 'note-recording:organize',
        category: 'context',
        icon: 'skills',
        title: zh ? '整理成笔记并写入正文' : 'Organize into this note',
        prompt: zh ? '整理成笔记并写入正文' : 'Organize into this note',
        submitMode: 'prefill',
      },
      {
        id: 'note-recording:takeaways',
        category: 'context',
        icon: 'tasks',
        title: zh ? '提炼关键结论与待办' : 'Extract key takeaways & tasks',
        prompt: zh ? '提炼关键结论与待办' : 'Extract key takeaways & tasks',
        submitMode: 'prefill',
      },
      {
        id: 'note-recording:open-questions',
        category: 'context',
        icon: 'question',
        title: zh ? '有哪些没想清楚的地方？' : 'What questions remain open?',
        prompt: zh ? '有哪些没想清楚的地方？' : 'What questions remain open?',
        submitMode: 'prefill',
      },
    ];
  }, [hasAnyRecordings, zh]);
  const isPreviewingSnapshot = previewSnapshot !== null;
  const hasOutline = headings.length >= 2 && previewSnapshot === null && mode !== 'source';
  const dockOutline = hasOutline && wideOutline && rightDrawer === null;

  useEffect(() => {
    if (!hasOutline || dockOutline) setOutlineOpen(false);
  }, [dockOutline, hasOutline]);

  const getNoteReadAloudInput = useCallback(() => {
    const markdown = previewSnapshot ? (previewSnapshot.markdown ?? '') : (pendingMarkdownRef.current ?? note?.markdown ?? '');
    const noteTitle = previewSnapshot ? (previewSnapshot.title ?? '') : title;
    const text = buildNoteReadAloudText(noteTitle, markdown);
    return {
      source: { type: 'note' as const, id: noteId, title: noteTitle || n.titlePlaceholder },
      text,
      language: detectSpeechLanguage(text, language),
    };
  }, [language, n.titlePlaceholder, note?.markdown, noteId, previewSnapshot, title]);

  const time = note
    ? new Date(note.createdAt).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

  const headerStart = useMemo(() => {
    const backBtn = showBackButton ? (
      <button
        type="button"
        onClick={onBack}
        aria-label={n.back}
        className={cn(
          'rounded-lg p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg',
          APP_CHROME_NO_DRAG_CLASS,
          backButtonClassName,
        )}
      >
        <ArrowLeft className="size-4" aria-hidden />
      </button>
    ) : null;
    if (!backBtn && !leadingHeaderAction) return null;
    if (backBtn && leadingHeaderAction) {
      return (
        <div className={cn('flex items-center gap-1', APP_CHROME_NO_DRAG_CLASS)}>
          {leadingHeaderAction}
          {backBtn}
        </div>
      );
    }
    return leadingHeaderAction ?? backBtn;
  }, [backButtonClassName, leadingHeaderAction, n.back, onBack, showBackButton]);

  const headerMain = useMemo(
    () => (
      <div className={cn('flex min-w-0 items-center gap-2', APP_CHROME_NO_DRAG_CLASS)}>
        <span className="min-w-0 truncate text-sm font-medium text-fg" title={title || time || undefined}>
          {title || time}
        </span>
        <span role="status" className="shrink-0 text-xs text-fg-subtle">
          {saving ? n.saving : null}
        </span>
      </div>
    ),
    [n.saving, saving, time, title],
  );

  const systemMixSupported = isSystemAudioMixSupported();

  const headerEnd = useMemo(
    () => (
      <div className={cn('flex min-w-0 items-center gap-1.5', APP_CHROME_NO_DRAG_CLASS)}>
        {onOpenSearch ? (
          <button
            type="button"
            onClick={onOpenSearch}
            aria-label={n.searchDialogTitle}
            className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <Search className="size-4" aria-hidden />
          </button>
        ) : null}

        <button
          type="button"
          onClick={() => setFullscreenReading(true)}
          title={zh ? '全屏阅读' : 'Fullscreen reading'}
          aria-label={zh ? '全屏阅读' : 'Fullscreen reading'}
          data-note-fullscreen-trigger=""
          className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Maximize2 className="size-4" aria-hidden />
        </button>

        {/* Start or Append Recording (always available on every note when not actively recording) */}
        {!recorder.isActive && note?.status !== 'trashed' ? (
          systemMixSupported ? (
            <div className="inline-flex items-center overflow-hidden rounded-lg border border-edge bg-surface-panel">
              <button
                type="button"
                onClick={() => handleStartRecording('microphone')}
                className="inline-flex h-8 items-center gap-1.5 px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover"
              >
                <Mic className="size-3.5 text-fg-muted" aria-hidden />
                <span className="hidden sm:inline">
                  {readyRecordingsCount > 0 ? (zh ? '追加录音' : 'Append') : (zh ? '开始录音' : 'Record')}
                </span>
              </button>
              <DropdownMenu.Root modal={false}>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label={zh ? '选择录音来源' : 'Choose audio source'}
                    className="inline-flex h-8 w-6 items-center justify-center border-l border-edge-subtle text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                  >
                    <ChevronDown className="size-3" aria-hidden />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 min-w-44 rounded-xl border border-edge bg-surface-overlay p-1 shadow-popover"
                  >
                    <DropdownMenu.Item
                      onSelect={() => handleStartRecording('microphone')}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-xs text-fg outline-none hover:bg-surface-hover"
                    >
                      <Mic className="size-3.5 text-fg-muted" aria-hidden />
                      <span>{zh ? '仅麦克风' : 'Microphone only'}</span>
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => handleStartRecording('system_mix')}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-xs text-fg outline-none hover:bg-surface-hover"
                    >
                      <MonitorSpeaker className="size-3.5 text-fg-muted" aria-hidden />
                      <span>{isElectron() ? (zh ? '电脑声音 + 麦克风' : 'System + Mic') : (zh ? '标签页音频 + 麦克风' : 'Tab + Mic')}</span>
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => handleStartRecording('microphone')}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover"
            >
              <Mic className="size-3.5 text-fg-muted" aria-hidden />
              <span className="hidden sm:inline">
                {readyRecordingsCount > 0 ? (zh ? '追加录音' : 'Append') : (zh ? '开始录音' : 'Record')}
              </span>
            </button>
          )
        ) : null}

        {/* Unified AI Chat Button */}
        <button
          type="button"
          onClick={() => {
            if (rightDrawer === 'ai') setRightDrawer(null);
            else void handleOpenNoteChat();
          }}
          aria-expanded={rightDrawer === 'ai'}
          aria-controls={rightDrawer === 'ai' ? `note-assistant-${noteId}` : undefined}
          data-note-assistant-trigger
          disabled={openingChat}
          className={cn(
            'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-50',
            rightDrawer === 'ai'
              ? 'border-accent/40 bg-accent-soft text-accent-fg'
              : 'border-edge bg-surface-panel text-fg hover:bg-surface-hover',
          )}
        >
          <Sparkles className="size-3.5" aria-hidden />
          <span className="hidden sm:inline">{zh ? 'AI 对话' : 'AI Chat'}</span>
        </button>

        {/* Raw Transcript Drawer Button (only shown when recordings exist or active) */}
        {hasAnyRecordings ? (
          <button
            type="button"
            onClick={() => setRightDrawer(rightDrawer === 'transcript' ? null : 'transcript')}
            aria-expanded={rightDrawer === 'transcript'}
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors',
              rightDrawer === 'transcript'
                ? 'border-accent/40 bg-accent-soft text-accent-fg'
                : 'border-edge bg-surface-panel text-fg hover:bg-surface-hover',
            )}
          >
            <AudioLines className="size-3.5" aria-hidden />
            <span className="hidden sm:inline">
              {readyRecordingsCount > 0
                ? (zh ? `原话 (${readyRecordingsCount})` : `Transcript (${readyRecordingsCount})`)
                : (zh ? '原话' : 'Transcript')}
            </span>
          </button>
        ) : null}

        {/* Quiet Overflow Menu (secondary controls: editor mode, outline, share, history, archive, delete) */}
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              data-note-actions-trigger
              aria-label={n.noteActions}
              title={n.noteActions}
              className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              <MoreHorizontal className="size-4" aria-hidden />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={6}
              className="z-50 min-w-44 rounded-xl border border-edge bg-surface-overlay p-1 shadow-popover"
            >
              <DropdownMenu.Item
                onSelect={() => handleModeChange('wysiwyg')}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover"
              >
                <FileText className="size-4 text-fg-muted" aria-hidden />
                <span className="flex-1">{n.modeEdit}</span>
                {mode === 'wysiwyg' ? <Check className="size-4 text-accent" aria-hidden /> : null}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => handleModeChange('source')}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover"
              >
                <Code2 className="size-4 text-fg-muted" aria-hidden />
                <span className="flex-1">{n.modeSource}</span>
                {mode === 'source' ? <Check className="size-4 text-accent" aria-hidden /> : null}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => handleModeChange('preview')}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover"
              >
                <Eye className="size-4 text-fg-muted" aria-hidden />
                <span className="flex-1">{n.modePreview}</span>
                {mode === 'preview' ? <Check className="size-4 text-accent" aria-hidden /> : null}
              </DropdownMenu.Item>

              <DropdownMenu.Separator className="my-1 h-px bg-edge-subtle" />

              {hasOutline && !dockOutline ? (
                <DropdownMenu.Item
                  onSelect={() => setOutlineOpen(true)}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover"
                >
                  <AlignLeft className="size-4 text-fg-muted" aria-hidden />
                  {n.outline}
                </DropdownMenu.Item>
              ) : null}
              <DropdownMenu.Item
                onSelect={() => void handleCaptureContext()}
                disabled={openingChat || saving || !note || Boolean(previewSnapshot)}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover data-[disabled]:opacity-50"
              >
                <FileText className="size-4 text-fg-muted" aria-hidden />
                {contextLabels.capture}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => void handleShare()}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover"
              >
                <Share2 className="size-4 text-fg-muted" aria-hidden />
                {zh ? '分享' : 'Share'}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => setRightDrawer(rightDrawer === 'history' ? null : 'history')}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover"
              >
                <History className="size-4 text-fg-muted" aria-hidden />
                <span className="flex-1">{n.history}</span>
                {rightDrawer === 'history' ? <Check className="size-4 text-accent" aria-hidden /> : null}
              </DropdownMenu.Item>
              <div className="px-2 py-1">
                <NoteReadAloudControls
                  input={getNoteReadAloudInput}
                  showLabel
                  labels={{
                    read: n.readAloud,
                    preparing: n.readAloudPreparing,
                    pause: n.readAloudPause,
                    resume: n.readAloudResume,
                    retry: n.readAloudRetry,
                    stop: n.readAloudStop,
                  }}
                />
              </div>

              <DropdownMenu.Separator className="my-1 h-px bg-edge-subtle" />

              {note && note.status !== 'trashed' ? (
                <DropdownMenu.Item
                  disabled={deleting || saving}
                  onSelect={() => void handleStatusUpdate(note.status === 'archived' ? 'inbox' : 'archived')}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover data-[disabled]:opacity-50"
                >
                  {note.status === 'archived' ? (
                    <ArchiveRestore className="size-4 text-fg-muted" aria-hidden />
                  ) : (
                    <Archive className="size-4 text-fg-muted" aria-hidden />
                  )}
                  {note.status === 'archived' ? (zh ? '取消归档' : 'Unarchive') : (zh ? '归档' : 'Archive')}
                </DropdownMenu.Item>
              ) : null}
              <DropdownMenu.Item
                disabled={deleting || saving}
                onSelect={() => {
                  if (note?.status === 'trashed') setDeleteConfirmOpen(true);
                  else void handleStatusUpdate('trashed');
                }}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-danger outline-none hover:bg-danger-soft data-[disabled]:opacity-50"
              >
                <Trash2 className="size-4" aria-hidden />
                {note?.status === 'trashed' ? (zh ? '彻底删除' : 'Delete permanently') : (zh ? '移至回收站' : 'Move to Trash')}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    ),
    [
      contextLabels.capture,
      deleting,
      dockOutline,
      getNoteReadAloudInput,
      handleCaptureContext,
      handleModeChange,
      handleOpenNoteChat,
      handleShare,
      handleStartRecording,
      handleStatusUpdate,
      hasAnyRecordings,
      hasOutline,
      mode,
      n.history,
      n.modeEdit,
      n.modePreview,
      n.modeSource,
      n.noteActions,
      n.outline,
      n.readAloud,
      n.readAloudPause,
      n.readAloudPreparing,
      n.readAloudResume,
      n.readAloudRetry,
      n.readAloudStop,
      n.searchDialogTitle,
      note,
      noteId,
      onOpenSearch,
      openingChat,
      previewSnapshot,
      readyRecordingsCount,
      recorder.isActive,
      rightDrawer,
      saving,
      systemMixSupported,
      zh,
    ],
  );

  useLayoutEffect(() => {
    if (!managePageHeader) return;
    setPageHeader({
      startExtra: headerStart,
      main: note ? headerMain : null,
      end: note ? headerEnd : null,
    });
    return () => {
      if (clearHeaderOnCleanup) clearPageHeader();
    };
  }, [clearHeaderOnCleanup, clearPageHeader, headerEnd, headerMain, headerStart, managePageHeader, note, setPageHeader]);

  const handleHistorySelect = useCallback(
    (entry: NoteSnapshotEntry) => {
      getNoteSnapshot(noteId, entry.timestamp).then((snapshot) => {
        if (snapshot) {
          stopNoteReading();
          setPreviewSnapshot(snapshot);
        }
      });
    },
    [noteId, stopNoteReading],
  );

  const handleHistoryClose = useCallback(() => {
    stopNoteReading();
    setRightDrawer(null);
    setPreviewSnapshot(null);
  }, [stopNoteReading]);

  const handleHistoryRestored = useCallback(() => {
    stopNoteReading();
    setRightDrawer(null);
    setPreviewSnapshot(null);
    void mutate().then(() => setPopulatedGen((c) => c + 1)).catch(showRefreshError);
    onSaved?.();
  }, [mutate, onSaved, showRefreshError, stopNoteReading]);

  const selectOutlineHeading = (element: HTMLElement) => {
    if (outlineRoot?.clientWidth === 0) {
      setRightDrawer(null);
      window.requestAnimationFrame(() => goToHeading(element));
      return;
    }
    goToHeading(element);
  };

  // Detect clicks on inline timestamp citations like [录音1 · 00:34] inside the AI chat drawer
  const handleChatAreaClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const selection = window.getSelection?.()?.toString().trim();
    if (selection) return;
    const target = event.target as HTMLElement | null;
    if (!target || target.closest('button, a, input, textarea, select, [role="button"]')) return;

    // Resolve the exact citation at the click point so multi-citation paragraphs jump to the clicked
    // timestamp and clicks on empty space or surrounding prose never hijack playback.
    let match: RegExpMatchArray | null = null;
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    let textNode: Node | null = null;
    let offset = -1;
    if (typeof doc.caretPositionFromPoint === 'function') {
      const pos = doc.caretPositionFromPoint(event.clientX, event.clientY);
      if (pos) {
        textNode = pos.offsetNode;
        offset = pos.offset;
      }
    } else if (typeof doc.caretRangeFromPoint === 'function') {
      const range = doc.caretRangeFromPoint(event.clientX, event.clientY);
      if (range) {
        textNode = range.startContainer;
        offset = range.startOffset;
      }
    }

    if (textNode && textNode.nodeType === Node.TEXT_NODE && offset >= 0) {
      const raw = textNode.textContent ?? '';
      const globalRe = new RegExp(TIMESTAMP_REF_RE.source, 'g');
      for (const m of raw.matchAll(globalRe)) {
        const start = m.index ?? -1;
        const end = start + m[0].length;
        if (offset >= start && offset <= end) {
          match = m;
          break;
        }
      }
    } else if (target.childElementCount === 0) {
      // Fallback for jsdom/tests where caret*FromPoint is unavailable: only match dedicated citation nodes.
      const text = (target.textContent ?? '').trim();
      const anchoredRe = new RegExp(`^${TIMESTAMP_REF_RE.source}$`);
      match = text.match(anchoredRe);
    }

    if (!match) return;
    const clipIndex = Number(match[1]);
    const minutes = Number(match[2]);
    const seconds = Number(match[3]);
    if (!Number.isFinite(clipIndex) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) return;
    setPlaybackRequest({
      id: Date.now(),
      clipIndex,
      atMs: (minutes * 60 + seconds) * 1_000,
    });
  }, []);

  if (note === undefined) {
    if (loadError) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center" role="alert">
          <p className="text-sm text-danger">{n.home.loadFailed}</p>
          <button
            type="button"
            onClick={() => void mutate().catch(showRefreshError)}
            className="rounded-lg border border-edge px-3 py-2 text-sm text-fg hover:bg-surface-hover"
          >
            {n.home.retry}
          </button>
          <button type="button" onClick={onBack} className="text-sm text-fg-muted hover:text-fg">
            {n.back}
          </button>
        </div>
      );
    }
    return <EditorFallback />;
  }

  if (note === null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        <div className="text-sm font-medium text-fg">{n.notFoundTitle}</div>
        <p className="text-sm text-fg-muted">{n.notFoundDescription}</p>
        <button
          type="button"
          onClick={onBack}
          className="rounded-lg border border-edge px-3 py-1.5 text-sm font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {n.back}
        </button>
      </div>
    );
  }

  const displayTitle = isPreviewingSnapshot ? (previewSnapshot.title ?? '') : title;
  const displayText = isPreviewingSnapshot
    ? (previewSnapshot.markdown ?? '')
    : (pendingMarkdownRef.current ?? note.markdown ?? '');
  const hasHandwrittenNotes = displayText.trim().length > 0;

  const documentHeader = (
    <div className="space-y-3">
      <div>
        <input
          ref={attachTitleInput}
          type="text"
          aria-label={n.titlePlaceholder}
          value={title}
          onChange={(event) => handleTitleChange(event.target.value)}
          onCompositionStart={() => { titleComposingRef.current = true; }}
          onCompositionEnd={finishTitleComposition}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || titleComposingRef.current || event.nativeEvent.isComposing) return;
            const body = editorContainerRef.current?.querySelector<HTMLElement>('.ProseMirror, .cm-content');
            if (!body) return;
            event.preventDefault();
            body.focus();
          }}
          placeholder={n.titlePlaceholder}
          className="block w-full min-w-0 rounded-md bg-transparent text-[clamp(1.6rem,3.5vw,2.25rem)] font-semibold leading-tight tracking-tight text-fg placeholder:text-fg-muted/60 focus:outline-none"
        />
        <NoteTagBar
          noteId={noteId}
          tags={note.tags}
          suggestedTags={note.ai?.suggestedTags}
          readOnly={isPreviewingSnapshot || note.status === 'trashed'}
          onUpdated={() => {
            void mutate();
            onSaved?.();
          }}
        />
      </div>

      {/* Compact multi-clip audio capsule bar */}
      {readyRecordingsCount > 0 ? (
        <NoteRecordingsBar
          noteId={noteId}
          recordings={recordings}
          zh={zh}
          playbackRequest={playbackRequest}
          onOpenTranscript={() => setRightDrawer('transcript')}
          onDeleteRecording={note.status === 'trashed' ? undefined : (id) => void handleDeleteRecordingClip(id)}
          onPlaybackChange={setActivePlayback}
        />
      ) : null}

      {/* Calm post-recording suggestion strip (keeps user's handwritten notes intact) */}
      {finishedClip ? (
        <NotePostRecordSuggestions
          recording={finishedClip}
          totalClips={Math.max(1, readyRecordingsCount)}
          hasHandwrittenNotes={hasHandwrittenNotes}
          zh={zh}
          onOrganizeIntoNote={() => {
            setJustFinishedRecording(null);
            const prompt = hasHandwrittenNotes
              ? (zh
                  ? '请结合我当前的手写笔记和全部录音原话，整理成一份结构清晰、保留我视角的完整 Markdown 笔记，并直接更新到这篇笔记中。'
                  : 'Fuse my handwritten notes with all attached recording transcripts into a clean, complete Markdown note, preserving my perspective, and update this note directly.')
              : (zh
                  ? '请根据全部录音原话，整理成一份结构清晰、简洁可读的 Markdown 笔记，并直接写入这篇笔记中。'
                  : 'Organize the attached recording transcript(s) into a clean, readable Markdown note and write it directly into this note.');
            void handleOpenNoteChat(false, prompt);
          }}
          onExtractTodos={() => {
            setJustFinishedRecording(null);
            const prompt = zh
              ? '请结合当前笔记和全部录音原话，提炼核心要点与需要跟进的待办行动项（标注对应录音时间点），等我确认后再帮我建任务或写入笔记。'
              : 'Extract the key points and concrete follow-up action items from this note and its recordings (citing clip timestamps).';
            void handleOpenNoteChat(false, prompt);
          }}
          onOpenChat={() => {
            setJustFinishedRecording(null);
            void handleOpenNoteChat(false);
          }}
          onDismiss={() => setJustFinishedRecording(null)}
        />
      ) : null}
    </div>
  );

  return (
    <>
      {hasOutline && !dockOutline ? (
        <NoteOutlineDialog
          label={n.outline}
          closeLabel={n.outlineClose}
          headings={headings}
          current={currentHeading}
          onSelect={selectOutlineHeading}
          open={outlineOpen}
          onOpenChange={setOutlineOpen}
          returnFocus={() =>
            document.querySelector<HTMLButtonElement>('[data-note-actions-trigger]')?.focus({ preventScroll: true })
          }
        />
      ) : null}

      {textSelection && !isPreviewingSnapshot && mode !== 'preview' ? (
        <NoteSelectionActions
          key={`${noteId}:${mode}`}
          noteId={noteId}
          selection={textSelection}
          zh={zh}
          onDismiss={dismissSelection}
          onAsk={(text) => {
            dismissSelection();
            void handleOpenNoteChat(
              false,
              zh ? `请帮我分析或改写下面这段笔记：\n\n${text}` : `Help me analyze or rewrite this selection:\n\n${text}`,
            );
          }}
        />
      ) : null}

      <div className="@container/note flex h-full min-h-0 min-w-0 gap-3 p-3 sm:p-4">
        {/* Main Single Living Canvas */}
        <div
          className={cn(
            'mx-auto min-h-0 min-w-0 w-full flex-1 flex-col max-w-[60rem]',
            rightDrawer !== null ? 'hidden @min-[56rem]/note:flex' : 'flex',
          )}
        >
          {saveError ? (
            <div className="mb-3 flex shrink-0 items-center gap-2 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-danger">
              <p role="alert" className="min-w-0 flex-1 break-words">{saveError}</p>
              <button
                type="button"
                className="shrink-0 rounded-md px-2 py-1 font-medium hover:bg-surface-hover"
                disabled={reviewingConflict}
                onClick={() => void (saveConflictRef.current ? reviewConflict() : flushPendingSave())}
              >
                {saveConflictRef.current ? n.saveConflictReview : n.home.retry}
              </button>
            </div>
          ) : null}

          {actionError || recorder.error ? (
            <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
              <span className="min-w-0 flex-1 break-words">{actionError || recorder.error}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {!actionError && recorder.hasPendingFinishRetry ? (
                  <>
                    <button
                      type="button"
                      disabled={recorder.retryingFinish}
                      onClick={() => void recorder.retryFinish()}
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-danger/30 bg-surface-panel px-2 text-[11px] font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
                    >
                      {recorder.retryingFinish ? <Loader2 className="size-3 animate-spin" aria-hidden /> : null}
                      <span>{zh ? '重试保存' : 'Retry save'}</span>
                    </button>
                    {recorder.hasPendingAudioBackup ? (
                      <button
                        type="button"
                        onClick={() => recorder.downloadPendingAudio()}
                        className="inline-flex h-6 items-center rounded-md border border-danger/30 bg-surface-panel px-2 text-[11px] font-medium text-fg transition-colors hover:bg-surface-hover"
                      >
                        {zh ? '下载备份' : 'Download backup'}
                      </button>
                    ) : null}
                  </>
                ) : null}
                {!actionError && recorder.errorCode === 'screen_permission_required' && isElectron() ? (
                  <button
                    type="button"
                    onClick={() => void window.electronAPI?.system?.openPrivacy?.('screen')}
                    className="inline-flex h-6 items-center rounded-md border border-danger/30 bg-surface-panel px-2 text-[11px] font-medium text-fg transition-colors hover:bg-surface-hover"
                  >
                    {zh ? '打开系统设置' : 'Open System Settings'}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setActionError(null);
                    recorder.clearError();
                  }}
                  className="shrink-0 rounded p-0.5 hover:bg-surface-hover"
                  aria-label={zh ? '关闭提示' : 'Dismiss'}
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </div>
            </div>
          ) : null}

          {note.status === 'trashed' ? (
            <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-fg">
              <span>{zh ? '此笔记当前位于回收站。' : 'This note is currently in the Trash.'}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={deleting || saving}
                  onClick={() => void handleStatusUpdate('inbox')}
                  className="inline-flex items-center gap-1 rounded-md bg-surface-panel px-2.5 py-1 font-medium text-fg hover:bg-surface-hover disabled:opacity-50"
                >
                  <RotateCcw className="size-3.5" aria-hidden />
                  {zh ? '恢复笔记' : 'Restore'}
                </button>
                <button
                  type="button"
                  disabled={deleting || saving}
                  onClick={() => setDeleteConfirmOpen(true)}
                  className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium text-danger hover:bg-danger-soft disabled:opacity-50"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  {zh ? '彻底删除' : 'Delete permanently'}
                </button>
              </div>
            </div>
          ) : null}

          <ProductAutomationFeedback
            eventType="note.created"
            source="notes"
            payloadKey="noteId"
            payloadValue={noteId}
            className="mb-3 shrink-0"
          />
          <ProductAutomationFeedback
            eventType="note.updated"
            source="notes"
            payloadKey="noteId"
            payloadValue={noteId}
            className="mb-3 shrink-0"
          />

          <div
            ref={editorContainerRef}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                if (!titleComposingRef.current && !event.nativeEvent.isComposing) void flushPendingSave();
              }
            }}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel"
          >
            <div ref={setOutlineRoot} className="relative flex min-h-0 flex-1 flex-col">
              {dockOutline ? (
                <NoteOutlinePopover
                  label={n.outline}
                  headings={headings}
                  current={currentHeading}
                  onSelect={selectOutlineHeading}
                />
              ) : null}

              <div className="min-h-0 min-w-0 flex-1">
                {isPreviewingSnapshot ? (
                  <div className="h-full overflow-y-auto px-4 py-4 sm:px-6">
                    {displayTitle ? <h1 className="mb-4 text-2xl font-semibold text-fg/70">{displayTitle}</h1> : null}
                    {displayText ? (
                      <NoteMarkdownView
                        noteId={noteId}
                        attachments={note.attachments}
                        content={displayText}
                        className="opacity-80"
                      />
                    ) : (
                      <p className="italic text-fg-muted">{n.emptyPreview}</p>
                    )}
                  </div>
                ) : (
                  <>
                    {mode === 'wysiwyg' && (
                      <div className="flex h-full flex-col">
                        <div className="min-h-0 flex-1">
                          <Suspense fallback={<EditorFallback />}>
                            <BlockEditor
                              key={`wysiwyg-${noteId}-${populatedGen}`}
                              placeholder={n.editorPlaceholder}
                              documentHeader={documentHeader}
                              initialContent={displayText}
                              onChange={handleSave}
                              noteId={noteId}
                              attachments={note.attachments}
                              onAttachmentUploaded={() => void mutate()}
                              onTextSelection={setTextSelection}
                            />
                          </Suspense>
                        </div>
                      </div>
                    )}
                    {mode === 'source' && (
                      <div className="flex h-full flex-col">
                        <div className="mx-auto mb-3 w-full max-w-3xl px-5 pt-6 sm:px-10 sm:pt-9">
                          {documentHeader}
                        </div>
                        <div className="mx-auto min-h-0 min-w-0 w-full max-w-3xl flex-1 px-3 sm:px-8">
                          <Suspense fallback={<EditorFallback />}>
                            <MarkdownEditor
                              key={`source-${noteId}-${populatedGen}`}
                              initialContent={displayText}
                              onChange={handleSave}
                              isDark={isDark}
                              onTextSelection={setTextSelection}
                            />
                          </Suspense>
                        </div>
                      </div>
                    )}
                    {mode === 'preview' && (
                      <div
                        data-note-outline-scroll
                        className="mx-auto h-full w-full max-w-3xl overflow-y-auto px-5 py-6 sm:px-10 sm:pt-9"
                        onClick={(event) => {
                          const target = event.target;
                          if (!(target instanceof HTMLImageElement)) return;
                          openImage(target.currentSrc || target.src, target.alt);
                        }}
                      >
                        <div className="mb-5">{documentHeader}</div>
                        {displayText ? (
                          <div data-note-outline-content>
                            <NoteMarkdownView
                              noteId={noteId}
                              attachments={note.attachments}
                              content={displayText}
                              onToggleTaskIndex={
                                note.status !== 'trashed'
                                  ? (taskIdx, checked) => {
                                      const next = toggleMarkdownTaskAtIndex(displayText, taskIdx, checked);
                                      if (next !== displayText) {
                                        handleSave(next);
                                        setPopulatedGen((c) => c + 1);
                                      }
                                    }
                                  : undefined
                              }
                              className="[&_img]:cursor-zoom-in"
                            />
                          </div>
                        ) : (
                          <p className="italic text-fg-muted">{n.emptyPreview}</p>
                        )}
                        <NoteBacklinksSection noteId={noteId} />
                      </div>
                    )}
                  </>
                )}
              </div>

              {!isPreviewingSnapshot && mode !== 'preview' ? (
                <NoteBacklinksSection
                  noteId={noteId}
                  className="mx-auto mt-0 w-full max-w-3xl shrink-0 px-5 pb-3 pt-2 sm:px-10"
                />
              ) : null}
            </div>

            {/* Bottom Docked Live Recorder Strip (hidden when popped out to global floating card) */}
            {recorder.showDockedBar && recorder.phase !== 'idle' ? (
              <NoteLiveRecorderBar
                recording={recorder.activeRecording}
                phase={recorder.phase}
                elapsedMs={recorder.elapsedMs}
                audioMode={recorder.audioMode}
                switchingAudioMode={recorder.switchingAudioMode}
                liveSegments={recorder.liveSegments}
                interimText={recorder.interimText}
                interimItems={recorder.interimItems}
                streamingAvailable={recorder.streamingAvailable}
                audioSourceHint={recorder.audioSourceHint}
                audioSourceHintCode={recorder.audioSourceHintCode}
                zh={zh}
                onSwitchAudioMode={(mode) => void recorder.switchAudioMode(mode)}
                onClearAudioSourceHint={recorder.clearAudioSourceHint}
                onPopOutFloating={recorder.popOutFloating}
                onPause={recorder.pause}
                onResume={recorder.resume}
                onFinish={() => void recorder.finish()}
                onOpenTranscript={() => setRightDrawer('transcript')}
              />
            ) : null}
          </div>
        </div>

        {/* Single Mutually Exclusive Right Drawer (AI Chat | Raw Transcript | Version History) */}
        <div
          ref={sidePanelShellRef}
          style={{ '--note-side-w': `${sidePanelWidth}px` } as React.CSSProperties}
          className={cn(
            'relative min-h-0 max-w-full shrink-0 flex-col overflow-hidden',
            rightDrawer !== null ? 'flex w-full @min-[56rem]/note:w-[var(--note-side-w)]' : 'hidden w-0',
            !resizingDrawer && 'transition-[width] duration-200 ease-in-out',
          )}
        >
          <div
            ref={sidePanelInnerRef}
            className="flex min-h-0 w-full flex-1 flex-col @min-[56rem]/note:w-[var(--note-side-w)]"
          >
            <div
              role="separator"
              aria-orientation="vertical"
              onPointerDown={(e) => {
                e.preventDefault();
                const el = e.currentTarget;
                el.setPointerCapture(e.pointerId);
                setResizingDrawer(true);
                const startX = e.clientX;
                const startW = sidePanelWidth;
                const pid = e.pointerId;
                let nextWidth = sidePanelWidth;
                const onMove = (ev: PointerEvent) => {
                  nextWidth = Math.max(300, Math.min(560, Math.round(startW - (ev.clientX - startX))));
                  sidePanelShellRef.current?.style.setProperty('--note-side-w', `${nextWidth}px`);
                };
                const onDone = () => {
                  try { el.releasePointerCapture(pid); } catch { /* ignore */ }
                  setResizingDrawer(false);
                  setSidePanelWidth(nextWidth);
                  window.removeEventListener('pointermove', onMove);
                  window.removeEventListener('pointerup', onDone);
                  window.removeEventListener('pointercancel', onDone);
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onDone);
                window.addEventListener('pointercancel', onDone);
              }}
              className="absolute left-0 top-0 z-10 hidden h-full w-2 -translate-x-1/2 cursor-col-resize touch-none select-none @min-[56rem]/note:block"
            />

            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel">
              {rightDrawer === 'ai' ? (
                <aside
                  id={`note-assistant-${noteId}`}
                  aria-label={zh ? '笔记 AI 对话' : 'Note AI chat'}
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <header className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-3 py-2">
                    <div className="inline-flex items-center rounded-lg border border-edge-subtle bg-surface-grouped p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setRightDrawer('ai')}
                        className="rounded-md bg-surface-panel px-2.5 py-1 font-medium text-fg shadow-2xs"
                      >
                        {zh ? 'AI 对话' : 'AI Chat'}
                      </button>
                      {hasAnyRecordings ? (
                        <button
                          type="button"
                          onClick={() => setRightDrawer('transcript')}
                          className="rounded-md px-2.5 py-1 text-fg-muted transition-colors hover:text-fg"
                        >
                          {zh ? `原话 (${Math.max(1, readyRecordingsCount)})` : `Transcript (${Math.max(1, readyRecordingsCount)})`}
                        </button>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => setRightDrawer(null)}
                      aria-label={zh ? '收起 AI 对话' : 'Close AI chat'}
                      className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </header>

                  <div className="flex min-h-0 min-w-0 flex-1 flex-col" onClick={handleChatAreaClick}>
                    {assistantConversationId ? (
                      <Suspense fallback={<EditorFallback />}>
                        <NoteAssistantChat
                          key={`${noteId}:${assistantConversationId}`}
                          embedded
                          sourceNoteInView
                          conversationId={assistantConversationId}
                          draftSeed={assistantDraft}
                          welcomeIdeas={recordingWelcomeIdeas}
                          beforeSend={beforeAssistantSend}
                        />
                      </Suspense>
                    ) : openingChat ? (
                      <EditorFallback />
                    ) : (
                      <div className="space-y-3 p-4 text-sm">
                        <p className="text-fg-muted">
                          {actionError || (zh ? '对话尚未打开，请重试。' : 'Chat could not be opened. Try again.')}
                        </p>
                        <button
                          type="button"
                          className="rounded-lg border border-edge px-3 py-1.5 text-xs font-medium text-accent-fg hover:bg-surface-hover"
                          onClick={() => void handleOpenNoteChat()}
                        >
                          {zh ? '重新打开' : 'Try again'}
                        </button>
                      </div>
                    )}
                  </div>
                </aside>
              ) : rightDrawer === 'transcript' ? (
                <NoteTranscriptDrawer
                  recordings={recordings}
                  liveRecording={recorder.activeRecording}
                  liveSegments={recorder.liveSegments}
                  interimText={recorder.interimText}
                  interimItems={recorder.interimItems}
                  activePlayback={activePlayback}
                  zh={zh}
                  onRetry={note.status === 'trashed' ? undefined : async (recordingId) => {
                    const updated = await retryNoteTranscription(noteId, recordingId);
                    await mutateRecordings(current => current?.map(clip => clip.id === recordingId ? updated : clip));
                  }}
                  onJumpToSegment={(recordingId, startedAtMs) => {
                    setPlaybackRequest({ id: Date.now(), recordingId, atMs: startedAtMs });
                  }}
                  onClose={() => setRightDrawer(null)}
                />
              ) : rightDrawer === 'history' ? (
                <NoteHistoryPanel
                  noteId={noteId}
                  activeTimestamp={previewSnapshot?.timestamp ?? null}
                  onSelect={handleHistorySelect}
                  onClose={handleHistoryClose}
                  onRestored={handleHistoryRestored}
                />
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <NoteFullscreenReader
        open={fullscreenReading}
        onOpenChange={setFullscreenReading}
        noteId={noteId}
        title={displayTitle}
        untitledLabel={n.titlePlaceholder}
        time={time}
        tags={note.tags}
        attachments={note.attachments}
        content={displayText}
        emptyPreviewLabel={n.emptyPreview}
        outlineLabel={n.outline}
        zh={zh}
        onToggleTaskIndex={
          !isPreviewingSnapshot && note.status !== 'trashed'
            ? (taskIdx, checked) => {
                const next = toggleMarkdownTaskAtIndex(displayText, taskIdx, checked);
                if (next !== displayText) {
                  handleSave(next);
                  setPopulatedGen((c) => c + 1);
                }
              }
            : undefined
        }
        onOpenImage={openImage}
        readAloudInput={getNoteReadAloudInput}
        readAloudLabels={{
          read: n.readAloud,
          preparing: n.readAloudPreparing,
          pause: n.readAloudPause,
          resume: n.readAloudResume,
          retry: n.readAloudRetry,
          stop: n.readAloudStop,
        }}
      />

      {shareNote ? <NoteShareDialog open={shareDialogOpen} onOpenChange={setShareDialogOpen} note={shareNote} /> : null}

      {conflictingNote ? (
        <ConfirmDialog
          open
          title={n.saveConflictReview}
          contentClassName="flex h-[min(calc(100dvh-2rem),32rem)] flex-col overflow-hidden"
          descriptionClassName="min-h-0 max-h-none flex-1"
          description={`${n.saveConflictReviewHint}\n\n${conflictingNote.title ?? ''}\n\n${conflictingNote.markdown ?? ''}`}
          confirmLabel={n.saveConflictOverwrite}
          cancelLabel={n.deleteCancelLabel}
          onConfirm={() => {
            setConflictingNote(null);
            void flushPendingSave(conflictingNote.remoteVersion ?? 1);
          }}
          onCancel={() => setConflictingNote(null)}
        />
      ) : null}

      <ConfirmDialog
        open={deleteConfirmOpen}
        title={n.deleteConfirmTitle}
        description={n.deleteConfirmDescription.replace('{{title}}', note.title || n.titlePlaceholder)}
        confirmLabel={n.deleteConfirmLabel}
        cancelLabel={n.deleteCancelLabel}
        destructive
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteConfirmOpen(false)}
      />
    </>
  );
}
