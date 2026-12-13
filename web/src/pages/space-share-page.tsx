import type {
  SpacePublicShareContributeResponse,
  SpacePublicShareViewResponse,
} from '@xopcai/gateway-contract';
import {
  CheckCircle2,
  Clock,
  Eye,
  Inbox,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { PopoverSelect } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

function formatTimestamp(ms: number | null | undefined, zh: boolean): string | null {
  if (!ms || !Number.isFinite(ms)) return null;
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

function summarizeRecordValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value
      .slice(0, 5)
      .map((item) => (typeof item === 'string' || typeof item === 'number' ? String(item) : JSON.stringify(item)))
      .join(', ');
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function SpaceSharePage() {
  const { token } = useParams<{ token: string }>();
  const zh = useLocaleStore((s) => s.language) === 'zh';

  const [view, setView] = useState<SpacePublicShareViewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedCollection, setSelectedCollection] = useState<string>('');

  const [guestName, setGuestName] = useState('');
  const [itemTitle, setItemTitle] = useState('');
  const [itemNotes, setItemNotes] = useState('');
  const [itemUrl, setItemUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const loadShare = useCallback(async (isRefresh = false) => {
    if (!token) {
      setError(zh ? '无效的分享链接' : 'Invalid share link');
      setLoading(false);
      return;
    }
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const response = await fetch(apiUrl(`/api/public/space-shares/${encodeURIComponent(token)}`), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const payload = (await response.json().catch(() => ({}))) as SpacePublicShareViewResponse & { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || (zh ? `分享链接不可用 (${response.status})` : `Share unavailable (${response.status})`));
      }
      setView(payload);
      setSelectedCollection((prev) => {
        if (prev && payload.collections.some((c) => c.name === prev)) return prev;
        return payload.collections[0]?.name ?? '';
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token, zh]);

  useEffect(() => {
    void loadShare(false);
  }, [loadShare]);

  const activeCollection = useMemo(() => {
    if (!view) return null;
    return view.collections.find((c) => c.name === selectedCollection) ?? view.collections[0] ?? null;
  }, [selectedCollection, view]);

  const collectionOptions = useMemo(
    () => (view?.collections ?? []).map((c) => ({ value: c.name, label: `${c.name} (${c.records.length})` })),
    [view],
  );

  async function handleContribute(event: FormEvent) {
    event.preventDefault();
    if (!token || !activeCollection || submitting) return;
    const trimmedGuest = guestName.trim();
    const trimmedTitle = itemTitle.trim();
    if (!trimmedGuest || !trimmedTitle) {
      setSubmitResult({
        tone: 'err',
        text: zh ? '请填写你的称呼与条目名称' : 'Please enter your name and item title',
      });
      return;
    }
    setSubmitting(true);
    setSubmitResult(null);
    try {
      const data: Record<string, string> = { title: trimmedTitle };
      if (itemNotes.trim()) data.notes = itemNotes.trim();
      if (itemUrl.trim()) data.url = itemUrl.trim();
      const response = await fetch(apiUrl(`/api/public/space-shares/${encodeURIComponent(token)}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          collection: activeCollection.name,
          guestName: trimmedGuest,
          data,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as SpacePublicShareContributeResponse & { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || (zh ? `提交失败 (${response.status})` : `Submission failed (${response.status})`));
      }
      setItemTitle('');
      setItemNotes('');
      setItemUrl('');
      if (payload.reviewState === 'pending') {
        setSubmitResult({
          tone: 'ok',
          text: zh
            ? '已提交，等待空间主人审核通过后展示'
            : 'Submitted — waiting for the Space owner to approve it',
        });
      } else {
        setSubmitResult({
          tone: 'ok',
          text: zh ? '已提交并同步到空间列表' : 'Submitted and added to the live Space',
        });
        await loadShare(true);
      }
    } catch (cause) {
      setSubmitResult({
        tone: 'err',
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-surface-base text-fg">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8 sm:px-6">
        {loading ? (
          <div className="space-y-4" aria-busy>
            <Skeleton className="h-8 w-56 rounded-lg" />
            <Skeleton className="h-4 w-80 max-w-full rounded-md" />
            <div className="grid gap-3 sm:grid-cols-2">
              <Skeleton className="h-28 rounded-xl" />
              <Skeleton className="h-28 rounded-xl" />
              <Skeleton className="h-28 rounded-xl" />
              <Skeleton className="h-28 rounded-xl" />
            </div>
          </div>
        ) : error || !view ? (
          <div className="rounded-2xl border border-edge bg-surface-card p-6 text-center">
            <p className="text-base font-semibold text-fg">
              {zh ? '无法打开分享空间' : 'Shared Space unavailable'}
            </p>
            <p className="mt-2 text-sm text-fg-muted">
              {error ?? (zh ? '该链接可能已过期或已被撤销。' : 'This link may have expired or been revoked.')}
            </p>
          </div>
        ) : (
          <>
            <header className="flex flex-wrap items-start justify-between gap-4 border-b border-edge-subtle pb-5">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-xl font-semibold tracking-tight text-fg">{view.title}</h1>
                  <span className="inline-flex items-center gap-1 rounded-full border border-edge-subtle bg-surface-inset px-2.5 py-0.5 text-xs font-medium text-fg-muted">
                    {view.mode === 'scoped_contribute' ? (
                      <>
                        <Inbox className="size-3.5 text-accent-fg" aria-hidden />
                        {zh ? '受控协同' : 'Scoped contribute'}
                      </>
                    ) : (
                      <>
                        <Eye className="size-3.5 text-fg-muted" aria-hidden />
                        {zh ? '实时只读' : 'Read-only live'}
                      </>
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-fg-muted">
                  <span className="inline-flex items-center gap-1">
                    <ShieldCheck className="size-3.5" aria-hidden />
                    {zh ? '仅展示主人授权的脱敏字段' : 'Only owner-approved redacted fields are shown'}
                  </span>
                  {view.expiresAtMs ? (
                    <span className="inline-flex items-center gap-1">
                      <Clock className="size-3.5" aria-hidden />
                      {zh ? '有效期至' : 'Expires'} {formatTimestamp(view.expiresAtMs, zh)}
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center gap-2">
                {collectionOptions.length > 1 ? (
                  <div className="w-44">
                    <PopoverSelect
                      value={selectedCollection}
                      onChange={setSelectedCollection}
                      options={collectionOptions}
                      placeholder={zh ? '选择集合' : 'Select collection'}
                      ariaLabel={zh ? '选择数据集合' : 'Select collection'}
                    />
                  </div>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  className="h-8 px-3 text-xs"
                  disabled={refreshing}
                  onClick={() => void loadShare(true)}
                >
                  <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  {zh ? '刷新' : 'Refresh'}
                </Button>
              </div>
            </header>

            {view.mode === 'scoped_contribute' && activeCollection ? (
              <section className="rounded-2xl border border-edge bg-surface-card p-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-fg">
                    <Plus className="size-4 text-accent-fg" aria-hidden />
                    <span>
                      {zh
                        ? `向「${activeCollection.name}」提交条目`
                        : `Contribute to "${activeCollection.name}"`}
                    </span>
                  </div>
                  <span className="text-xs text-fg-muted">
                    {view.contributeMode === 'pending'
                      ? (zh ? '提交后进入主人待审收件箱' : 'Enters owner pending inbox')
                      : (zh ? '提交后直接加入列表' : 'Added immediately')}
                  </span>
                </div>

                <form onSubmit={(e) => void handleContribute(e)} className="mt-4 grid gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-xs text-fg-muted">
                    <span>{zh ? '你的称呼 *' : 'Your name *'}</span>
                    <input
                      type="text"
                      required
                      maxLength={60}
                      value={guestName}
                      onChange={(e) => setGuestName(e.target.value)}
                      placeholder={zh ? '例如：Alice' : 'e.g. Alice'}
                      className="h-9 rounded-lg border border-edge bg-surface-base px-3 text-sm text-fg outline-none focus:border-accent"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-fg-muted">
                    <span>{zh ? '标题 / 名称 *' : 'Title / item *'}</span>
                    <input
                      type="text"
                      required
                      maxLength={200}
                      value={itemTitle}
                      onChange={(e) => setItemTitle(e.target.value)}
                      placeholder={zh ? '输入你想补充的条目' : 'Enter an item to add'}
                      className="h-9 rounded-lg border border-edge bg-surface-base px-3 text-sm text-fg outline-none focus:border-accent"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-fg-muted sm:col-span-2">
                    <span>{zh ? '备注（可选）' : 'Notes (optional)'}</span>
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={itemNotes}
                      onChange={(e) => setItemNotes(e.target.value)}
                      placeholder={zh ? '补充背景说明、建议或细节…' : 'Add details, context, or recommendations...'}
                      className="rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg outline-none focus:border-accent"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-fg-muted sm:col-span-2">
                    <span>{zh ? '相关链接（可选）' : 'Link (optional)'}</span>
                    <input
                      type="url"
                      maxLength={1000}
                      value={itemUrl}
                      onChange={(e) => setItemUrl(e.target.value)}
                      placeholder="https://..."
                      className="h-9 rounded-lg border border-edge bg-surface-base px-3 text-sm text-fg outline-none focus:border-accent"
                    />
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
                    {submitResult ? (
                      <div
                        className={`inline-flex items-center gap-1.5 text-xs ${
                          submitResult.tone === 'ok' ? 'text-accent-fg' : 'text-danger-fg'
                        }`}
                      >
                        {submitResult.tone === 'ok' ? <CheckCircle2 className="size-3.5" /> : null}
                        <span>{submitResult.text}</span>
                      </div>
                    ) : <span />}

                    <Button type="submit" variant="primary" className="h-9 px-4 text-xs" disabled={submitting}>
                      {submitting ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                      <span>{zh ? '提交' : 'Submit'}</span>
                    </Button>
                  </div>
                </form>
              </section>
            ) : null}

            <section className="space-y-3">
              <div className="flex items-center justify-between text-xs text-fg-muted">
                <span className="font-medium text-fg">
                  {activeCollection
                    ? `${activeCollection.name} · ${activeCollection.records.length}`
                    : (zh ? '暂无共享集合' : 'No shared collections')}
                </span>
              </div>

              {!activeCollection || activeCollection.records.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-edge bg-surface-card/60 px-6 py-10 text-center text-sm text-fg-muted">
                  {zh ? '当前集合还没有已公开的条目。' : 'No published items in this collection yet.'}
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {activeCollection.records.map((record) => {
                    const entries = Object.entries(record.data);
                    const heading =
                      (typeof record.data.title === 'string' && record.data.title) ||
                      (typeof record.data.name === 'string' && record.data.name) ||
                      record.recordId;
                    const rest = entries.filter(([k]) => k !== 'title' && k !== 'name');
                    return (
                      <article
                        key={record.recordId}
                        className="flex flex-col gap-2 rounded-2xl border border-edge-subtle bg-surface-card p-4"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <h2 className="line-clamp-2 text-sm font-semibold text-fg">{heading}</h2>
                          <span className="shrink-0 text-[11px] text-fg-subtle">
                            {formatTimestamp(record.updatedAtMs, zh)}
                          </span>
                        </div>
                        {rest.length > 0 ? (
                          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                            {rest.slice(0, 8).map(([key, val]) => (
                              <div key={key} className="contents">
                                <dt className="truncate font-medium text-fg-muted">{key}</dt>
                                <dd className="break-words text-fg">{summarizeRecordValue(val)}</dd>
                              </div>
                            ))}
                          </dl>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
