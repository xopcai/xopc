import type { SessionContextItem } from '@xopcai/gateway-contract';
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Pin,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { useState, type FormEvent, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';

import type { WorkspaceFileLinkTarget } from '@/components/markdown/internal-links';
import { messages } from '@/i18n/messages';
import { openExternalHttpLink } from '@/lib/app-link';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

import {
  contextItemIconBadgeClassName,
  copyValueForContextItem,
  openContextFileInRightWorkspace,
  pinContextItemToProject,
  removeContextItem,
  resolveContextItemAction,
  resolveContextItemVisual,
} from './context-item-actions';
import { ContextItemPreviewDialog } from './context-item-preview-dialog';
import { sessionContextCopy } from './session-context-copy';

export interface ContextItemsSectionProps {
  items: SessionContextItem[];
  language: string;
  projectId?: string;
  conversationId?: string | null;
  returnTo?: string;
  onNavigate?: () => void;
  onOpenFile?: (target: WorkspaceFileLinkTarget, item: SessionContextItem) => void;
  onPreviewItem?: (item: SessionContextItem) => void;
  onMutate?: () => void | Promise<unknown>;
  maxVisible?: number;
  showEmptyHint?: boolean;
}

export function ContextItemsSection({
  items,
  language,
  projectId,
  conversationId,
  returnTo = '/chat',
  onNavigate,
  onOpenFile,
  onPreviewItem,
  onMutate,
  maxVisible = 5,
  showEmptyHint = false,
}: ContextItemsSectionProps) {
  const copy = sessionContextCopy(language);
  const fileReferenceMessages = messages(language === 'zh' ? 'zh' : 'en').chat.fileReference;
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [targetInput, setTargetInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [summaryInput, setSummaryInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [curating, setCurating] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [localPreviewItem, setLocalPreviewItem] = useState<SessionContextItem | null>(null);

  const canSave = Boolean(projectId || conversationId);
  const visibleItems = expanded ? items : items.slice(0, maxVisible);

  const handleCopy = (item: SessionContextItem) => {
    void copyTextToClipboard(copyValueForContextItem(item)).then((ok) => {
      if (!ok) return;
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === item.id ? null : cur)), 1200);
    });
  };

  const handleExternalClick = (event: MouseEvent<HTMLAnchorElement>, url: string) => {
    if (
      !event.defaultPrevented
      && event.button === 0
      && !event.metaKey
      && !event.ctrlKey
      && !event.shiftKey
      && !event.altKey
      && window.electronAPI?.shell?.openExternalUrl
    ) {
      event.preventDefault();
      void openExternalHttpLink(url);
    }
    onNavigate?.();
  };

  const handleAddSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const rawTarget = targetInput.trim();
    if (!rawTarget || saving || !canSave) return;
    setSaving(true);
    setSaveError(null);
    const isUrl = /^https?:\/\//i.test(rawTarget);
    const kind = isUrl ? 'link' : rawTarget.includes('/') || /\.[a-z0-9]{1,8}(?::\d+)?$/i.test(rawTarget) ? 'file' : 'fact';
    const payload = {
      kind,
      target: rawTarget,
      ...(titleInput.trim() ? { title: titleInput.trim() } : {}),
      ...(summaryInput.trim() ? { summary: summaryInput.trim() } : {}),
      pinned: true,
    };
    try {
      const endpoint = projectId
        ? apiUrl(`/api/projects/${encodeURIComponent(projectId)}/context`)
        : apiUrl(`/api/sessions/${encodeURIComponent(conversationId!)}/context-items`);
      await fetchJson(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      setTargetInput('');
      setTitleInput('');
      setSummaryInput('');
      setAdding(false);
      await onMutate?.();
    } catch {
      setSaveError(copy.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const handlePinToProject = async (item: SessionContextItem) => {
    if (!projectId || busyId) return;
    setBusyId(item.id);
    try {
      await pinContextItemToProject(item, projectId, conversationId);
      await onMutate?.();
    } finally {
      setBusyId(null);
    }
  };

  const handleCurate = async () => {
    if (!conversationId || curating) return;
    setCurating(true);
    try {
      await fetchJson(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/context-items/curate`), {
        method: 'POST',
      });
      await onMutate?.();
    } finally {
      setCurating(false);
    }
  };

  const handleRemove = async (item: SessionContextItem) => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await removeContextItem(item, { projectId, conversationId });
      await onMutate?.();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 px-2">
        <h3 className="text-xs font-medium text-fg-subtle">
          {copy.contextTitle}{items.length ? ` · ${items.length}` : ''}
        </h3>
        <div className="flex items-center gap-1">
          {conversationId ? (
            <button
              type="button"
              disabled={curating}
              onClick={() => void handleCurate()}
              aria-label={copy.curateContext}
              title={copy.curateContext}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
            >
              {curating ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <Sparkles className="size-3" aria-hidden />}
              {curating ? copy.curatingContext : copy.curateContext}
            </button>
          ) : null}
          {canSave ? (
            <button
              type="button"
              onClick={() => { setAdding((open) => !open); setSaveError(null); }}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Plus className="size-3" aria-hidden />
              {copy.addLink}
            </button>
          ) : null}
        </div>
      </div>

      {adding ? (
        <form onSubmit={(event) => void handleAddSubmit(event)} className="mx-1 space-y-2 rounded-lg border border-edge bg-surface-inset p-2.5">
          <input
            type="text"
            value={targetInput}
            onChange={(event) => setTargetInput(event.target.value)}
            placeholder={copy.urlPlaceholder}
            autoFocus
            className="w-full rounded-md border border-edge bg-surface-base px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
          />
          <div className="grid grid-cols-1 gap-1.5">
            <input
              type="text"
              value={titleInput}
              onChange={(event) => setTitleInput(event.target.value)}
              placeholder={copy.titlePlaceholder}
              className="w-full rounded-md border border-edge bg-surface-base px-2.5 py-1 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
            />
            <input
              type="text"
              value={summaryInput}
              onChange={(event) => setSummaryInput(event.target.value)}
              placeholder={copy.summaryPlaceholder}
              className="w-full rounded-md border border-edge bg-surface-base px-2.5 py-1 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
            />
          </div>
          {saveError ? <p className="text-[11px] text-danger">{saveError}</p> : null}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => { setAdding(false); setSaveError(null); }}
              className="rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-surface-hover"
            >
              {copy.cancel}
            </button>
            <button
              type="submit"
              disabled={saving || !targetInput.trim()}
              className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {copy.save}
            </button>
          </div>
        </form>
      ) : null}

      {visibleItems.length > 0 ? (
        <div className="space-y-0.5">
          {visibleItems.map((item) => {
            const visual = resolveContextItemVisual(item);
            const Icon = visual.icon;
            const typeLabel = copy[visual.badgeKey];
            const isPinnedToProject = item.scope === 'project' && Boolean(item.pinned);
            const action = resolveContextItemAction(item, returnTo);
            const canPin = Boolean(projectId && (item.scope !== 'project' || !item.pinned));
            const canRemove = Boolean(
              (item.scope === 'project' && projectId) || (item.scope === 'session' && conversationId),
            );
            const tooltipText = action.kind === 'external'
              ? action.url
              : action.kind === 'file'
                ? item.target
                : item.summary
                  ? `${item.title}\n${item.summary}`
                  : item.title;

            const innerContent = (
              <>
                <span className={contextItemIconBadgeClassName(visual.tone)} aria-hidden>
                  <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">
                  {item.title}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded bg-surface-inset px-1.5 py-0.5 text-[10px] font-medium text-fg-muted group-hover:hidden group-focus-within:hidden">
                  {isPinnedToProject ? <Pin className="size-2.5 shrink-0" aria-hidden /> : null}
                  {typeLabel}
                </span>
              </>
            );

            return (
              <div
                key={`${item.scope}:${item.id}`}
                className="group relative flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-surface-hover"
              >
                {action.kind === 'external' ? (
                  <a
                    href={action.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(event) => handleExternalClick(event, action.url)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    title={tooltipText}
                  >
                    {innerContent}
                  </a>
                ) : action.kind === 'note' || action.kind === 'internal-route' ? (
                  <Link
                    to={action.to}
                    onClick={onNavigate}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    title={tooltipText}
                  >
                    {innerContent}
                  </Link>
                ) : action.kind === 'file' ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (onOpenFile) {
                        onOpenFile(action.target, item);
                      } else {
                        openContextFileInRightWorkspace(action.target, {
                          projectId,
                          conversationId: conversationId ?? undefined,
                          resolveFailedDescription: fileReferenceMessages.resolveFailedDescription,
                        });
                      }
                      onNavigate?.();
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    title={tooltipText}
                  >
                    {innerContent}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (onPreviewItem) {
                        onPreviewItem(item);
                      } else {
                        setLocalPreviewItem(item);
                      }
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    title={tooltipText}
                  >
                    {innerContent}
                  </button>
                )}

                <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex">
                  {action.kind === 'external' ? (
                    <a
                      href={action.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(event) => handleExternalClick(event, action.url)}
                      aria-label={copy.openExternal}
                      title={copy.openExternal}
                      className="rounded p-1 text-fg-muted hover:bg-surface-base hover:text-fg"
                    >
                      <ExternalLink className="size-3" aria-hidden />
                    </a>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => handleCopy(item)}
                    aria-label={copiedId === item.id ? copy.copied : copy.copyTarget}
                    title={copiedId === item.id ? copy.copied : copy.copyTarget}
                    className="rounded p-1 text-fg-muted hover:bg-surface-base hover:text-fg"
                  >
                    {copiedId === item.id ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
                  </button>
                  {canPin ? (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handlePinToProject(item)}
                      aria-label={copy.pinToProject}
                      title={copy.pinToProject}
                      className="rounded p-1 text-fg-muted hover:bg-surface-base hover:text-accent-fg disabled:opacity-40"
                    >
                      <Pin className="size-3" aria-hidden />
                    </button>
                  ) : null}
                  {canRemove ? (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleRemove(item)}
                      aria-label={copy.removeItem}
                      title={copy.removeItem}
                      className="rounded p-1 text-fg-muted hover:bg-surface-base hover:text-danger disabled:opacity-40"
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : showEmptyHint && !adding ? (
        <p className="px-2 py-1 text-xs leading-5 text-fg-muted">{copy.noContextItems}</p>
      ) : null}

      {items.length > maxVisible ? (
        <button
          type="button"
          className="rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onClick={() => setExpanded((cur) => !cur)}
        >
          {expanded ? copy.collapse : `${copy.expand} (${items.length - maxVisible})`}
        </button>
      ) : null}

      {!onPreviewItem ? (
        <ContextItemPreviewDialog
          item={localPreviewItem}
          language={language}
          projectId={projectId}
          conversationId={conversationId}
          onClose={() => setLocalPreviewItem(null)}
          onMutate={onMutate}
        />
      ) : null}
    </div>
  );
}
