import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowLeft,
  ArrowUpRight,
  Bot,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Edit3,
  FolderKanban,
  History,
  LayoutGrid,
  Loader2,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Shield,
  Sparkles,
  Square,
  Tag,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';
import { useDebounce } from 'use-debounce';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { WORKSPACE_BRIEF_SKILL_NAME } from '@/features/chat/welcome/welcome-ideas';
import { SettingsAdvancedGate } from '@/features/settings/settings-advanced-gate';
import { cn } from '@/lib/cn';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

import {
  createMemoryDoc,
  deleteMemoryDoc,
  exportAllMemoryBundle,
  fetchMemoryDoc,
  fetchMemoryPrivacySettings,
  fetchMemoryRevisions,
  fetchMemoryTree,
  patchMemoryDoc,
  quickCorrectProfile,
  rebuildMemoryIndex,
  revertMemoryRevision,
  saveMemoryDocRaw,
  searchMemory,
  triggerMemoryConsolidation,
  updateMemoryPrivacySettings,
  type IndexedMemoryDoc,
  type MemoryPrivacySettings,
  type MemoryRevision,
  type ParsedMemoryDoc,
  type ParsedMemoryEntry,
} from './memory-api';
import { MemoryDiffView } from './memory-diff-view';
import { MemoryMarkdownWorkspace } from './memory-markdown-workspace';
import { MemoryRecallDebugger } from './memory-recall-debugger';

type SpecialPane = 'timeline' | 'settings';
type ViewMode = 'cards' | 'visual' | 'markdown';

function originBadgeText(origin: ParsedMemoryEntry['origin'], zh: boolean): string {
  switch (origin) {
    case 'explicit': return zh ? '明确告知' : 'Told by you';
    case 'learned': return zh ? '对话习得' : 'Learned';
    case 'verified': return zh ? '验证通过' : 'Verified';
    case 'manual': return zh ? '手动编辑' : 'Manual';
    case 'migrated': return zh ? '已迁移' : 'Migrated';
  }
}

function actorLabel(actor: MemoryRevision['actor'], zh: boolean): string {
  switch (actor) {
    case 'user': return zh ? '你的修改' : 'You';
    case 'agent_tool': return zh ? '对话中记住' : 'In chat';
    case 'background_learn': return zh ? '自动学习' : 'Auto-learned';
    case 'dreaming': return zh ? '记忆整理' : 'Consolidation';
    case 'external_edit': return zh ? '外部编辑器' : 'External editor';
    case 'migration': return zh ? '初始化迁移' : 'Migration';
  }
}

function formatRelativeTime(ts: number, zh: boolean): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return zh ? '刚刚' : 'just now';
  if (diffSec < 3600) return zh ? `${Math.floor(diffSec / 60)} 分钟前` : `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return zh ? `${Math.floor(diffSec / 3600)} 小时前` : `${Math.floor(diffSec / 3600)}h ago`;
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function navigateToSourceChat(sourceRef: string): void {
  const match = sourceRef.match(/^xopc:\/\/chat\/(.+)$/);
  if (!match) return;
  const conversationId = match[1].split('#')[0];
  window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { conversationId } }));
}

export function MemoryCenterPage() {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);

  const selectedDocParam = searchParams.get('doc');
  const selectedPaneParam = searchParams.get('pane') as SpecialPane | null;
  const activePane: SpecialPane | null = selectedPaneParam === 'timeline' || selectedPaneParam === 'settings'
    ? selectedPaneParam
    : null;
  const activeDocId = activePane ? null : (selectedDocParam || 'profile');

  const [viewMode, setViewMode] = useState<ViewMode>('cards');
  const [searchInput, setSearchInput] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [debouncedSearch] = useDebounce(searchInput.trim(), 220);

  // Quick correction ("AI 眼中的你" 底部一句话修正框)
  const [quickInput, setQuickInput] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<{ text: string; tone: 'ok' | 'error'; revertId?: string } | null>(null);

  // Consolidating ("立即整理")
  const [consolidating, setConsolidating] = useState(false);

  // Raw Markdown editor state
  const [rawDraft, setRawDraft] = useState('');
  const [savingRaw, setSavingRaw] = useState(false);

  // Inline entry editing / adding
  const [addingSection, setAddingSection] = useState<string | null>(null);
  const [newEntryText, setNewEntryText] = useState('');
  const [newEntryHardRule, setNewEntryHardRule] = useState(false);
  const [newEntryPinned, setNewEntryPinned] = useState(false);
  const [editingEntryKey, setEditingEntryKey] = useState<string | null>(null);
  const [editingEntryText, setEditingEntryText] = useState('');
  const [busyEntryKey, setBusyEntryKey] = useState<string | null>(null);

  // New document modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createKind, setCreateKind] = useState<'project' | 'topic'>('project');
  const [createTitle, setCreateTitle] = useState('');
  const [createSummary, setCreateSummary] = useState('');
  const [creatingDoc, setCreatingDoc] = useState(false);

  // Path copy state
  const [copiedPath, setCopiedPath] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  // Timeline diff expansion
  const [expandedRevisionIds, setExpandedRevisionIds] = useState<Set<string>>(new Set());
  const [revertingRevId, setRevertingRevId] = useState<string | null>(null);

  // Privacy & Engine
  const [reindexing, setReindexing] = useState(false);
  const [savingPrivacy, setSavingPrivacy] = useState(false);

  const { data: tree, error: treeError, isLoading: treeLoading, mutate: mutateTree } = useSWR(
    'memory-v2:tree',
    fetchMemoryTree,
    { revalidateOnFocus: false },
  );

  const { data: activeDoc, error: docError, isLoading: docLoading, mutate: mutateDoc } = useSWR<ParsedMemoryDoc | null>(
    activeDocId ? `memory-v2:doc:${activeDocId}` : null,
    () => (activeDocId ? fetchMemoryDoc(activeDocId) : Promise.resolve(null)),
    { revalidateOnFocus: false },
  );

  const { data: searchHits, isLoading: searching } = useSWR(
    debouncedSearch ? `memory-v2:search:${debouncedSearch}` : null,
    () => searchMemory(debouncedSearch),
  );

  const { data: revisions, isLoading: revisionsLoading, mutate: mutateRevisions } = useSWR(
    activePane === 'timeline' ? 'memory-v2:revisions' : null,
    () => fetchMemoryRevisions(50),
  );

  const {
    data: privacySettings,
    isLoading: privacyLoading,
    error: privacyError,
    mutate: mutatePrivacy,
  } = useSWR<MemoryPrivacySettings>(
    activePane === 'settings' ? 'memory-v2:privacy' : null,
    fetchMemoryPrivacySettings,
  );

  const rawDirty = activeDoc ? rawDraft !== activeDoc.rawMarkdown : false;

  useEffect(() => {
    if (activeDoc) {
      setRawDraft(activeDoc.rawMarkdown);
      setAddingSection(null);
      setEditingEntryKey(null);
    }
  }, [activeDoc]);

  useEffect(() => {
    const onMemoryChanged = () => {
      void mutateTree();
      if (!rawDirty) {
        void mutateDoc();
      }
      if (activePane === 'timeline') {
        void mutateRevisions();
      }
    };
    window.addEventListener('memory-changed', onMemoryChanged);
    return () => window.removeEventListener('memory-changed', onMemoryChanged);
  }, [activePane, mutateDoc, mutateRevisions, mutateTree, rawDirty]);

  const selectDoc = useCallback((docId: string) => {
    const next = new URLSearchParams();
    if (docId !== 'profile') next.set('doc', docId);
    setSearchParams(next);
  }, [setSearchParams]);

  const selectPane = useCallback((pane: SpecialPane) => {
    const next = new URLSearchParams();
    next.set('pane', pane);
    setSearchParams(next);
  }, [setSearchParams]);

  const handleConsolidate = useCallback(async () => {
    if (consolidating) return;
    setConsolidating(true);
    setBannerMessage(null);
    try {
      const res = await triggerMemoryConsolidation();
      await Promise.all([mutateTree(), mutateDoc(), mutateRevisions()]);
      setBannerMessage({ text: res.summary, tone: 'ok' });
    } catch (err) {
      setBannerMessage({ text: err instanceof Error ? err.message : (zh ? '整理失败' : 'Consolidation failed'), tone: 'error' });
    } finally {
      setConsolidating(false);
    }
  }, [consolidating, mutateDoc, mutateRevisions, mutateTree, zh]);

  const handleRefreshUnderstanding = useCallback(() => {
    const draft = zh
      ? '帮我重新深入了解一下我当前的工作重点、常用工具和协作偏好，更新我的核心记忆。'
      : 'Help refresh your understanding of my current work priorities, tools, and collaboration preferences, and update my core memory.';
    const params = new URLSearchParams({
      projectScope: 'none',
      skill: WORKSPACE_BRIEF_SKILL_NAME,
      draft,
    });
    navigate(`/chat/new?${params.toString()}`, { state: { forceNewChat: true } });
  }, [navigate, zh]);

  useLayoutEffect(() => {
    setPageHeader({
      startExtra: null,
      main: <span className="text-sm font-semibold text-fg">{zh ? '记忆' : 'Memory'}</span>,
      end: (
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="secondary"
            className="h-8 gap-1.5 px-2.5 text-xs"
            onClick={handleRefreshUnderstanding}
          >
            <Sparkles className="size-3.5 text-accent-fg" aria-hidden />
            <span>{zh ? '对话加深了解' : 'Refresh via chat'}</span>
          </Button>
        </div>
      ),
    });
    return () => clearPageHeader();
  }, [clearPageHeader, handleRefreshUnderstanding, setPageHeader, zh]);

  const handleQuickCorrect = async (e: FormEvent) => {
    e.preventDefault();
    if (!quickInput.trim() || quickBusy) return;
    setQuickBusy(true);
    setBannerMessage(null);
    try {
      const res = await quickCorrectProfile(quickInput.trim());
      setQuickInput('');
      await Promise.all([mutateDoc(res.doc, false), mutateTree(), mutateRevisions()]);
      const firstRevId = res.receipts.find((r) => r.revisionId)?.revisionId;
      setBannerMessage({
        text: zh ? `已更新你的画像（${res.receipts.length} 项变更）` : `Updated profile (${res.receipts.length} changes)`,
        tone: 'ok',
        revertId: firstRevId,
      });
    } catch (err) {
      setBannerMessage({ text: err instanceof Error ? err.message : (zh ? '修正失败' : 'Correction failed'), tone: 'error' });
    } finally {
      setQuickBusy(false);
    }
  };

  const handleSaveRaw = useCallback(async () => {
    if (!activeDoc || !rawDirty || savingRaw) return;
    setSavingRaw(true);
    try {
      const res = await saveMemoryDocRaw(activeDoc.docId, rawDraft);
      setRawDraft(res.doc.rawMarkdown);
      await Promise.all([mutateDoc(res.doc, false), mutateTree(), mutateRevisions()]);
      setBannerMessage({ text: zh ? '已保存 Markdown 并刷新检索索引' : 'Saved Markdown & updated search index', tone: 'ok' });
    } catch (err) {
      setBannerMessage({ text: err instanceof Error ? err.message : (zh ? '保存失败' : 'Save failed'), tone: 'error' });
    } finally {
      setSavingRaw(false);
    }
  }, [activeDoc, mutateDoc, mutateRevisions, mutateTree, rawDirty, rawDraft, savingRaw, zh]);

  // Cmd+S shortcut in visual / Markdown editor modes
  useEffect(() => {
    if (viewMode !== 'visual' && viewMode !== 'markdown') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveRaw();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSaveRaw, viewMode]);

  const handleAddEntry = async (sectionTitle: string) => {
    if (!activeDoc || !newEntryText.trim()) return;
    setBusyEntryKey(`add:${sectionTitle}`);
    try {
      const res = await patchMemoryDoc(activeDoc.docId, {
        action: 'add',
        section: sectionTitle,
        content: newEntryText.trim(),
        pinned: newEntryPinned,
        isHardRule: newEntryHardRule,
        checked: sectionTitle.includes('待办') || sectionTitle.includes('承诺') ? false : undefined,
      });
      setNewEntryText('');
      setNewEntryPinned(false);
      setNewEntryHardRule(false);
      setAddingSection(null);
      await Promise.all([mutateDoc(res.doc, false), mutateTree(), mutateRevisions()]);
    } catch (err) {
      setBannerMessage({
        text: err instanceof Error ? err.message : (zh ? '添加失败' : 'Failed to add entry'),
        tone: 'error',
      });
    } finally {
      setBusyEntryKey(null);
    }
  };

  const handleReplaceEntry = async (entry: ParsedMemoryEntry) => {
    if (!activeDoc || !editingEntryText.trim()) return;
    setBusyEntryKey(entry.entryKey);
    try {
      const res = await patchMemoryDoc(activeDoc.docId, {
        action: 'replace',
        entryKey: entry.entryKey,
        content: editingEntryText.trim(),
        recordHistory: activeDoc.frontmatter.kind === 'project',
      });
      setEditingEntryKey(null);
      await Promise.all([mutateDoc(res.doc, false), mutateTree(), mutateRevisions()]);
    } catch (err) {
      setBannerMessage({
        text: err instanceof Error ? err.message : (zh ? '更新失败' : 'Failed to update entry'),
        tone: 'error',
      });
    } finally {
      setBusyEntryKey(null);
    }
  };

  const handleEntryAction = async (
    entry: ParsedMemoryEntry,
    action: 'remove' | 'toggle_pin' | 'toggle_check',
  ) => {
    if (!activeDoc) return;
    setBusyEntryKey(entry.entryKey);
    try {
      const res = await patchMemoryDoc(activeDoc.docId, {
        action,
        entryKey: entry.entryKey,
      });
      await Promise.all([mutateDoc(res.doc, false), mutateTree(), mutateRevisions()]);
      if (action === 'remove' && res.receipt.revisionId) {
        setBannerMessage({
          text: zh ? `已移除：${entry.cleanText.slice(0, 40)}` : `Removed: ${entry.cleanText.slice(0, 40)}`,
          tone: 'ok',
          revertId: res.receipt.revisionId,
        });
      }
    } catch (err) {
      setBannerMessage({
        text: err instanceof Error ? err.message : (zh ? '操作失败' : 'Action failed'),
        tone: 'error',
      });
    } finally {
      setBusyEntryKey(null);
    }
  };

  const handleCreateDoc = async (e: FormEvent) => {
    e.preventDefault();
    if (!createTitle.trim() || creatingDoc) return;
    setCreatingDoc(true);
    try {
      const doc = await createMemoryDoc({
        kind: createKind,
        title: createTitle.trim(),
        summary: createSummary.trim() || undefined,
      });
      setCreateOpen(false);
      setCreateTitle('');
      setCreateSummary('');
      await mutateTree();
      selectDoc(doc.docId);
    } catch (err) {
      setBannerMessage({
        text: err instanceof Error ? err.message : (zh ? '创建失败' : 'Failed to create document'),
        tone: 'error',
      });
    } finally {
      setCreatingDoc(false);
    }
  };

  const handleDeleteCurrentDoc = async () => {
    if (!activeDoc || activeDoc.frontmatter.kind === 'profile') return;
    if (!window.confirm(zh ? `确定删除「${activeDoc.frontmatter.title}」吗？可在记忆动态中还原。` : `Delete "${activeDoc.frontmatter.title}"?`)) {
      return;
    }
    try {
      const res = await deleteMemoryDoc(activeDoc.docId);
      await mutateTree();
      selectDoc('profile');
      if (res.revisionId) {
        setBannerMessage({
          text: zh ? `已删除「${activeDoc.frontmatter.title}」` : `Deleted "${activeDoc.frontmatter.title}"`,
          tone: 'ok',
          revertId: res.revisionId,
        });
      }
    } catch (err) {
      setBannerMessage({
        text: err instanceof Error ? err.message : (zh ? '删除失败' : 'Failed to delete document'),
        tone: 'error',
      });
    }
  };

  const handleRevert = async (revisionId: string) => {
    if (revertingRevId) return;
    setRevertingRevId(revisionId);
    try {
      await revertMemoryRevision(revisionId);
      await Promise.all([mutateTree(), mutateDoc(), mutateRevisions()]);
      setBannerMessage({ text: zh ? '已还原到修改前的版本' : 'Reverted to previous version', tone: 'ok' });
    } catch (err) {
      setBannerMessage({
        text: err instanceof Error ? err.message : (zh ? '还原失败' : 'Failed to revert revision'),
        tone: 'error',
      });
    } finally {
      setRevertingRevId(null);
    }
  };

  const handleReindex = async () => {
    if (reindexing) return;
    setReindexing(true);
    try {
      const res = await rebuildMemoryIndex();
      await mutateTree();
      setBannerMessage({
        text: zh ? `索引已重建（更新 ${res.indexed} 篇，清理 ${res.removed} 篇）` : `Reindexed (${res.indexed} updated, ${res.removed} removed)`,
        tone: 'ok',
      });
    } catch (err) {
      setBannerMessage({
        text: err instanceof Error ? err.message : (zh ? '索引重建失败' : 'Reindex failed'),
        tone: 'error',
      });
    } finally {
      setReindexing(false);
    }
  };

  const handleExport = async () => {
    try {
      const data = await exportAllMemoryBundle();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `xopc-memory-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setBannerMessage({
        text: err instanceof Error ? err.message : (zh ? '导出失败' : 'Export failed'),
        tone: 'error',
      });
    }
  };

  const handleCopyDir = async () => {
    if (!tree?.memoryDir) return;
    const copied = await copyTextToClipboard(tree.memoryDir);
    if (!copied) {
      setBannerMessage({
        text: zh ? `无法复制目录路径：${tree.memoryDir}` : `Could not copy path: ${tree.memoryDir}`,
        tone: 'error',
      });
      return;
    }
    setCopiedPath(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedPath(false), 1800);
  };

  const visibleSections = useMemo(() => {
    if (!activeDoc || !Array.isArray(activeDoc.sections)) return [];
    return activeDoc.sections.filter((sec) => sec.title !== 'AI 眼中的你' && sec.title.toLowerCase() !== 'about you');
  }, [activeDoc]);

  const scopeBadgeLabel = (doc: ParsedMemoryDoc): string => {
    if (doc.frontmatter.kind === 'profile') return zh ? '全局常驻' : 'Global Core';
    if (doc.frontmatter.kind === 'project') return zh ? `项目 · ${doc.frontmatter.title}` : `Project · ${doc.frontmatter.title}`;
    if (doc.frontmatter.kind === 'agent') return zh ? `助手专属 · ${doc.frontmatter.scopeId}` : `Agent · ${doc.frontmatter.scopeId}`;
    if (doc.frontmatter.kind === 'journal') return zh ? '情景日志' : 'Journal';
    return zh ? '全局主题' : 'Global Topic';
  };

  const isMobileSubDoc = !activePane && Boolean(activeDocId && activeDocId !== 'profile');

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-base md:flex-row">
      {/* Mobile-Only Top Navigation Bar (< md): 3 intuitive views + search or back bar for sub-notebooks */}
      <div className="shrink-0 border-b border-edge-subtle bg-surface-panel/70 px-3 py-2.5 md:hidden">
        {isMobileSubDoc ? (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => selectDoc('profile')}
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-fg-muted hover:bg-surface-hover hover:text-fg"
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              <span>{zh ? '返回关于你' : 'Back'}</span>
            </button>
            <span className="min-w-0 flex-1 truncate text-right text-xs font-semibold text-fg">
              {activeDoc?.frontmatter.title ?? ''}
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <div className="grid flex-1 grid-cols-3 rounded-lg border border-edge-subtle bg-surface-base p-0.5">
                <button
                  type="button"
                  onClick={() => selectDoc('profile')}
                  className={cn(
                    'rounded-md py-1.5 text-xs font-medium transition-colors',
                    !activePane ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted',
                  )}
                >
                  {zh ? '关于你' : 'About'}
                </button>
                <button
                  type="button"
                  onClick={() => selectPane('timeline')}
                  className={cn(
                    'rounded-md py-1.5 text-xs font-medium transition-colors',
                    activePane === 'timeline' ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted',
                  )}
                >
                  {zh ? '动态' : 'Timeline'}
                  {(tree?.recentRevisionCount ?? 0) > 0 ? ` (${tree!.recentRevisionCount})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => selectPane('settings')}
                  className={cn(
                    'rounded-md py-1.5 text-xs font-medium transition-colors',
                    activePane === 'settings' ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted',
                  )}
                >
                  {zh ? '设置' : 'Settings'}
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileSearchOpen((v) => !v);
                  if (mobileSearchOpen) setSearchInput('');
                }}
                aria-label={zh ? '搜索记忆' : 'Search memory'}
                className={cn(
                  'flex size-8 shrink-0 items-center justify-center rounded-lg border border-edge-subtle transition-colors',
                  mobileSearchOpen ? 'bg-accent-soft text-accent-fg' : 'bg-surface-base text-fg-muted',
                )}
              >
                <Search className="size-3.5" aria-hidden />
              </button>
            </div>

            {mobileSearchOpen ? (
              <div className="space-y-2">
                <input
                  type="search"
                  autoFocus
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={zh ? '搜索全部记忆本...' : 'Search all memories...'}
                  className="h-9 w-full rounded-lg border border-edge bg-surface-base px-3 text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
                />
                {debouncedSearch ? (
                  <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-edge-subtle bg-surface-base p-1.5">
                    {searching ? (
                      <Skeleton className="h-10 w-full rounded-md" />
                    ) : (searchHits?.length ?? 0) > 0 ? (
                      searchHits!.map((hit) => (
                        <button
                          key={hit.entryKey}
                          type="button"
                          onClick={() => {
                            selectDoc(hit.docId);
                            setMobileSearchOpen(false);
                            setSearchInput('');
                          }}
                          className="w-full rounded-md px-2.5 py-2 text-left hover:bg-surface-hover"
                        >
                          <p className="truncate text-xs font-medium text-fg">
                            {hit.docTitle} <span className="font-normal text-fg-subtle">· {hit.sectionTitle}</span>
                          </p>
                          <p className="mt-0.5 line-clamp-2 text-[11px] text-fg-muted">{hit.cleanText}</p>
                        </button>
                      ))
                    ) : (
                      <p className="px-2 py-3 text-center text-xs text-fg-subtle">{zh ? '未找到相关记忆' : 'No matches'}</p>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Desktop Left Rail (hidden on mobile < md): Human-friendly Memory Tree */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-edge-subtle bg-surface-panel/50 md:flex lg:w-72">
        <div className="p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-fg-subtle" aria-hidden />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={zh ? '搜索记忆...' : 'Search memory...'}
              className="h-8 w-full rounded-lg border border-edge bg-surface-base pl-8 pr-2.5 text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
            />
          </div>
        </div>

        {/* Live Search Results Overlay in Left Rail */}
        {debouncedSearch ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            <p className="px-2 pb-1.5 text-[11px] font-medium text-fg-subtle">
              {searching ? (zh ? '检索中...' : 'Searching...') : (zh ? `找到 ${searchHits?.length ?? 0} 条匹配` : `${searchHits?.length ?? 0} matches`)}
            </p>
            {searching ? (
              <div className="space-y-2 px-1">
                <Skeleton className="h-12 w-full rounded-lg" />
                <Skeleton className="h-12 w-full rounded-lg" />
              </div>
            ) : (searchHits?.length ?? 0) > 0 ? (
              <div className="space-y-1">
                {searchHits!.map((hit) => (
                  <button
                    key={hit.entryKey}
                    type="button"
                    onClick={() => {
                      selectDoc(hit.docId);
                      setSearchInput('');
                    }}
                    className="w-full rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors hover:border-edge-subtle hover:bg-surface-hover"
                  >
                    <p className="truncate text-xs font-medium text-fg">
                      {hit.docTitle} <span className="font-normal text-fg-subtle">· {hit.sectionTitle}</span>
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-fg-muted">{hit.cleanText}</p>
                  </button>
                ))}
              </div>
            ) : (
              <p className="px-2 py-4 text-xs text-fg-subtle">{zh ? '未找到相关记忆' : 'No matching memories'}</p>
            )}
          </div>
        ) : (
          <nav className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2.5 pb-4" aria-label="Memory navigation">
            {treeLoading ? (
              <div className="space-y-2 pt-1">
                <Skeleton className="h-8 w-full rounded-lg" />
                <Skeleton className="h-6 w-2/3 rounded-md" />
                <Skeleton className="h-8 w-full rounded-lg" />
                <Skeleton className="h-8 w-full rounded-lg" />
              </div>
            ) : (
              <>
                {/* Core Profile (Default Selected) */}
                <div>
                  <button
                    type="button"
                    onClick={() => selectDoc('profile')}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                      activeDocId === 'profile'
                        ? 'bg-accent-soft font-medium text-accent-fg'
                        : 'text-fg hover:bg-surface-hover',
                    )}
                  >
                    <UserRound className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{zh ? '关于你' : 'About You'}</span>
                    <span className="text-[11px] text-fg-subtle">{tree?.profile?.entryCount ?? 0}</span>
                  </button>
                </div>

                {/* Projects */}
                <div>
                  <div className="mb-1 flex items-center justify-between px-2.5">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
                      {zh ? '项目记忆' : 'Projects'}
                    </span>
                    <button
                      type="button"
                      onClick={() => { setCreateKind('project'); setCreateOpen(true); }}
                      className="rounded p-0.5 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                      title={zh ? '新建项目记忆' : 'New project memory'}
                    >
                      <Plus className="size-3.5" aria-hidden />
                    </button>
                  </div>
                  <div className="space-y-0.5">
                    {(tree?.projects ?? []).map((doc) => (
                      <SidebarDocButton
                        key={doc.docId}
                        doc={doc}
                        active={activeDocId === doc.docId}
                        icon={<FolderKanban className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />}
                        onClick={() => selectDoc(doc.docId)}
                      />
                    ))}
                    {(tree?.projects.length ?? 0) === 0 ? (
                      <p className="px-2.5 py-1 text-xs text-fg-subtle">{zh ? '暂无项目记忆' : 'No projects yet'}</p>
                    ) : null}
                  </div>
                </div>

                {/* Topics */}
                <div>
                  <div className="mb-1 flex items-center justify-between px-2.5">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
                      {zh ? '主题笔记' : 'Topics'}
                    </span>
                    <button
                      type="button"
                      onClick={() => { setCreateKind('topic'); setCreateOpen(true); }}
                      className="rounded p-0.5 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                      title={zh ? '新建主题笔记' : 'New topic note'}
                    >
                      <Plus className="size-3.5" aria-hidden />
                    </button>
                  </div>
                  <div className="space-y-0.5">
                    {(tree?.topics ?? []).map((doc) => (
                      <SidebarDocButton
                        key={doc.docId}
                        doc={doc}
                        active={activeDocId === doc.docId}
                        icon={<Tag className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />}
                        onClick={() => selectDoc(doc.docId)}
                      />
                    ))}
                    {(tree?.topics.length ?? 0) === 0 ? (
                      <p className="px-2.5 py-1 text-xs text-fg-subtle">{zh ? '暂无主题笔记' : 'No topics yet'}</p>
                    ) : null}
                  </div>
                </div>

                {/* Agent-specific Notes (only if any exist) */}
                {(tree?.agents.length ?? 0) > 0 ? (
                  <div>
                    <p className="mb-1 px-2.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
                      {zh ? '助手专属' : 'Agents'}
                    </p>
                    <div className="space-y-0.5">
                      {tree!.agents.map((doc) => (
                        <SidebarDocButton
                          key={doc.docId}
                          doc={doc}
                          active={activeDocId === doc.docId}
                          icon={<Bot className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />}
                          onClick={() => selectDoc(doc.docId)}
                        />
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Recent Journals */}
                {(tree?.journals.length ?? 0) > 0 ? (
                  <div>
                    <p className="mb-1 px-2.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
                      {zh ? '近期日志' : 'Journals'}
                    </p>
                    <div className="space-y-0.5">
                      {tree!.journals.slice(0, 6).map((doc) => (
                        <SidebarDocButton
                          key={doc.docId}
                          doc={doc}
                          active={activeDocId === doc.docId}
                          icon={<Calendar className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />}
                          onClick={() => selectDoc(doc.docId)}
                        />
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </nav>
        )}

        {/* Bottom Pinned Rail Actions: Memory Timeline & Privacy/Settings */}
        <div className="border-t border-edge-subtle p-2.5 space-y-0.5">
          <button
            type="button"
            onClick={() => selectPane('timeline')}
            className={cn(
              'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
              activePane === 'timeline'
                ? 'bg-accent-soft font-medium text-accent-fg'
                : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
            )}
          >
            <History className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            <span className="flex-1">{zh ? '记忆动态' : 'Timeline & Diff'}</span>
            {(tree?.recentRevisionCount ?? 0) > 0 ? (
              <span className="rounded-full bg-surface-hover px-1.5 py-0.5 text-[10px] tabular-nums text-fg-subtle">
                {tree!.recentRevisionCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => selectPane('settings')}
            className={cn(
              'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
              activePane === 'settings'
                ? 'bg-accent-soft font-medium text-accent-fg'
                : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
            )}
          >
            <Settings2 className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            <span className="flex-1">{zh ? '隐私与设置' : 'Privacy & Settings'}</span>
          </button>
        </div>
      </aside>

      {/* Right Main Workspace */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-5 px-4 py-5 sm:px-7 sm:py-6">
          {/* Status / Undo Toast Banner */}
          {bannerMessage ? (
            <div
              role="status"
              className={cn(
                'flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs',
                bannerMessage.tone === 'error'
                  ? 'border-danger/40 bg-danger/10 text-danger'
                  : 'border-edge-subtle bg-surface-panel text-fg',
              )}
            >
              <span>{bannerMessage.text}</span>
              <div className="flex shrink-0 items-center gap-2">
                {bannerMessage.revertId ? (
                  <button
                    type="button"
                    onClick={() => void handleRevert(bannerMessage.revertId!)}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium text-accent-fg hover:bg-accent-soft"
                  >
                    <RotateCcw className="size-3" />
                    <span>{zh ? '撤销' : 'Undo'}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setBannerMessage(null)}
                  className="text-fg-subtle hover:text-fg"
                  aria-label="Dismiss"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
          ) : null}

          {/* PANE 1: TIMELINE & DIFF */}
          {activePane === 'timeline' ? (
            <div className="space-y-4">
              <header className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg font-semibold text-fg">{zh ? '记忆动态' : 'Memory Timeline'}</h1>
                  <p className="mt-0.5 text-xs text-fg-muted">
                    {zh
                      ? '透明记录每一次对话习得、手动编辑、外部文件同步与夜间整理，支持随时查看 Diff 并一键还原。'
                      : 'Every change from chats, background learning, external edits, and consolidation with 1-click revert.'}
                  </p>
                </div>
                {tree?.lastDreamingSummary ? (
                  <span className="rounded-lg border border-edge-subtle bg-surface-panel px-2.5 py-1 text-xs text-fg-muted">
                    {zh ? '上次整理：' : 'Last run: '}{tree.lastDreamingSummary}
                  </span>
                ) : null}
              </header>

              {revisionsLoading ? (
                <div className="space-y-3">
                  <Skeleton className="h-20 w-full rounded-xl" />
                  <Skeleton className="h-20 w-full rounded-xl" />
                  <Skeleton className="h-20 w-full rounded-xl" />
                </div>
              ) : (revisions?.length ?? 0) === 0 ? (
                <div className="rounded-xl border border-edge-subtle bg-surface-panel p-8 text-center text-sm text-fg-muted">
                  {zh ? '暂无记忆变更记录' : 'No revisions yet'}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {revisions!.map((rev) => {
                    const expanded = expandedRevisionIds.has(rev.revisionId);
                    return (
                      <article
                        key={rev.revisionId}
                        className="overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                          <button
                            type="button"
                            onClick={() => setExpandedRevisionIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(rev.revisionId)) next.delete(rev.revisionId);
                              else next.add(rev.revisionId);
                              return next;
                            })}
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            <ChevronDown
                              className={cn('size-4 shrink-0 text-fg-subtle transition-transform', expanded && 'rotate-180')}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[11px] font-medium text-fg-muted">
                                  {actorLabel(rev.actor, zh)}
                                </span>
                                <span className="text-sm font-medium text-fg">{rev.summary}</span>
                                {rev.revertedAt ? (
                                  <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                                    {zh ? '已还原' : 'Reverted'}
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-0.5 text-xs text-fg-subtle">
                                {rev.docTitle} · {formatRelativeTime(rev.createdAt, zh)}
                              </p>
                            </div>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => selectDoc(rev.docId)}
                              className="rounded-md px-2 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                            >
                              {zh ? '打开' : 'Open'}
                            </button>
                            {!rev.revertedAt && rev.action !== 'revert' ? (
                              <Button
                                type="button"
                                variant="ghost"
                                className="h-7 gap-1 px-2.5 text-xs"
                                disabled={revertingRevId === rev.revisionId}
                                onClick={() => void handleRevert(rev.revisionId)}
                              >
                                {revertingRevId === rev.revisionId
                                  ? <Loader2 className="size-3.5 animate-spin" />
                                  : <RotateCcw className="size-3.5" />}
                                <span>{zh ? '还原' : 'Revert'}</span>
                              </Button>
                            ) : null}
                          </div>
                        </div>
                        {expanded ? (
                          <div className="border-t border-edge-subtle px-4 py-3">
                            <MemoryDiffView diff={rev.diffUnified} zh={zh} />
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          ) : activePane === 'settings' ? (
            /* PANE 2: PRIVACY & ENGINE SETTINGS */
            <div className="space-y-5">
              <header>
                <h1 className="text-lg font-semibold text-fg">{zh ? '隐私与记忆引擎' : 'Privacy & Engine'}</h1>
                <p className="mt-0.5 text-xs text-fg-muted">
                  {zh
                    ? '所有记忆以纯 Markdown 文件存放在你的本机 ~/.xopc/memory/，SQLite 仅保存可随时重建的检索索引。'
                    : 'All memories live as plain Markdown under ~/.xopc/memory/ with a rebuildable SQLite FTS5 shadow index.'}
                </p>
              </header>

              {privacyLoading ? (
                <section className="space-y-3 rounded-xl border border-edge-subtle bg-surface-panel p-4">
                  <Skeleton className="h-12 w-full rounded-lg" />
                  <Skeleton className="h-12 w-full rounded-lg" />
                  <Skeleton className="h-12 w-full rounded-lg" />
                  <Skeleton className="h-12 w-full rounded-lg" />
                </section>
              ) : privacyError ? (
                <section role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-danger">
                  <span>{zh ? '加载记忆隐私设置失败，请重试。' : 'Failed to load memory privacy settings.'}</span>
                  <Button type="button" variant="secondary" className="h-7 px-2.5 text-xs" onClick={() => void mutatePrivacy()}>
                    {zh ? '重试' : 'Retry'}
                  </Button>
                </section>
              ) : (
                <section className="divide-y divide-edge-subtle rounded-xl border border-edge-subtle bg-surface-panel">
                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <p className="text-sm font-medium text-fg">{zh ? '启用长期记忆' : 'Long-term memory'}</p>
                    <p className="text-xs text-fg-muted">
                      {zh ? '允许助手读取你的核心画像与主题笔记，并在对话中持续沉淀新记忆。' : 'Allow xopc to reference and learn across conversations.'}
                    </p>
                  </div>
                  <SwitchToggle
                    checked={privacySettings?.memoryEnabled ?? true}
                    disabled={savingPrivacy}
                    onChange={async (next) => {
                      setSavingPrivacy(true);
                      try {
                        await updateMemoryPrivacySettings({ memoryEnabled: next });
                        await mutatePrivacy();
                      } catch (err) {
                        setBannerMessage({
                          text: err instanceof Error ? err.message : (zh ? '保存设置失败' : 'Failed to save setting'),
                          tone: 'error',
                        });
                      } finally { setSavingPrivacy(false); }
                    }}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <p className="text-sm font-medium text-fg">{zh ? '显示回答参考记忆' : 'Show memory references in chat'}</p>
                    <p className="text-xs text-fg-muted">
                      {zh ? '在助手回复的更多菜单中显示「参考了 N 条记忆」，点击可溯源、纠错或遗忘。' : 'Show referenced memories in the answer menu to inspect, correct, or forget them.'}
                    </p>
                  </div>
                  <SwitchToggle
                    checked={privacySettings?.showMemoryReferences ?? true}
                    disabled={savingPrivacy}
                    onChange={async (next) => {
                      setSavingPrivacy(true);
                      try {
                        await updateMemoryPrivacySettings({ showMemoryReferences: next });
                        await mutatePrivacy();
                      } catch (err) {
                        setBannerMessage({
                          text: err instanceof Error ? err.message : (zh ? '保存设置失败' : 'Failed to save setting'),
                          tone: 'error',
                        });
                      } finally { setSavingPrivacy(false); }
                    }}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <p className="text-sm font-medium text-fg">{zh ? '个人敏感信息策略' : 'Sensitive information policy'}</p>
                    <p className="text-xs text-fg-muted">
                      {zh ? '真实密钥与证件号码始终拦截；此处控制家庭住址、健康等个人信息的写入方式。' : 'Secrets are always blocked; controls personal info like health or home address.'}
                    </p>
                  </div>
                  <div className="w-44">
                    <Select
                      value={privacySettings?.sensitiveWritePolicy ?? 'confirm'}
                      onChange={async (e) => {
                        const val = e.target.value as MemoryPrivacySettings['sensitiveWritePolicy'];
                        setSavingPrivacy(true);
                        try {
                          await updateMemoryPrivacySettings({ sensitiveWritePolicy: val });
                          await mutatePrivacy();
                        } catch (err) {
                          setBannerMessage({
                            text: err instanceof Error ? err.message : (zh ? '保存设置失败' : 'Failed to save setting'),
                            tone: 'error',
                          });
                        } finally { setSavingPrivacy(false); }
                      }}
                    >
                      <SelectOption value="confirm">{zh ? '写入前询问' : 'Ask first'}</SelectOption>
                      <SelectOption value="deny">{zh ? '永不自动保存' : 'Never save'}</SelectOption>
                      <SelectOption value="allow">{zh ? '允许保存' : 'Allow'}</SelectOption>
                    </Select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <div>
                    <p className="text-sm font-medium text-fg">{zh ? '数据导出与导入' : 'Export & Import'}</p>
                    <p className="text-xs text-fg-muted">
                      {zh
                        ? `共 ${tree?.totalEntries ?? 0} 条记忆，支持随时完整导出或从其他 AI 工具导入。`
                        : `${tree?.totalEntries ?? 0} memories stored locally. Export anytime or import from other AI tools.`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="secondary" className="h-7 gap-1 px-2.5 text-xs" onClick={() => void handleExport()}>
                      <Download className="size-3.5" />
                      <span>{zh ? '导出全部记忆' : 'Export'}</span>
                    </Button>
                    <Link
                      to="/settings/imports"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-edge bg-surface-base px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-hover"
                    >
                      <span>{zh ? '从其他 AI 导入' : 'Import'}</span>
                    </Link>
                  </div>
                </div>
                </section>
              )}

              <SettingsAdvancedGate>
                <div className="space-y-4">
                  <section className="rounded-xl border border-edge-subtle bg-surface-panel px-4 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-fg">{zh ? '维护与本地目录' : 'Maintenance & Local Storage'}</p>
                        <p className="text-xs text-fg-muted">
                          {zh
                            ? '手动触发记忆整理、重建全文检索索引，或复制本地 Markdown 存储路径。'
                            : 'Manually trigger consolidation, rebuild the FTS5 index, or copy the local Markdown folder path.'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-7 gap-1 px-2.5 text-xs"
                          onClick={() => void handleConsolidate()}
                          disabled={consolidating}
                        >
                          {consolidating ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                          <span>{zh ? '立即整理' : 'Consolidate'}</span>
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-7 gap-1 px-2.5 text-xs"
                          onClick={() => void handleReindex()}
                          disabled={reindexing}
                        >
                          {reindexing ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                          <span>{zh ? '重建 FTS5 索引' : 'Rebuild Index'}</span>
                        </Button>
                        {tree?.memoryDir ? (
                          <Button
                            type="button"
                            variant="secondary"
                            className="h-7 gap-1 px-2.5 text-xs"
                            onClick={() => void handleCopyDir()}
                            title={tree.memoryDir}
                          >
                            {copiedPath ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                            <span>{copiedPath ? (zh ? '已复制路径' : 'Copied') : '~/.xopc/memory'}</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </section>
                  <MemoryRecallDebugger zh={zh} />
                </div>
              </SettingsAdvancedGate>
            </div>
          ) : docLoading ? (
            /* LOADING SKELETON */
            <div className="space-y-4">
              <Skeleton className="h-10 w-1/3 rounded-lg" />
              <Skeleton className="h-32 w-full rounded-2xl" />
              <Skeleton className="h-44 w-full rounded-2xl" />
            </div>
          ) : docError || treeError || !activeDoc ? (
            /* ERROR / NOT FOUND STATE */
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-edge bg-surface-panel px-6 py-12 text-center" role="alert">
              <p className="text-sm font-medium text-fg">
                {zh ? '无法加载此记忆文档（可能已被删除或网络异常）' : 'Unable to load this memory document (it may have been deleted or failed to fetch).'}
              </p>
              <div className="flex items-center gap-2">
                <Button type="button" variant="secondary" className="h-8 px-3 text-xs" onClick={() => { void mutateTree(); void mutateDoc(); }}>
                  {zh ? '重试' : 'Retry'}
                </Button>
                {activeDocId !== 'profile' ? (
                  <Button type="button" variant="primary" className="h-8 px-3 text-xs" onClick={() => selectDoc('profile')}>
                    {zh ? '返回核心画像' : 'Back to Profile'}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            /* PANE 3: DOCUMENT WORKSPACE (Card View default + 1-click Markdown Source toggle) */
            <div className="space-y-5">
              {/* Document Header */}
              <header className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-xl font-semibold text-fg">{activeDoc.frontmatter.title}</h1>
                    <span className="rounded-full border border-edge-subtle bg-surface-panel px-2.5 py-0.5 text-[11px] font-medium text-fg-muted">
                      {scopeBadgeLabel(activeDoc)}
                    </span>
                    {activeDoc.frontmatter.kind === 'profile'
                      && (viewMode !== 'cards' || activeDoc.charCount > Math.floor((tree?.profileCharLimit ?? 2500) * 0.8)) ? (
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[11px] tabular-nums',
                          activeDoc.charCount > (tree?.profileCharLimit ?? 2500)
                            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                            : 'bg-surface-panel text-fg-subtle',
                        )}
                      >
                        {activeDoc.charCount} / {tree?.profileCharLimit ?? 2500} {zh ? '字' : 'chars'}
                      </span>
                    ) : null}
                  </div>
                  {activeDoc.frontmatter.summary && activeDoc.frontmatter.kind !== 'profile' ? (
                    <p className="mt-1 text-xs text-fg-muted">{activeDoc.frontmatter.summary}</p>
                  ) : null}
                </div>

                {/* Top-Right Source Toggle: Calm single action by default; Visual/Markdown bar only when editing source */}
                <div className="flex shrink-0 items-center gap-2">
                  {viewMode === 'cards' ? (
                    <button
                      type="button"
                      onClick={() => setViewMode('visual')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-edge-subtle bg-surface-panel px-2.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                    >
                      <Code2 className="size-3.5" aria-hidden />
                      <span>{zh ? '编辑原文' : 'Edit source'}</span>
                    </button>
                  ) : (
                    <div
                      role="group"
                      aria-label={zh ? '视图模式' : 'View mode'}
                      className="inline-flex rounded-lg border border-edge-subtle bg-surface-panel p-0.5"
                    >
                      <button
                        type="button"
                        aria-pressed={false}
                        onClick={() => setViewMode('cards')}
                        className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:text-fg"
                      >
                        <LayoutGrid className="size-3.5" aria-hidden />
                        <span>{zh ? '返回卡片' : 'Cards'}</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={viewMode === 'visual'}
                        onClick={() => setViewMode('visual')}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                          viewMode === 'visual' ? 'bg-surface-base text-fg shadow-xs' : 'text-fg-muted hover:text-fg',
                        )}
                      >
                        <Pencil className="size-3.5" aria-hidden />
                        <span>{zh ? '可视化' : 'Visual'}</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={viewMode === 'markdown'}
                        onClick={() => setViewMode('markdown')}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                          viewMode === 'markdown' ? 'bg-surface-base text-fg shadow-xs' : 'text-fg-muted hover:text-fg',
                        )}
                      >
                        <Code2 className="size-3.5" aria-hidden />
                        <span>{zh ? 'Markdown' : 'Markdown'}</span>
                      </button>
                    </div>
                  )}

                  {activeDoc.frontmatter.kind !== 'profile' ? (
                    <button
                      type="button"
                      onClick={() => void handleDeleteCurrentDoc()}
                      className="flex size-8 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-danger/10 hover:text-danger"
                      title={zh ? '删除此文档' : 'Delete document'}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  ) : null}
                </div>
              </header>

              {/* HERO CARD ON PROFILE: "AI 眼中的你" + One-Line Correction Box */}
              {activeDoc.frontmatter.kind === 'profile' && viewMode === 'cards' ? (
                <section className="overflow-hidden rounded-2xl border border-edge bg-surface-panel">
                  <div className="space-y-2.5 px-5 py-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-medium text-accent-fg">
                        <Sparkles className="size-3.5" aria-hidden />
                        <span>{zh ? 'AI 眼中的你' : 'How xopc understands you'}</span>
                      </div>
                      <button
                        type="button"
                        onClick={handleRefreshUnderstanding}
                        className="text-xs font-medium text-accent-fg transition-opacity hover:opacity-80"
                      >
                        {zh ? '重新了解我 →' : 'Refresh via chat →'}
                      </button>
                    </div>
                    <p className="text-sm leading-7 text-fg">
                      {activeDoc.narrativeSummary || (zh
                        ? '还没有足够的了解。你可以在下方直接用一句话介绍自己或修正偏好。'
                        : 'Not enough context yet. Introduce yourself or add a preference below.')}
                    </p>
                  </div>
                  <form
                    onSubmit={(e) => void handleQuickCorrect(e)}
                    className="flex items-center gap-2 border-t border-edge-subtle bg-surface-base/70 px-4 py-2.5"
                  >
                    <input
                      type="text"
                      value={quickInput}
                      onChange={(e) => setQuickInput(e.target.value)}
                      placeholder={zh
                        ? '有不准确或想补充的？直接说一句，如“以后叫我 Mic，回答尽量先给结论”'
                        : 'Correct or add anything in one sentence, e.g. "Call me Alex and keep replies concise"'}
                      className="h-8 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
                    />
                    <Button type="submit" className="h-7 gap-1 px-2.5 text-xs" disabled={quickBusy || !quickInput.trim()}>
                      {quickBusy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                      <span>{zh ? '即时修正' : 'Apply'}</span>
                    </Button>
                  </form>
                </section>
              ) : null}

              {/* VIEW MODE A: VISUAL / MARKDOWN WORKSPACE */}
              {viewMode === 'visual' || viewMode === 'markdown' ? (
                <MemoryMarkdownWorkspace
                  docId={activeDoc.docId}
                  contentHash={activeDoc.contentHash}
                  relPath={activeDoc.relPath}
                  mode={viewMode}
                  draft={rawDraft}
                  dirty={rawDirty}
                  saving={savingRaw}
                  zh={zh}
                  onChangeDraft={setRawDraft}
                  onSave={handleSaveRaw}
                />
              ) : (
                /* VIEW MODE B: DEFAULT STRUCTURED CARD VIEW */
                <div className="space-y-4">
                  {visibleSections.map((section) => {
                    const isHistorySection = section.title === '历史变更';
                    return (
                      <section
                        key={section.title}
                        className="overflow-hidden rounded-2xl border border-edge-subtle bg-surface-panel"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-edge-subtle px-4 py-3">
                          <div className="flex items-center gap-2">
                            <h2 className="text-sm font-semibold text-fg">{section.title}</h2>
                            <span className="text-xs tabular-nums text-fg-subtle">{section.entries.length}</span>
                          </div>
                          {!isHistorySection ? (
                            <button
                              type="button"
                              onClick={() => {
                                setAddingSection(addingSection === section.title ? null : section.title);
                                setNewEntryText('');
                                setNewEntryHardRule(false);
                                setNewEntryPinned(false);
                              }}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-soft"
                            >
                              <Plus className="size-3.5" aria-hidden />
                              <span>{zh ? '添加' : 'Add'}</span>
                            </button>
                          ) : null}
                        </div>

                        {/* Inline Add Form */}
                        {addingSection === section.title ? (
                          <div className="space-y-2.5 border-b border-edge-subtle bg-surface-base/60 px-4 py-3">
                            <textarea
                              value={newEntryText}
                              onChange={(e) => setNewEntryText(e.target.value)}
                              rows={2}
                              autoFocus
                              placeholder={zh ? `在「${section.title}」中添加一条记忆...` : `Add a memory under "${section.title}"...`}
                              className="w-full rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-3 text-xs text-fg-muted">
                                <label className="inline-flex cursor-pointer items-center gap-1.5">
                                  <input
                                    type="checkbox"
                                    checked={newEntryPinned}
                                    onChange={(e) => setNewEntryPinned(e.target.checked)}
                                    className="accent-accent"
                                  />
                                  <span>{zh ? '置顶（永不衰减）' : 'Pin'}</span>
                                </label>
                                {activeDoc.frontmatter.kind === 'profile' ? (
                                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                                    <input
                                      type="checkbox"
                                      checked={newEntryHardRule}
                                      onChange={(e) => setNewEntryHardRule(e.target.checked)}
                                      className="accent-accent"
                                    />
                                    <span>{zh ? '标记为硬规则' : 'Hard rule'}</span>
                                  </label>
                                ) : null}
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Button type="button" variant="ghost" className="h-7 gap-1 px-2.5 text-xs" onClick={() => setAddingSection(null)}>
                                  {zh ? '取消' : 'Cancel'}
                                </Button>
                                <Button
                                  type="button"
                                  className="h-7 gap-1 px-2.5 text-xs"
                                  disabled={!newEntryText.trim() || busyEntryKey === `add:${section.title}`}
                                  onClick={() => void handleAddEntry(section.title)}
                                >
                                  {zh ? '保存' : 'Save'}
                                </Button>
                              </div>
                            </div>
                          </div>
                        ) : null}

                        {/* Entries List */}
                        {section.entries.length === 0 ? (
                          <p className="px-4 py-5 text-xs text-fg-subtle">
                            {zh ? '暂无条目，点击右上角「+ 添加」或在对话中自然提及。' : 'No entries yet.'}
                          </p>
                        ) : (
                          <div className="divide-y divide-edge-subtle">
                            {section.entries.map((entry) => {
                              const isEditing = editingEntryKey === entry.entryKey;
                              const isBusy = busyEntryKey === entry.entryKey;
                              return (
                                <div key={entry.entryKey} className="group px-4 py-3 transition-colors hover:bg-surface-hover/40">
                                  {isEditing ? (
                                    <div className="space-y-2">
                                      <textarea
                                        value={editingEntryText}
                                        onChange={(e) => setEditingEntryText(e.target.value)}
                                        rows={2}
                                        autoFocus
                                        className="w-full rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none"
                                      />
                                      <div className="flex justify-end gap-1.5">
                                        <Button type="button" variant="ghost" className="h-7 gap-1 px-2.5 text-xs" onClick={() => setEditingEntryKey(null)}>
                                          {zh ? '取消' : 'Cancel'}
                                        </Button>
                                        <Button
                                          type="button"
                                          className="h-7 gap-1 px-2.5 text-xs"
                                          disabled={!editingEntryText.trim() || isBusy}
                                          onClick={() => void handleReplaceEntry(entry)}
                                        >
                                          {zh ? '保存修改' : 'Save'}
                                        </Button>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="flex items-start gap-2.5">
                                      {entry.checked !== null ? (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleEntryAction(entry, 'toggle_check')}
                                          className="mt-0.5 shrink-0 text-fg-muted hover:text-accent-fg"
                                          aria-label={entry.checked ? 'Mark open' : 'Mark done'}
                                        >
                                          {entry.checked
                                            ? <CheckSquare className="size-4 text-accent-fg" />
                                            : <Square className="size-4" />}
                                        </button>
                                      ) : null}

                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          {entry.pinned ? (
                                            <span className="inline-flex items-center gap-0.5 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent-fg">
                                              <Pin className="size-2.5" aria-hidden />
                                              {zh ? '置顶' : 'Pinned'}
                                            </span>
                                          ) : null}
                                          {entry.isHardRule ? (
                                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                              <Shield className="size-2.5" aria-hidden />
                                              {zh ? '硬规则' : 'Rule'}
                                            </span>
                                          ) : null}
                                          <p
                                            className={cn(
                                              'text-sm leading-6 text-fg',
                                              entry.checked && 'line-through text-fg-subtle',
                                            )}
                                          >
                                            {entry.cleanText}
                                          </p>
                                        </div>

                                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-fg-subtle">
                                          <span>{originBadgeText(entry.origin, zh)}</span>
                                          {entry.entryDate ? <span>· {entry.entryDate}</span> : null}
                                          {entry.sourceRef ? (
                                            <button
                                              type="button"
                                              onClick={() => navigateToSourceChat(entry.sourceRef!)}
                                              className="inline-flex items-center gap-0.5 text-accent-fg hover:underline"
                                            >
                                              <span>{zh ? '查看原对话' : 'Source chat'}</span>
                                              <ArrowUpRight className="size-3" aria-hidden />
                                            </button>
                                          ) : null}
                                        </div>
                                      </div>

                                      {/* Hover/Focus Row Actions */}
                                      <div className="flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleEntryAction(entry, 'toggle_pin')}
                                          className={cn(
                                            'rounded-md p-1.5 transition-colors hover:bg-surface-hover',
                                            entry.pinned ? 'text-accent-fg' : 'text-fg-subtle hover:text-fg',
                                          )}
                                          title={entry.pinned ? (zh ? '取消置顶' : 'Unpin') : (zh ? '置顶' : 'Pin')}
                                        >
                                          <Pin className="size-3.5" aria-hidden />
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => {
                                            setEditingEntryKey(entry.entryKey);
                                            setEditingEntryText(entry.cleanText);
                                          }}
                                          className="rounded-md p-1.5 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                                          title={zh ? '编辑' : 'Edit'}
                                        >
                                          <Edit3 className="size-3.5" aria-hidden />
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleEntryAction(entry, 'remove')}
                                          className="rounded-md p-1.5 text-fg-subtle transition-colors hover:bg-danger/10 hover:text-danger"
                                          title={zh ? '遗忘并删除' : 'Forget'}
                                        >
                                          <Trash2 className="size-3.5" aria-hidden />
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </section>
                    );
                  })}

                  {/* Mobile-Only Notebooks Section on Profile ("我的记忆本"): 1-tap drill-down into Projects / Topics / Agents / Journals */}
                  {activeDoc.frontmatter.kind === 'profile' && tree ? (
                    <section className="overflow-hidden rounded-2xl border border-edge-subtle bg-surface-panel md:hidden">
                      <div className="flex items-center justify-between gap-2 border-b border-edge-subtle px-4 py-3">
                        <h2 className="text-sm font-semibold text-fg">{zh ? '我的记忆本' : 'Memory Notebooks'}</h2>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => { setCreateKind('project'); setCreateOpen(true); }}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent-fg hover:bg-accent-soft"
                          >
                            <Plus className="size-3.5" aria-hidden />
                            <span>{zh ? '项目' : 'Project'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setCreateKind('topic'); setCreateOpen(true); }}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-fg-muted hover:bg-surface-hover"
                          >
                            <Plus className="size-3.5" aria-hidden />
                            <span>{zh ? '主题' : 'Topic'}</span>
                          </button>
                        </div>
                      </div>
                      <div className="divide-y divide-edge-subtle">
                        {[
                          ...tree.projects.map((d) => ({ doc: d, icon: <FolderKanban className="size-4 text-accent-fg" />, tag: zh ? '项目' : 'Project' })),
                          ...tree.topics.map((d) => ({ doc: d, icon: <Tag className="size-4 text-fg-muted" />, tag: zh ? '主题' : 'Topic' })),
                          ...tree.agents.map((d) => ({ doc: d, icon: <Bot className="size-4 text-fg-muted" />, tag: zh ? '助手' : 'Agent' })),
                          ...tree.journals.slice(0, 3).map((d) => ({ doc: d, icon: <Calendar className="size-4 text-fg-muted" />, tag: zh ? '日志' : 'Journal' })),
                        ].map(({ doc, icon, tag }) => (
                          <button
                            key={doc.docId}
                            type="button"
                            onClick={() => selectDoc(doc.docId)}
                            className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-hover"
                          >
                            <span className="shrink-0">{icon}</span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-sm font-medium text-fg">{doc.title}</span>
                                <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[10px] text-fg-subtle">{tag}</span>
                              </div>
                              {doc.summary ? (
                                <p className="mt-0.5 truncate text-xs text-fg-muted">{doc.summary}</p>
                              ) : null}
                            </div>
                            <span className="shrink-0 text-xs tabular-nums text-fg-subtle">{doc.entryCount}</span>
                            <ChevronRight className="size-4 shrink-0 text-fg-subtle" aria-hidden />
                          </button>
                        ))}
                        {tree.projects.length === 0 && tree.topics.length === 0 && tree.agents.length === 0 && tree.journals.length === 0 ? (
                          <p className="px-4 py-5 text-xs text-fg-subtle">
                            {zh ? '还没有项目或主题记忆本，点击右上角新建，或在对话中直接让助手记住。' : 'No notebooks yet.'}
                          </p>
                        ) : null}
                      </div>
                    </section>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Fixed-Size Create Project / Topic Memory Dialog */}
      <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim/60" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(24rem,calc(100dvh-2rem))] w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-popover outline-none">
            <header className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">
                {createKind === 'project'
                  ? (zh ? '新建项目记忆' : 'New project memory')
                  : (zh ? '新建主题笔记' : 'New topic note')}
              </Dialog.Title>
              <Dialog.Close asChild>
                <button type="button" className="rounded-lg p-1 text-fg-muted hover:bg-surface-hover hover:text-fg" aria-label="Close">
                  <X className="size-4" />
                </button>
              </Dialog.Close>
            </header>
            <form onSubmit={(e) => void handleCreateDoc(e)} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-fg-muted">
                    {createKind === 'project' ? (zh ? '项目名称' : 'Project name') : (zh ? '主题名称' : 'Topic name')}
                  </label>
                  <input
                    type="text"
                    required
                    value={createTitle}
                    onChange={(e) => setCreateTitle(e.target.value)}
                    placeholder={createKind === 'project' ? (zh ? '例如：xopc、个人官网' : 'e.g. xopc') : (zh ? '例如：工程习惯、阅读清单' : 'e.g. Engineering habits')}
                    className="h-9 w-full rounded-lg border border-edge bg-surface-base px-3 text-sm text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-fg-muted">
                    {zh ? '一句话摘要（用于帮助助手自动定位这份记忆）' : 'One-line summary (helps xopc route to this note)'}
                  </label>
                  <textarea
                    rows={3}
                    value={createSummary}
                    onChange={(e) => setCreateSummary(e.target.value)}
                    placeholder={zh ? '例如：架构决策、发布流程规范与已知踩坑' : 'Architecture decisions, release rules, and lessons learned'}
                    className="w-full rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
                  />
                </div>
              </div>
              <footer className="flex shrink-0 justify-end gap-2 border-t border-edge-subtle px-5 py-3">
                <Button type="button" variant="ghost" className="h-7 gap-1 px-2.5 text-xs" onClick={() => setCreateOpen(false)}>
                  {zh ? '取消' : 'Cancel'}
                </Button>
                <Button type="submit" className="h-7 gap-1 px-2.5 text-xs" disabled={!createTitle.trim() || creatingDoc}>
                  {creatingDoc ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  <span>{zh ? '创建' : 'Create'}</span>
                </Button>
              </footer>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

function SidebarDocButton({
  doc,
  active,
  icon,
  onClick,
}: {
  doc: IndexedMemoryDoc;
  active: boolean;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
        active
          ? 'bg-accent-soft font-medium text-accent-fg'
          : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{doc.title}</span>
      <span className="shrink-0 text-[11px] tabular-nums text-fg-subtle">{doc.entryCount}</span>
    </button>
  );
}

function SwitchToggle({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50',
        checked ? 'bg-accent' : 'bg-edge',
      )}
    >
      <span
        className={cn(
          'inline-block size-4 rounded-full bg-white shadow-xs transition-transform',
          checked ? 'translate-x-4.5' : 'translate-x-0.5',
        )}
      />
    </button>
  );
}
