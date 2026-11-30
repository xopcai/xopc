import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  AudioLines,
  Bookmark,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  Inbox,
  Loader2,
  Mic,
  MoreHorizontal,
  NotebookText,
  PanelLeft,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';
import { useDebounce } from 'use-debounce';

import { APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PopoverSelect } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { listDiscussionDrafts } from '@/features/discussions/discussion-draft-store';
import { openDiscussionCapture } from '@/features/discussions/discussion-events';
import { MeetingImportButton } from '@/features/discussions/meeting-import-button';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { htmlLangAttribute } from '@/lib/locale-default';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

import { NoteCoverThumbnail } from './note-cover-thumbnail';
import { NoteDetailPanel } from './note-detail-panel';
import { dateGroupKey, formatDateGroup, formatRelativeTime, type NoteTimeLabels } from './note-time';
import {
  createNote,
  deleteNote,
  listNoteProjects,
  listNotes,
  listNoteTags,
  updateNote,
  type NoteIndexEntry,
} from './notes-api';
import { NotesHomeComposer } from './notes-home-composer';
import { noteHomePreview, noteHomeTitle, notesHomeQuery, NOTES_HOME_PAGE_SIZE } from './notes-home-model';
import { VoiceMiniPlayer } from './voice-mini-player';
import { useVoicePlayerStore } from './voice-player-store';

const quietButton =
  'touch-target inline-flex min-h-8 items-center justify-center gap-2 rounded-lg px-2.5 text-xs text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50';

const STREAM_WIDTH_KEY = 'xopc.notes.homeStreamWidth';
const RAIL_OPEN_KEY = 'xopc.notes.homeRailOpen';
const STREAM_MIN_W = 272;
const STREAM_DEFAULT_W = 336;
const STREAM_MAX_W = 480;
const RAIL_PROJECT_LIMIT = 5;
const RAIL_TAG_LIMIT = 12;

function formatClockTime(ts: number, locale: string): string {
  return new Date(ts).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

function readStreamWidth(): number {
  if (typeof globalThis.localStorage === 'undefined') return STREAM_DEFAULT_W;
  try {
    const parsed = Number(globalThis.localStorage.getItem(STREAM_WIDTH_KEY));
    return Number.isFinite(parsed) && parsed >= STREAM_MIN_W && parsed <= STREAM_MAX_W
      ? parsed
      : STREAM_DEFAULT_W;
  } catch {
    return STREAM_DEFAULT_W;
  }
}

function readRailOpen(): boolean {
  if (typeof globalThis.localStorage === 'undefined') return true;
  try {
    return globalThis.localStorage.getItem(RAIL_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
}

export interface NotesHomePageProps {
  selectedNoteId?: string;
}

export function NotesHomePage({ selectedNoteId }: NotesHomePageProps = {}) {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const n = messages(language).notes;
  const h = n.home;
  const token = useGatewayStore((s) => s.conversationId);
  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);
  const navigate = useNavigate();
  const { search: routeSearch } = useLocation();
  const [params, setParams] = useSearchParams();

  const projectId = params.get('projectId') || '';
  const activeTag = params.get('tag')?.trim() || '';
  const view = params.get('view') || 'all';
  const unassigned = params.get('unassigned') === 'true' || view === 'unassigned';
  const search = params.get('search') || '';
  const autoFocusEditor = params.get('edit') === '1';
  const [debouncedSearch] = useDebounce(search, 220);

  const [railOpen, setRailOpen] = useState(readRailOpen);
  const [tagsExpanded, setTagsExpanded] = useState(() => Boolean(activeTag));
  const [showAllTags, setShowAllTags] = useState(false);
  const [showAllProjects, setShowAllProjects] = useState(false);
  const [streamWidth, setStreamWidth] = useState(readStreamWidth);
  const activeVoiceNoteId = useVoicePlayerStore((s) => s.noteId);
  const activeVoiceAttachmentId = useVoicePlayerStore((s) => s.attachmentId);
  const voicePlaying = useVoicePlayerStore((s) => s.playing);
  const voiceLoading = useVoicePlayerStore((s) => s.loading);
  const [destination, setDestination] = useState(projectId);
  const [projectSearch, setProjectSearch] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [creatingBlank, setCreatingBlank] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [mobileComposerOpen, setMobileComposerOpen] = useState(false);
  const [swipedNoteId, setSwipedNoteId] = useState<string | null>(null);
  const [pinning, setPinning] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<NoteIndexEntry | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);

  const pinningRef = useRef(new Set<string>());
  const swipeTouchRef = useRef<{ id: string; startX: number; startY: number } | null>(null);
  const blankRequest = useRef<{ key: string; projectId?: string } | null>(null);
  const blankBusy = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const query = notesHomeQuery(params, debouncedSearch);
  const page = (query.offset ?? 0) / NOTES_HOME_PAGE_SIZE;

  const { data, error, isLoading, mutate } = useSWR(
    token ? ['notes-home', token, query] : null,
    () => listNotes(query),
  );
  const {
    data: projectData,
    error: projectError,
    isLoading: projectsLoading,
    mutate: mutateProjects,
  } = useSWR(token ? ['notes-home-projects', token] : null, listNoteProjects);
  const { data: tagData, mutate: mutateTags } = useSWR(
    token ? ['notes-home-tags', token] : null,
    () => listNoteTags().catch(() => ({ items: [] })),
  );
  const { data: rawRecoverableDrafts = [], mutate: mutateRecoveries } = useSWR(
    token ? ['notes-home-recoveries', token] : null,
    () => listDiscussionDrafts().catch(() => []),
  );
  const recoverableDrafts = useMemo(
    () =>
      rawRecoverableDrafts.filter(
        (draft) =>
          draft.chunkCount > 0 &&
          (draft.state !== 'recording' || Date.now() - draft.updatedAt > 20_000),
      ),
    [rawRecoverableDrafts],
  );

  const projects = useMemo(() => projectData?.items ?? [], [projectData?.items]);
  const tags = useMemo(() => tagData?.items ?? [], [tagData?.items]);
  const orderedProjects = useMemo(() => {
    const active = projects.filter((p) => p.noteCount > 0 || p.id === projectId);
    const empty = projects.filter((p) => p.noteCount === 0 && p.id !== projectId);
    return [...active, ...empty];
  }, [projects, projectId]);
  const visibleProjects = useMemo(() => {
    if (showAllProjects) return orderedProjects;
    const withNotes = orderedProjects.filter((p) => p.noteCount > 0 || p.id === projectId);
    if (withNotes.length > 0) return withNotes.slice(0, RAIL_PROJECT_LIMIT);
    return orderedProjects.slice(0, RAIL_PROJECT_LIMIT);
  }, [orderedProjects, projectId, showAllProjects]);
  const hiddenProjectCount = Math.max(0, orderedProjects.length - visibleProjects.length);
  const visibleTags = useMemo(
    () => (showAllTags ? tags : tags.slice(0, RAIL_TAG_LIMIT)),
    [showAllTags, tags],
  );
  const selectedProject = projects.find((p) => p.id === projectId);
  const currentProjectLabel = selectedProject?.name ?? h.projectNotes;
  const notes = useMemo(() => data?.items ?? [], [data?.items]);
  const total = data?.total ?? 0;
  const loading = isLoading || search !== debouncedSearch;

  useEffect(() => {
    if (activeTag) setTagsExpanded(true);
  }, [activeTag]);

  const timeLabels: NoteTimeLabels = useMemo(
    () => ({
      justNow: n.justNow,
      minutesAgo: n.minutesAgo,
      today: n.today,
      yesterday: n.yesterday,
      daysAgo: n.daysAgo,
      locale: htmlLangAttribute(language),
    }),
    [language, n.justNow, n.minutesAgo, n.today, n.yesterday, n.daysAgo],
  );
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setDestination(projectId);
  }, [projectId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const toggleRail = useCallback(() => {
    setRailOpen((prev) => {
      const next = !prev;
      try {
        globalThis.localStorage?.setItem(RAIL_OPEN_KEY, String(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const refresh = useCallback(() => {
    void mutate().catch(() => undefined);
    void mutateProjects().catch(() => undefined);
    void mutateTags().catch(() => undefined);
    void mutateRecoveries().catch(() => undefined);
  }, [mutate, mutateProjects, mutateTags, mutateRecoveries]);

  useEffect(() => {
    const events = [
      'note-updated',
      'note-created',
      'note-deleted',
      'project-updated',
      'project-created',
      'project-deleted',
      'discussion-drafts-changed',
    ];
    events.forEach((event) => window.addEventListener(event, refresh));
    return () => events.forEach((event) => window.removeEventListener(event, refresh));
  }, [refresh]);

  const buildFilterSearchString = useCallback(
    (extra?: { edit?: boolean }) => {
      const next = new URLSearchParams(routeSearch);
      next.delete('returnTo');
      if (extra?.edit) next.set('edit', '1');
      else next.delete('edit');
      const qs = next.toString();
      return qs ? `?${qs}` : '';
    },
    [routeSearch],
  );

  const openNote = useCallback(
    (id: string, edit = false) => {
      navigate(`/notes/${encodeURIComponent(id)}${buildFilterSearchString({ edit })}`);
    },
    [buildFilterSearchString, navigate],
  );

  const closeSelectedNote = useCallback(() => {
    navigate(`/notes${buildFilterSearchString()}`);
  }, [buildFilterSearchString, navigate]);

  const consumeAutoFocus = useCallback(() => {
    if (!autoFocusEditor) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('edit');
        return next;
      },
      { replace: true },
    );
  }, [autoFocusEditor, setParams]);

  const createBlank = useCallback(async () => {
    if (blankBusy.current || !token) return;
    blankBusy.current = true;
    setCreatingBlank(true);
    setActionError(null);
    blankRequest.current ??= { key: crypto.randomUUID(), projectId: projectId || undefined };
    try {
      const note = await createNote(
        {
          markdown: '',
          kind: 'thought',
          projectId: blankRequest.current.projectId,
          ...(activeTag ? { tags: [activeTag] } : {}),
        },
        blankRequest.current.key,
      );
      blankRequest.current = null;
      refresh();
      openNote(note.id, true);
    } catch (err) {
      setActionError(
        `${n.createBlankFailed}: ${err instanceof Error ? err.message : n.createBlankFailedHint}`,
      );
    } finally {
      blankBusy.current = false;
      setCreatingBlank(false);
    }
  }, [activeTag, n.createBlankFailed, n.createBlankFailedHint, openNote, projectId, refresh, token]);

  const setSearch = useCallback(
    (value: string) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (value) next.set('search', value);
          else next.delete('search');
          next.delete('page');
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  // Support PWA shortcuts & mobile search handoff (?new=1, ?record=1, ?focusSearch=1)
  const launchActionParam = params.get('new') === '1'
    ? 'new'
    : params.get('record') === '1'
      ? 'record'
      : params.get('focusSearch') === '1'
        ? 'focusSearch'
        : null;

  useEffect(() => {
    if (!launchActionParam || !token) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('new');
        next.delete('record');
        next.delete('focusSearch');
        return next;
      },
      { replace: true },
    );
    if (launchActionParam === 'new') {
      void createBlank();
    } else if (launchActionParam === 'record') {
      openDiscussionCapture(projectId || undefined);
    } else if (launchActionParam === 'focusSearch') {
      window.requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [createBlank, launchActionParam, projectId, setParams, token]);

  function chooseScope(id: string, nextView = 'all') {
    const next = new URLSearchParams();
    if (id) next.set('projectId', id);
    if (nextView === 'unassigned') next.set('unassigned', 'true');
    else if (nextView !== 'all') next.set('view', nextView);
    setDestination(id);
    setParams(next);
  }

  function chooseTag(tag: string) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (next.get('tag') === tag) next.delete('tag');
      else next.set('tag', tag);
      next.delete('page');
      return next;
    });
  }

  function chooseView(nextView: string) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (unassigned) next.set('unassigned', 'true');
      if (nextView === 'all') next.delete('view');
      else next.set('view', nextView);
      next.delete('page');
      return next;
    });
  }

  async function toggleFavorite(id: string, pinned: boolean) {
    if (pinningRef.current.has(id)) return;
    pinningRef.current.add(id);
    setPinning(new Set(pinningRef.current));
    setActionError(null);
    try {
      await updateNote(id, { pinned });
      refresh();
    } catch (err) {
      setActionError(
        `${n.actionFailed}: ${err instanceof Error ? err.message : n.quickCaptureFailedHint}`,
      );
    } finally {
      pinningRef.current.delete(id);
      setPinning(new Set(pinningRef.current));
    }
  }

  async function updateNoteStatus(id: string, status: 'inbox' | 'archived' | 'trashed') {
    if (deletingNoteId) return;
    setDeletingNoteId(id);
    setActionError(null);
    try {
      await updateNote(id, { status });
      window.dispatchEvent(new CustomEvent('note-updated', { detail: { noteId: id } }));
      if (selectedNoteId === id && status === 'trashed' && view !== 'trashed') {
        closeSelectedNote();
      }
      refresh();
    } catch (err) {
      setActionError(
        `${n.actionFailed}: ${err instanceof Error ? err.message : n.quickCaptureFailedHint}`,
      );
    } finally {
      setDeletingNoteId(null);
    }
  }

  async function confirmDeleteNote() {
    const target = deleteTarget;
    if (!target || deletingNoteId) return;
    setDeleteTarget(null);
    setDeletingNoteId(target.id);
    setActionError(null);
    try {
      await deleteNote(target.id);
      window.dispatchEvent(new CustomEvent('note-deleted', { detail: { noteId: target.id } }));
      if (selectedNoteId === target.id) {
        closeSelectedNote();
      }
      refresh();
    } catch (err) {
      setActionError(
        `${n.deleteFailed}: ${err instanceof Error ? err.message : n.quickCaptureFailedHint}`,
      );
    } finally {
      setDeletingNoteId(null);
    }
  }

  useLayoutEffect(() => {
    if (!token) {
      clearPageHeader();
      return;
    }
    if (selectedNoteId) {
      // When a note is open in the right canvas, NoteDetailPanel owns the page header.
      return;
    }
    setPageHeader({
      startExtra: null,
      main: <h1 className="truncate text-base font-semibold text-fg">{n.title}</h1>,
      end: (
        <div className={cn('flex min-w-0 items-center gap-2', APP_CHROME_NO_DRAG_CLASS)}>
          <button
            type="button"
            onClick={() => void createBlank()}
            disabled={creatingBlank}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
          >
            {creatingBlank ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
            ) : (
              <Plus className="size-3.5" aria-hidden />
            )}
            <span className="hidden sm:inline">{h.blankNote}</span>
          </button>
        </div>
      ),
    });
    return () => {
      if (!selectedNoteId) clearPageHeader();
    };
  }, [
    clearPageHeader,
    createBlank,
    creatingBlank,
    h.blankNote,
    n.title,
    selectedNoteId,
    setPageHeader,
    token,
  ]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"], [role="dialog"]')) return;
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault();
        void createBlank();
      }
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [createBlank]);

  const handleStreamResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const target = event.currentTarget;
      const pointerId = event.pointerId;
      target.setPointerCapture(pointerId);
      const startX = event.clientX;
      const startW = target.previousElementSibling?.getBoundingClientRect().width ?? streamWidth;
      let latestW = streamWidth;

      const onMove = (ev: PointerEvent) => {
        latestW = Math.max(STREAM_MIN_W, Math.min(STREAM_MAX_W, Math.round(startW + (ev.clientX - startX))));
        setStreamWidth(latestW);
      };
      const onEnd = () => {
        try {
          target.releasePointerCapture(pointerId);
        } catch {
          /* ignore */
        }
        try {
          globalThis.localStorage?.setItem(STREAM_WIDTH_KEY, String(latestW));
        } catch {
          /* ignore */
        }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
    },
    [streamWidth],
  );

  const handleListKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (notes.length === 0) return;
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [role="menuitem"]')) return;
      event.preventDefault();
      const currentIdx = selectedNoteId ? notes.findIndex((item) => item.id === selectedNoteId) : -1;
      const nextIdx =
        event.key === 'ArrowDown'
          ? Math.min(notes.length - 1, currentIdx + 1)
          : Math.max(0, currentIdx <= 0 ? 0 : currentIdx - 1);
      const candidate = notes[nextIdx];
      if (candidate) openNote(candidate.id);
    },
    [notes, openNote, selectedNoteId],
  );

  const groupedNotes = useMemo(() => {
    const pinnedItems: NoteIndexEntry[] = [];
    const dateGroups: Array<{ key: string; label: string; items: NoteIndexEntry[] }> = [];
    const byDate = new Map<string, { key: string; label: string; items: NoteIndexEntry[] }>();

    for (const item of notes) {
      if (item.pinned && view !== 'favorites') {
        pinnedItems.push(item);
        continue;
      }
      const key = dateGroupKey(item.updatedAt);
      let group = byDate.get(key);
      if (!group) {
        group = { key, label: formatDateGroup(item.updatedAt, now, timeLabels), items: [] };
        byDate.set(key, group);
        dateGroups.push(group);
      }
      group.items.push(item);
    }

    const sections: Array<{ key: string; label: string; items: NoteIndexEntry[] }> = [];
    if (pinnedItems.length > 0) {
      sections.push({ key: 'pinned', label: zh ? '已置顶' : 'Pinned', items: pinnedItems });
    }
    sections.push(...dateGroups);
    return sections;
  }, [notes, now, timeLabels, view, zh]);

  if (!token) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-fg-muted">
        {n.needToken}
      </div>
    );
  }

  const primaryViews = [
    { id: 'all', label: h.homeNav, Icon: NotebookText },
    { id: 'favorites', label: h.favorites, Icon: Pin },
    { id: 'voice', label: zh ? '录音' : 'Recordings', Icon: AudioLines },
  ];
  const lifecycleViews = [
    { id: 'archived', label: n.filterArchived, Icon: Archive },
    { id: 'trashed', label: zh ? '回收站' : 'Trash', Icon: Trash2 },
  ];

  const scopeValue = projectId ? `project:${projectId}` : unassigned ? 'unassigned' : 'all';
  const streamHeading = activeTag
    ? `#${activeTag}`
    : view === 'favorites' || view === 'pinned'
      ? h.favorites
      : view === 'voice'
        ? zh
          ? '录音'
          : 'Recordings'
        : view === 'agent'
          ? h.agentEdited
          : view === 'archived'
            ? n.filterArchived
            : view === 'trashed'
              ? zh
                ? '回收站'
                : 'Trash'
              : projectId
                ? currentProjectLabel
                : unassigned
                  ? h.unassigned
                  : h.allNotes;

  return (
    <div className="workbench-content-width flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Column 1: Collapsible Navigation Rail (Views -> Projects -> Collapsible Tags -> Lifecycle) */}
      {railOpen ? (
        <aside
          aria-label={h.homeNav}
          className="hidden w-48 shrink-0 flex-col border-r border-edge-subtle bg-surface-grouped px-2.5 py-3 lg:flex"
        >
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[11px] font-medium text-fg-subtle">
              {zh ? '视图' : 'Views'}
            </span>
            <button
              type="button"
              onClick={toggleRail}
              title={zh ? '收起分类侧栏' : 'Collapse navigation rail'}
              aria-label={zh ? '收起分类侧栏' : 'Collapse navigation rail'}
              aria-expanded={true}
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <PanelLeft className="size-3.5" aria-hidden />
            </button>
          </div>

          <div className="flex flex-col gap-0.5">
            {primaryViews.map(({ id, label, Icon }) => {
              const isCurrent =
                !projectId &&
                !activeTag &&
                !unassigned &&
                (id === 'favorites' ? view === 'favorites' || view === 'pinned' : view === id);
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => chooseScope('', id)}
                  aria-current={isCurrent ? 'page' : undefined}
                  className={cn(
                    quietButton,
                    'min-h-8 justify-start px-2.5 text-left text-xs',
                    isCurrent && 'bg-surface-hover font-medium text-fg',
                  )}
                >
                  <Icon
                    className={cn('size-3.5 shrink-0', isCurrent ? 'text-fg' : 'text-fg-subtle')}
                    aria-hidden
                  />
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pt-5">
            <div className="mb-1.5 flex items-center justify-between px-2">
              <span className="text-[11px] font-medium text-fg-subtle">
                {h.projects}
              </span>
              <button
                type="button"
                onClick={() => navigate('/projects')}
                className="text-[11px] text-fg-subtle transition-colors hover:text-fg"
              >
                {zh ? '全部' : 'All'}
              </button>
            </div>
            <div className="flex flex-col gap-0.5">
              <button
                type="button"
                onClick={() => chooseScope('', 'unassigned')}
                aria-current={!projectId && !activeTag && unassigned ? 'page' : undefined}
                className={cn(
                  quietButton,
                  'min-h-7 justify-start px-2.5 text-left text-xs',
                  !projectId && !activeTag && unassigned && 'bg-surface-hover font-medium text-fg',
                )}
              >
                <Inbox
                  className={cn(
                    'size-3.5 shrink-0',
                    !projectId && !activeTag && unassigned ? 'text-fg' : 'text-fg-subtle',
                  )}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate">{h.unassigned}</span>
              </button>
              {projectsLoading
                ? [0, 1, 2].map((i) => <Skeleton key={i} className="mb-1.5 h-7 w-full rounded-md" />)
                : visibleProjects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      onClick={() => chooseScope(project.id)}
                      aria-current={projectId === project.id ? 'page' : undefined}
                      className={cn(
                        quietButton,
                        'min-h-7 justify-start px-2.5 text-left text-xs',
                        projectId === project.id && 'bg-surface-hover font-medium text-fg',
                      )}
                    >
                      <Folder
                        className={cn(
                          'size-3.5 shrink-0',
                          projectId === project.id ? 'text-fg' : 'text-fg-subtle',
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                      {project.noteCount > 0 ? (
                        <span className="text-[11px] tabular-nums text-fg-subtle">{project.noteCount}</span>
                      ) : null}
                    </button>
                  ))}
              {!projectsLoading && (hiddenProjectCount > 0 || showAllProjects) ? (
                <button
                  type="button"
                  onClick={() => setShowAllProjects((prev) => !prev)}
                  className="mt-0.5 flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-left text-[11px] text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <ChevronRight
                    className={cn('size-3 shrink-0 transition-transform', showAllProjects && 'rotate-90')}
                    aria-hidden
                  />
                  <span>
                    {showAllProjects
                      ? zh
                        ? '收起项目'
                        : 'Show fewer'
                      : zh
                        ? `更多项目 (${hiddenProjectCount})`
                        : `More projects (${hiddenProjectCount})`}
                  </span>
                </button>
              ) : null}
            </div>

            {tags.length > 0 ? (
              <div className="mt-5">
                <div className="mb-1 flex items-center justify-between px-1">
                  <button
                    type="button"
                    onClick={() => setTagsExpanded((prev) => !prev)}
                    aria-expanded={tagsExpanded}
                    aria-controls="notes-rail-tags"
                    className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11px] font-medium text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <ChevronRight
                      className={cn('size-3 shrink-0 transition-transform', tagsExpanded && 'rotate-90')}
                      aria-hidden
                    />
                    <span>{zh ? '标签' : 'Tags'}</span>
                    <span className="tabular-nums text-fg-disabled">{tags.length}</span>
                  </button>
                  {activeTag ? (
                    <button
                      type="button"
                      onClick={() => chooseTag(activeTag)}
                      className="px-1 text-[11px] text-accent-fg hover:underline"
                    >
                      {zh ? '清除' : 'Clear'}
                    </button>
                  ) : null}
                </div>
                {tagsExpanded ? (
                  <div id="notes-rail-tags" className="px-1.5 pt-1">
                    <div className="flex flex-wrap gap-1">
                      {visibleTags.map((item) => {
                        const active = activeTag === item.tag;
                        return (
                          <button
                            key={item.tag}
                            type="button"
                            onClick={() => chooseTag(item.tag)}
                            aria-pressed={active}
                            title={`#${item.tag} (${item.noteCount})`}
                            className={cn(
                              'inline-flex max-w-full items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                              active
                                ? 'bg-accent-soft font-medium text-accent-fg'
                                : 'bg-surface-hover/65 text-fg-muted hover:bg-surface-hover hover:text-fg',
                            )}
                          >
                            <span className="truncate">#{item.tag}</span>
                            {item.noteCount > 1 ? (
                              <span className="shrink-0 text-[10px] tabular-nums opacity-70">{item.noteCount}</span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                    {tags.length > RAIL_TAG_LIMIT ? (
                      <button
                        type="button"
                        onClick={() => setShowAllTags((prev) => !prev)}
                        className="mt-1.5 text-[11px] text-fg-subtle transition-colors hover:text-fg"
                      >
                        {showAllTags
                          ? zh
                            ? '收起标签'
                            : 'Show fewer'
                          : zh
                            ? `展开全部 (${tags.length})`
                            : `Show all (${tags.length})`}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="mt-2 flex flex-col gap-0.5 border-t border-edge-subtle pt-2.5">
            {lifecycleViews.map(({ id, label, Icon }) => {
              const isCurrent = !projectId && !activeTag && !unassigned && view === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => chooseScope('', id)}
                  aria-current={isCurrent ? 'page' : undefined}
                  className={cn(
                    quietButton,
                    'min-h-7 justify-start px-2.5 text-left text-xs text-fg-subtle',
                    isCurrent && 'bg-surface-hover font-medium text-fg',
                  )}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
            {recoverableDrafts.length > 0 ? (
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('open-recording-recoveries'))}
                className="mt-1 flex items-center gap-2 rounded-lg bg-accent-soft px-2.5 py-2 text-left text-xs font-medium text-accent-fg transition-colors hover:bg-accent-soft/80"
              >
                <AudioLines className="size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  {zh ? `${recoverableDrafts.length} 条待恢复录音` : `${recoverableDrafts.length} unsynced audio`}
                </span>
              </button>
            ) : null}
          </div>
        </aside>
      ) : null}

      {/* Column 2: Resizable Pinned + Date-Grouped Note Stream */}
      <div
        onKeyDown={handleListKeyDown}
        style={{ '--notes-stream-w': `${streamWidth}px` } as React.CSSProperties}
        className={cn(
          'flex h-full min-h-0 min-w-0 flex-col border-edge-subtle bg-surface-panel lg:w-[min(var(--notes-stream-w),45%)] lg:shrink-0 lg:border-r',
          selectedNoteId ? 'hidden lg:flex' : 'w-full flex-1 lg:flex-none',
        )}
      >
        {/* Stream Header: Scope Heading + Quiet Actions + Full-Width Search */}
        <div className="shrink-0 space-y-2 border-b border-edge-subtle py-2.5 lg:px-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {!railOpen ? (
                <button
                  type="button"
                  onClick={toggleRail}
                  title={zh ? '展开分类侧栏' : 'Expand navigation rail'}
                  aria-label={zh ? '展开分类侧栏' : 'Expand navigation rail'}
                  aria-expanded={false}
                  className="hidden size-7 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:inline-flex"
                >
                  <PanelLeft className="size-4" aria-hidden />
                </button>
              ) : null}
              <h2 className="truncate text-sm font-semibold text-fg">{streamHeading}</h2>
              {!loading && total > 0 ? (
                <span className="text-xs tabular-nums text-fg-subtle">{total}</span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              {activeTag ? (
                <button
                  type="button"
                  onClick={() => chooseTag(activeTag)}
                  className="mr-1 inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] text-accent-fg"
                >
                  <span className="max-w-20 truncate">#{activeTag}</span>
                  <X className="size-2.5 shrink-0" aria-hidden />
                </button>
              ) : null}
              {projectId ? (
                <button
                  type="button"
                  onClick={() => navigate(`/projects/${encodeURIComponent(projectId)}`)}
                  className="mr-1 inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                >
                  <span>{h.openProject}</span>
                  <ArrowRight className="size-3" aria-hidden />
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => openDiscussionCapture(projectId || undefined)}
                title={h.recordAction}
                aria-label={h.recordAction}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:size-7"
              >
                <Mic className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => void createBlank()}
                disabled={creatingBlank}
                title={h.blankNote}
                aria-label={h.blankNote}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 sm:size-7"
              >
                {creatingBlank ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                ) : (
                  <Plus className="size-4" aria-hidden />
                )}
              </button>
              <div className="flex items-center gap-0.5 lg:hidden">
                <MeetingImportButton projectId={projectId || undefined} compact />
                <button
                  type="button"
                  onClick={() => setMobileComposerOpen(true)}
                  title={h.agentAction}
                  aria-label={h.agentAction}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg"
                >
                  <Sparkles className="size-4" aria-hidden />
                </button>
              </div>
            </div>
          </div>

          <label className="flex h-9 min-w-0 items-center gap-2 rounded-lg border border-transparent bg-surface-grouped px-2.5 transition-colors focus-within:border-edge-strong focus-within:bg-surface-panel sm:h-8">
            <Search className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
            <input
              ref={searchRef}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label={n.searchDialogTitle}
              placeholder={n.searchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-subtle sm:text-xs"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={zh ? '清空搜索' : 'Clear search'}
                className="text-fg-subtle hover:text-fg"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </label>

          {/* Mobile/Tablet compact scope + view controls */}
          <div className="space-y-2 lg:hidden">
            <PopoverSelect
              value={scopeValue}
              allowEmpty={false}
              ariaLabel={h.projects}
              placeholder={h.allNotes}
              options={[
                { value: 'all', label: h.allNotes },
                { value: 'unassigned', label: h.unassigned },
                ...projects
                  .filter((p) => p.name.toLowerCase().includes(projectSearch.toLowerCase()))
                  .map((p) => ({ value: `project:${p.id}`, label: p.name })),
              ]}
              selectedLabel={projectId ? currentProjectLabel : unassigned ? h.unassigned : h.allNotes}
              triggerClassName="h-8 bg-surface-panel text-xs"
              loading={projectsLoading}
              searchPlaceholder={h.projectSearch}
              searchValue={projectSearch}
              onSearchChange={setProjectSearch}
              onChange={(value) =>
                chooseScope(
                  value.startsWith('project:') ? value.slice(8) : '',
                  value === 'unassigned' ? value : 'all',
                )
              }
            />
            <SlidingTabList
              className="flex flex-wrap items-center gap-x-4 border-b border-edge-subtle"
              aria-label={n.libraryTitle}
              role="group"
            >
              {[
                { id: 'all', label: n.filterAll },
                { id: 'favorites', label: h.favorites },
                { id: 'voice', label: zh ? '录音' : 'Recordings' },
                { id: 'archived', label: n.filterArchived },
                { id: 'trashed', label: zh ? '回收站' : 'Trash' },
              ].map(({ id, label }) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={view === id || (id === 'all' && view === 'unassigned')}
                  onClick={() => chooseView(id)}
                  className={cn(
                    'touch-target border-b-2 border-transparent py-2 text-xs text-fg-muted hover:text-fg',
                    (view === id || (id === 'all' && view === 'unassigned')) &&
                      'border-fg font-medium text-fg',
                  )}
                >
                  {label}
                </button>
              ))}
            </SlidingTabList>
            {tags.length > 0 ? (
              <div
                aria-label={zh ? '标签筛选' : 'Filter by tag'}
                className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {tags.slice(0, 14).map((item) => {
                  const active = activeTag === item.tag;
                  return (
                    <button
                      key={item.tag}
                      type="button"
                      aria-pressed={active}
                      onClick={() => chooseTag(item.tag)}
                      className={cn(
                        'inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors',
                        active
                          ? 'border-accent/40 bg-accent-soft font-medium text-accent-fg'
                          : 'border-edge-subtle bg-surface-inset text-fg-muted hover:text-fg',
                      )}
                    >
                      <span>#{item.tag}</span>
                      <span className="text-[10px] tabular-nums opacity-75">{item.noteCount}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>

        {/* Stream Body */}
        <div
          onClick={() => {
            if (swipedNoteId) setSwipedNoteId(null);
          }}
          className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain pb-16 pt-2 lg:px-2 lg:pb-2"
        >
          {actionError ? (
            <p
              className="mb-2 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger"
              role="alert"
            >
              {actionError}
            </p>
          ) : null}

          {recoverableDrafts.length > 0 ? (
            <div className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent-soft px-3 py-2 text-xs text-fg">
              <div className="flex min-w-0 items-center gap-2">
                <AudioLines className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
                <span className="truncate">
                  {zh
                    ? `${recoverableDrafts.length} 条本地录音待恢复或同步`
                    : `${recoverableDrafts.length} local recording(s) need recovery`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('open-recording-recoveries'))}
                className="shrink-0 rounded-md bg-accent px-2 py-1 text-[11px] font-medium text-on-accent hover:bg-accent-hover"
              >
                {n.discussionCapture.recoveredTitle}
              </button>
            </div>
          ) : null}

          {projectError ? (
            <div role="alert" className="mb-2 flex items-center gap-2 px-2 text-xs text-danger">
              <span>{h.projectsLoadFailed}</span>
              <button
                type="button"
                onClick={() => void mutateProjects().catch(() => undefined)}
                className="underline"
              >
                {h.retry}
              </button>
            </div>
          ) : null}

          {error ? (
            <div className="py-10 text-center" role="alert">
              <p className="text-xs text-danger">{h.loadFailed}</p>
              <button
                type="button"
                onClick={() => void mutate().catch(() => undefined)}
                className={cn(quietButton, 'mt-2')}
              >
                {h.retry}
              </button>
            </div>
          ) : loading ? (
            <div aria-busy="true" className="space-y-1 p-1">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="rounded-lg px-2.5 py-2.5">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="mt-1.5 h-3 w-4/5" />
                  <Skeleton className="mt-1.5 h-2.5 w-1/4" />
                </div>
              ))}
            </div>
          ) : notes.length === 0 ? (
            <div className="flex flex-col items-center px-4 py-12 text-center">
              <NotebookText className="mb-3 size-8 text-fg-muted" strokeWidth={1.3} aria-hidden />
              <h4 className="text-sm font-medium text-fg">
                {search || activeTag || (view !== 'all' && view !== 'unassigned')
                  ? h.noMatches
                  : projectId
                    ? h.projectEmpty
                    : h.emptyTitle}
              </h4>
              <p className="mt-1.5 max-w-xs text-xs leading-5 text-fg-muted">
                {search || activeTag || (view !== 'all' && view !== 'unassigned')
                  ? h.noMatchesHint
                  : projectId
                    ? h.projectEmptyHint
                    : h.emptyDescription}
              </p>
              {!search && view !== 'trashed' && view !== 'archived' ? (
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void createBlank()}
                    disabled={creatingBlank}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-on-accent hover:bg-accent-hover"
                  >
                    <Plus className="size-3.5" aria-hidden />
                    {h.blankNote}
                  </button>
                  <button
                    type="button"
                    onClick={() => openDiscussionCapture(projectId || undefined)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-edge px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-hover"
                  >
                    <Mic className="size-3.5 text-fg-muted" aria-hidden />
                    {h.recordAction}
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="space-y-3">
              {groupedNotes.map((section, sectionIdx) => (
                <section key={section.key} aria-label={section.label}>
                  <div
                    className={cn(
                      'sticky top-0 z-10 bg-surface-panel/95 px-2.5 pb-1 pt-2 text-[11px] font-medium text-fg-subtle backdrop-blur-xs',
                      sectionIdx === 0 && 'pt-0.5',
                    )}
                  >
                    {section.label}
                  </div>
                  <ul className="space-y-0.5">
                    {section.items.map((note) => {
                      const isSelected = note.id === selectedNoteId;
                      const isVoiceEntry = note.kind === 'voice' || Boolean(note.voiceAttachmentId);
                      const isVoiceActive =
                        Boolean(note.voiceAttachmentId) &&
                        activeVoiceNoteId === note.id &&
                        activeVoiceAttachmentId === note.voiceAttachmentId &&
                        (voicePlaying || voiceLoading);
                      const Icon = isVoiceEntry
                        ? AudioLines
                        : note.kind === 'bookmark'
                          ? Bookmark
                          : FileText;
                      const displayTitle = noteHomeTitle(note, n.titlePlaceholder, h.voiceNote);
                      const rawPreview = noteHomePreview(note);
                      const preview = rawPreview || (note.coverAttachmentId ? n.imageNote : '');
                      const durationLabel =
                        note.voiceDurationSec && note.voiceDurationSec > 0
                          ? `${Math.floor(note.voiceDurationSec / 60)}:${String(
                              Math.floor(note.voiceDurationSec % 60),
                            ).padStart(2, '0')}`
                          : null;
                      const timeText =
                        section.key === 'pinned'
                          ? formatRelativeTime(note.updatedAt, now, timeLabels)
                          : formatClockTime(note.updatedAt, timeLabels.locale);
                      const projectBadge =
                        !projectId && note.projects && note.projects.length > 0
                          ? note.projects[0].name
                          : null;

                      const isSwiped = swipedNoteId === note.id;

                      return (
                        <li
                          key={note.id}
                          onTouchStart={(event: ReactTouchEvent<HTMLLIElement>) => {
                            const touch = event.touches[0];
                            if (!touch) return;
                            swipeTouchRef.current = {
                              id: note.id,
                              startX: touch.clientX,
                              startY: touch.clientY,
                            };
                          }}
                          onTouchEnd={(event: ReactTouchEvent<HTMLLIElement>) => {
                            const start = swipeTouchRef.current;
                            swipeTouchRef.current = null;
                            const touch = event.changedTouches[0];
                            if (!start || start.id !== note.id || !touch) return;
                            const dx = touch.clientX - start.startX;
                            const dy = touch.clientY - start.startY;
                            if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
                            if (dx < 0) {
                              setSwipedNoteId(note.id);
                            } else if (swipedNoteId === note.id) {
                              setSwipedNoteId(null);
                            }
                          }}
                          className={cn(
                            'group relative overflow-hidden rounded-lg transition-colors',
                            isSelected ? 'bg-surface-active/80' : 'hover:bg-surface-hover/65',
                          )}
                        >
                          {isSelected ? (
                            <span
                              className="pointer-events-none absolute inset-y-2 left-0 z-10 w-0.5 rounded-r-full bg-accent"
                              aria-hidden
                            />
                          ) : null}

                          {/* Apple Notes Touch Left-Swipe Action Tray */}
                          <div
                            aria-hidden={!isSwiped}
                            className={cn(
                              'absolute inset-y-0 right-0 flex w-28 items-stretch transition-opacity lg:hidden',
                              isSwiped ? 'opacity-100' : 'pointer-events-none opacity-0',
                            )}
                          >
                            {note.status !== 'trashed' ? (
                              <button
                                type="button"
                                tabIndex={isSwiped ? 0 : -1}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSwipedNoteId(null);
                                  void toggleFavorite(note.id, !note.pinned);
                                }}
                                className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-accent text-[11px] font-medium text-on-accent"
                              >
                                <Pin className="size-3.5" aria-hidden />
                                <span>{note.pinned ? h.unfavorite : h.favorite}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                tabIndex={isSwiped ? 0 : -1}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSwipedNoteId(null);
                                  void updateNoteStatus(note.id, 'inbox');
                                }}
                                className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-accent text-[11px] font-medium text-on-accent"
                              >
                                <RotateCcw className="size-3.5" aria-hidden />
                                <span>{zh ? '恢复' : 'Restore'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              tabIndex={isSwiped ? 0 : -1}
                              onClick={(event) => {
                                event.stopPropagation();
                                setSwipedNoteId(null);
                                if (note.status === 'trashed') {
                                  setDeleteTarget(note);
                                } else {
                                  void updateNoteStatus(note.id, 'trashed');
                                }
                              }}
                              className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-danger text-[11px] font-medium text-white"
                            >
                              <Trash2 className="size-3.5" aria-hidden />
                              <span>{note.status === 'trashed' ? (zh ? '彻底删' : 'Delete') : (zh ? '回收站' : 'Trash')}</span>
                            </button>
                          </div>

                          <div
                            className={cn(
                              'relative flex flex-col bg-surface-panel px-2.5 py-2 transition-transform duration-200 ease-out group-hover:bg-transparent',
                              isSelected && 'bg-transparent',
                              isSwiped && '-translate-x-28 lg:translate-x-0',
                            )}
                          >
                            <div className="flex items-start gap-2.5">
                              <button
                                type="button"
                                onClick={() => openNote(note.id)}
                                className="min-w-0 flex-1 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                              >
                                <div className="flex items-center gap-1.5 pr-12 lg:pr-0">
                                  <Icon
                                    className={cn(
                                      'size-3.5 shrink-0',
                                      isVoiceActive ? 'text-accent-fg' : 'text-fg-subtle',
                                    )}
                                    aria-hidden
                                  />
                                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-5 text-fg">
                                    {displayTitle}
                                  </span>
                                  <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-fg-subtle transition-opacity lg:group-hover:opacity-0 lg:group-focus-within:opacity-0">
                                    {note.pinned ? (
                                      <Pin className="size-3 fill-current text-fg-subtle" aria-hidden />
                                    ) : null}
                                    {durationLabel ? <span>{durationLabel}</span> : null}
                                  </span>
                                </div>

                                {preview ? (
                                  <p className="mt-0.5 truncate text-xs leading-5 text-fg-muted">
                                    {preview}
                                  </p>
                                ) : null}

                                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-fg-subtle">
                                  <time
                                    dateTime={new Date(note.updatedAt).toISOString()}
                                    className="tabular-nums"
                                  >
                                    {timeText}
                                  </time>
                                  {note.lastEditTrigger === 'ai_edit' ? (
                                    <>
                                      <span aria-hidden>·</span>
                                      <span className="inline-flex items-center gap-0.5">
                                        <Sparkles className="size-2.5 shrink-0" aria-hidden />
                                        {h.agentEditLabel}
                                      </span>
                                    </>
                                  ) : null}
                                  {projectBadge ? (
                                    <>
                                      <span aria-hidden>·</span>
                                      <span className="max-w-28 truncate">{projectBadge}</span>
                                    </>
                                  ) : null}
                                </div>
                              </button>

                              {note.coverAttachmentId ? (
                                <NoteCoverThumbnail
                                  noteId={note.id}
                                  attachmentId={note.coverAttachmentId}
                                  className="mt-0.5 size-10 rounded-lg"
                                />
                              ) : null}
                            </div>

                            {isVoiceActive && note.voiceAttachmentId ? (
                              <VoiceMiniPlayer
                                noteId={note.id}
                                attachmentId={note.voiceAttachmentId}
                                durationSec={note.voiceDurationSec}
                                className="mt-2"
                              />
                            ) : null}

                            <div
                              className={cn(
                                'absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-md px-0.5 transition-opacity',
                                isSelected ? 'bg-surface-active/95' : 'bg-surface-panel/95 group-hover:bg-surface-hover/95',
                                'lg:pointer-events-none lg:opacity-0 lg:group-hover:pointer-events-auto lg:group-hover:opacity-100 lg:group-focus-within:pointer-events-auto lg:group-focus-within:opacity-100',
                              )}
                            >
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void toggleFavorite(note.id, !note.pinned);
                                }}
                                disabled={pinning.has(note.id)}
                                aria-label={`${note.pinned ? h.unfavorite : h.favorite}: ${displayTitle}`}
                                aria-pressed={Boolean(note.pinned)}
                                className={cn(
                                  'inline-flex size-6 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50',
                                  note.pinned && 'text-fg',
                                )}
                              >
                                <Pin
                                  className={cn('size-3.5', note.pinned && 'fill-current')}
                                  aria-hidden
                                />
                              </button>

                              <DropdownMenu.Root>
                                <DropdownMenu.Trigger asChild>
                                  <button
                                    type="button"
                                    onClick={(event) => event.stopPropagation()}
                                    disabled={deletingNoteId === note.id}
                                    aria-label={`${n.noteActions}: ${displayTitle}`}
                                    className="inline-flex size-6 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
                                  >
                                    {deletingNoteId === note.id ? (
                                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                                    ) : (
                                      <MoreHorizontal className="size-3.5" aria-hidden />
                                    )}
                                  </button>
                                </DropdownMenu.Trigger>
                                <DropdownMenu.Portal>
                                  <DropdownMenu.Content
                                    align="end"
                                    sideOffset={4}
                                    className="z-50 min-w-40 rounded-lg border border-edge bg-surface-overlay p-1 shadow-popover"
                                  >
                                    {note.status === 'trashed' ? (
                                      <>
                                        <DropdownMenu.Item
                                          className="touch-target flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover focus:bg-surface-hover"
                                          onSelect={() => void updateNoteStatus(note.id, 'inbox')}
                                        >
                                          <RotateCcw className="size-4 text-fg-muted" aria-hidden />
                                          {zh ? '恢复笔记' : 'Restore'}
                                        </DropdownMenu.Item>
                                        <DropdownMenu.Separator className="my-1 h-px bg-edge-subtle" />
                                        <DropdownMenu.Item
                                          className="touch-target flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-danger outline-none hover:bg-danger-soft focus:bg-danger-soft"
                                          onSelect={() => setDeleteTarget(note)}
                                        >
                                          <Trash2 className="size-4" aria-hidden />
                                          {zh ? '彻底删除' : 'Delete permanently'}
                                        </DropdownMenu.Item>
                                      </>
                                    ) : (
                                      <>
                                        <DropdownMenu.Item
                                          className="touch-target flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover focus:bg-surface-hover"
                                          onSelect={() => void toggleFavorite(note.id, !note.pinned)}
                                        >
                                          {note.pinned ? (
                                            <PinOff className="size-4 text-fg-muted" aria-hidden />
                                          ) : (
                                            <Pin className="size-4 text-fg-muted" aria-hidden />
                                          )}
                                          {note.pinned ? h.unfavorite : h.favorite}
                                        </DropdownMenu.Item>
                                        <DropdownMenu.Item
                                          className="touch-target flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover focus:bg-surface-hover"
                                          onSelect={() =>
                                            void updateNoteStatus(
                                              note.id,
                                              note.status === 'archived' ? 'inbox' : 'archived',
                                            )
                                          }
                                        >
                                          {note.status === 'archived' ? (
                                            <ArchiveRestore className="size-4 text-fg-muted" aria-hidden />
                                          ) : (
                                            <Archive className="size-4 text-fg-muted" aria-hidden />
                                          )}
                                          {note.status === 'archived'
                                            ? zh
                                              ? '取消归档'
                                              : 'Unarchive'
                                            : zh
                                              ? '归档'
                                              : 'Archive'}
                                        </DropdownMenu.Item>
                                        <DropdownMenu.Separator className="my-1 h-px bg-edge-subtle" />
                                        <DropdownMenu.Item
                                          className="touch-target flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-danger outline-none hover:bg-danger-soft focus:bg-danger-soft"
                                          onSelect={() => void updateNoteStatus(note.id, 'trashed')}
                                        >
                                          <Trash2 className="size-4" aria-hidden />
                                          {zh ? '移至回收站' : 'Move to Trash'}
                                        </DropdownMenu.Item>
                                      </>
                                    )}
                                  </DropdownMenu.Content>
                                </DropdownMenu.Portal>
                              </DropdownMenu.Root>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>

        {/* Mobile Thumb-Zone Quick-Capture Pill (Apple Notes / Voicenotes style) */}
        {!selectedNoteId ? (
          <div className="pointer-events-none sticky bottom-3 z-20 mx-auto flex justify-center px-3 pb-1 lg:hidden">
            <div className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-edge bg-surface-overlay/95 p-1 shadow-elevated backdrop-blur-md">
              <button
                type="button"
                disabled={creatingBlank}
                onClick={() => void createBlank()}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-accent px-3.5 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
              >
                {creatingBlank ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
                <span>{zh ? '新建笔记' : 'New note'}</span>
              </button>
              <button
                type="button"
                onClick={() => openDiscussionCapture(projectId || undefined)}
                className="inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium text-fg hover:bg-surface-hover"
              >
                <Mic className="size-3.5 text-fg-muted" aria-hidden />
                <span>{h.recordAction}</span>
              </button>
            </div>
          </div>
        ) : null}

        {/* Stream Footer: Pagination (only when multi-page) */}
        {!loading && !error && (total > NOTES_HOME_PAGE_SIZE || page > 0) ? (
          <div
            className="flex shrink-0 items-center justify-between gap-2 border-t border-edge-subtle py-2 text-xs text-fg-muted lg:px-3"
            aria-live="polite"
          >
            <span>{n.noteCount.replace('{{count}}', String(total))}</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={h.previousPage}
                disabled={page === 0}
                className={cn(quietButton, 'min-h-7 px-1.5')}
                onClick={() =>
                  setParams((current) => {
                    const next = new URLSearchParams(current);
                    next.set('page', String(page - 1));
                    return next;
                  })
                }
              >
                <ArrowLeft className="size-3.5" aria-hidden />
              </button>
              <span className="tabular-nums">
                {page + 1} / {Math.max(1, Math.ceil(total / NOTES_HOME_PAGE_SIZE))}
              </span>
              <button
                type="button"
                aria-label={h.nextPage}
                disabled={(page + 1) * NOTES_HOME_PAGE_SIZE >= total}
                className={cn(quietButton, 'min-h-7 px-1.5')}
                onClick={() =>
                  setParams((current) => {
                    const next = new URLSearchParams(current);
                    next.set('page', String(page + 1));
                    return next;
                  })
                }
              >
                <ArrowRight className="size-3.5" aria-hidden />
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Resizable Divider between Stream and Canvas (Desktop) */}
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={handleStreamResizeStart}
        className="hidden w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-accent/35 active:bg-accent/60 lg:block"
      />

      {/* Column 3: Instant Note Detail / Recording Canvas or Calm Empty Workspace */}
      <main
        className={cn(
          '@container/notes-canvas min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
          selectedNoteId ? 'flex bg-surface-panel' : 'hidden lg:flex',
        )}
      >
        {selectedNoteId ? (
          <NoteDetailPanel
            key={selectedNoteId}
            noteId={selectedNoteId}
            onBack={closeSelectedNote}
            onSaved={refresh}
            showBackButton
            backButtonClassName="lg:hidden"
            clearHeaderOnCleanup
            onOpenSearch={() => {
              if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                const next = new URLSearchParams(routeSearch);
                next.delete('edit');
                next.set('focusSearch', '1');
                navigate(`/notes?${next.toString()}`);
                return;
              }
              searchRef.current?.focus();
            }}
            autoFocus={autoFocusEditor}
            onAutoFocusConsumed={consumeAutoFocus}
          />
        ) : (
          <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-6 py-10">
            <div className="m-auto w-full max-w-lg text-center">
              <NotebookText
                className="mx-auto mb-3.5 size-9 text-fg-disabled"
                strokeWidth={1.25}
                aria-hidden
              />
              <h2 className="text-lg font-semibold tracking-tight text-fg">
                {projectId ? currentProjectLabel : h.continueTitle}
              </h2>
              <p className="mt-1 text-sm text-fg-muted">
                {projectId ? h.projectDescription : h.continueDescription}
              </p>

              <section aria-label={h.startAction} className="mt-6">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void createBlank()}
                    disabled={creatingBlank}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-3.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
                  >
                    {creatingBlank ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-fg-muted" aria-hidden />
                    ) : (
                      <Plus className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                    )}
                    <span>{h.blankNote}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={h.recordAction}
                    onClick={() => openDiscussionCapture(projectId || undefined)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-3.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Mic className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                    <span>{h.recordAction}</span>
                  </button>
                  <MeetingImportButton projectId={projectId || undefined} variant="button" />
                </div>

                <div className="mt-3 flex justify-center">
                  <button
                    type="button"
                    onClick={() => {
                      setComposerOpen((open) => !open);
                      if (!composerOpen) {
                        window.requestAnimationFrame(() =>
                          document.getElementById('notes-home-prompt')?.focus(),
                        );
                      }
                    }}
                    aria-expanded={composerOpen}
                    aria-controls="notes-home-agent-composer"
                    title={h.agentActionHint}
                    className="touch-target inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Sparkles className="size-3.5 text-accent-fg" aria-hidden />
                    <span>{h.agentAction}</span>
                    <ChevronDown
                      className={cn('size-3.5 transition-transform', composerOpen && 'rotate-180')}
                      aria-hidden
                    />
                  </button>
                </div>

                <div
                  id="notes-home-agent-composer"
                  hidden={!composerOpen}
                  className={cn('mt-4 text-left', !composerOpen && 'hidden')}
                >
                  <NotesHomeComposer
                    projects={projects}
                    projectId={destination}
                    onProjectChange={setDestination}
                    onCreated={refresh}
                    labels={n}
                    projectsLoading={projectsLoading}
                    projectsError={Boolean(projectError)}
                  />
                </div>
              </section>
            </div>
          </div>
        )}
      </main>

      <Dialog.Root open={mobileComposerOpen} onOpenChange={setMobileComposerOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content
            aria-describedby={undefined}
            className="xopc-dialog-content fixed left-1/2 top-1/2 z-[81] flex h-[min(32rem,85dvh)] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-popover"
          >
            <header className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-4 py-3">
              <Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-fg">
                <Sparkles className="size-4 text-accent-fg" aria-hidden />
                <span>{h.agentAction}</span>
              </Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={zh ? '关闭' : 'Close'}
                  className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </Dialog.Close>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <NotesHomeComposer
                projects={projects}
                projectId={destination}
                onProjectChange={setDestination}
                onCreated={() => {
                  setMobileComposerOpen(false);
                  refresh();
                }}
                labels={n}
                projectsLoading={projectsLoading}
                projectsError={Boolean(projectError)}
              />
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={deleteTarget !== null}
        title={n.deleteConfirmTitle}
        description={n.deleteConfirmDescription.replace(
          '{{title}}',
          deleteTarget?.title || n.titlePlaceholder,
        )}
        confirmLabel={n.deleteConfirmLabel}
        cancelLabel={n.deleteCancelLabel}
        destructive
        onConfirm={() => void confirmDeleteNote()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
