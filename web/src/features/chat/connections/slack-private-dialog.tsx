import * as Dialog from '@radix-ui/react-dialog';
import { ExternalLink, Search, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { PopoverSelect } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';

const base = '/api/connectors/managed/slack-private';
const options = { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error' } as const;
type Account = { connectionId: string; epoch: number; label: string; teamId: string; userId: string; access: 'scope' | 'ready' | 'restricted' };
type Page = { items: { author: string; postedAt: string; text: string; permalink: string }[]; hasMore: boolean };
type Action = 'authorize' | 'confirm' | 'render';
type ResponseData = Partial<Page> & { error?: string; accounts?: Account[]; url?: string; attemptId?: string; status?: string };

export async function slackPrivateAvailable(conversationId: string) {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) || navigator.serviceWorker?.controller) return false;
  try {
    const r = await fetch(base + '/available', { ...options, headers: { 'X-XOPC-Conversation': conversationId } });
    return r.ok && (await r.json()).enabled === true;
  } catch { return false; }
}

export function SlackPrivateDialog({ conversationId, zh, onClose }: {
  conversationId: string; zh: boolean; onClose: () => void;
}) {
  const frameId = useId();
  const [navigation, setNavigation] = useState(0);
  const frame = frameId + '-' + navigation;
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [id, setId] = useState('');
  const account = accounts.find(a => a.connectionId === id);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState<{ id: string; url: string; confirm: boolean }>();
  const request = useRef<AbortController | null>(null);
  const gesture = useRef<{ nonce: string; action: Action; timer: number } | null>(null);
  const clear = useCallback(() => {
    request.current?.abort();
    if (gesture.current) window.clearTimeout(gesture.current.timer);
    gesture.current = null;
    setBusy(false);
    setQuery('');
    setPage(undefined);
    setError('');
  }, []);
  const run = useCallback(async (payload: Record<string, unknown>) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setPage(undefined);
    try {
      if (navigator.serviceWorker?.controller) throw new Error();
      const response = await fetch(base + '/request', { ...options,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId, ...payload }) });
      if (!response.headers.get('cache-control')?.includes('no-store')) throw new Error();
      const data: ResponseData = await response.json();
      if (controller.signal.aborted || document.hidden) return;
      if (!response.ok) {
        setError(data.error ?? 'failed');
        if (data.error === 'attempt_expired' || data.error === 'reauth_required') setAttempt(undefined);
      } else if (data.accounts) {
        const rows = data.accounts;
        setAccounts(rows);
        setId(current => rows.some(row => row.connectionId === current) ? current : rows.length === 1 ? rows[0].connectionId : '');
        setAttempt(undefined);
      } else if (data.url && data.attemptId) {
        setAttempt({ id: data.attemptId, url: data.url, confirm: false });
      } else if (data.status === 'confirm') {
        setAttempt(current => current && { ...current, confirm: true });
      } else if (data.status === 'pending') setError('pending');
      else if (data.items && data.items.every(item => /^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/C[A-Z0-9]+\/p\d+$/.test(item.permalink))) {
        setPage({ items: data.items, hasMore: !!data.hasMore });
      } else throw new Error();
    } catch {
      if (!controller.signal.aborted) setError('failed');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [conversationId]);
  useEffect(() => {
    void run({ action: 'accounts' });
    const hide = () => { if (document.hidden) clear(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', clear);
    navigator.serviceWorker?.addEventListener('controllerchange', clear);
    return () => {
      clear();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', clear);
      navigator.serviceWorker?.removeEventListener('controllerchange', clear);
    };
  }, [run, clear]);
  useEffect(() => {
    if (!query && !page) return;
    const timeout = window.setTimeout(clear, 60000);
    return () => window.clearTimeout(timeout);
  }, [page, query, clear]);
  useEffect(() => {
    if (!page || !account) return;
    const lifecycle = new AbortController();
    // Only revalidate the account, never reissue the search.
    const timer = window.setInterval(async () => {
      try {
        const r = await fetch(base + '/request', { ...options, signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(4000)]),
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId, action: 'accounts' }) });
        const data: ResponseData = await r.json();
        if (r.ok && data.accounts?.some(a => a.connectionId === id && a.epoch === account.epoch && a.access === 'ready')) return;
      } catch { /* Fail closed when the account cannot be verified. */ }
      if (!lifecycle.signal.aborted) clear();
    }, 10000);
    return () => { lifecycle.abort(); window.clearInterval(timer); };
  }, [page, account, id, conversationId, clear]);

  const t = (cn: string, en: string) => zh ? cn : en;
  const errors: Record<string, string> = {
    scope_required: t('请重新授予公开频道搜索权限。', 'Grant public channel search again.'),
    distribution_restricted: t('此工作区尚未开放搜索。', 'Search is unavailable for this workspace.'),
    policy_denied: t('当前浏览器或会话未获授权。', 'This browser or conversation is not authorized.'),
    rate_limited: t('Slack 请求过多，请稍后再试。', 'Slack rate limit reached. Try again later.'),
    pending: t('正在等待 Slack 授权。', 'Waiting for Slack authorization.'),
    reauth_required: t('请检查 Slack 账号并重新连接。', 'Check your Slack account and reconnect.'),
    revision_changed: t('账号权限已变化，请重新打开。', 'Account permissions changed. Reopen this dialog.'),
    gesture_required: t('未验证本次点击，请在支持的浏览器中重试。', 'Click could not be verified. Retry in a supported browser.'),
  };
  const action: Action = account?.access === 'ready' ? 'render' : attempt?.confirm ? 'confirm' : 'authorize';
  const binding = { connectionId: id, epoch: account?.epoch };
  const button = 'rounded-lg bg-accent px-3 py-2 text-sm text-on-accent disabled:opacity-50';
  const finishGesture = () => {
    const pending = gesture.current;
    if (!pending) return;
    gesture.current = null;
    window.clearTimeout(pending.timer);
    // Chrome can omit Sec-Fetch-User when reusing a previously navigated frame.
    setNavigation(n => n + 1);
    void run({ ...binding, action: pending.action, nonce: pending.nonce,
      ...(pending.action === 'confirm' ? { attemptId: attempt?.id } : pending.action === 'render' ? { query } : {}) });
  };
  return <Dialog.Root open onOpenChange={open => { if (!open) { clear(); onClose(); } }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
      <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[min(680px,90dvh)] w-[min(640px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-hidden rounded-2xl border border-edge bg-surface-panel p-5 text-fg">
        <header>
          <Dialog.Close className="float-right rounded-md p-1 hover:bg-surface-hover" aria-label={t('关闭', 'Close')}><X size={18} /></Dialog.Close>
          <Dialog.Title className="flex items-center gap-2 font-semibold"><Search size={17} />{t('搜索 Slack 公开频道', 'Search public Slack channels')}</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-fg-muted">{t('结果仅在这里显示，切换标签页或 60 秒后清空。', 'Results stay here and clear after 60 seconds or when you switch tabs.')}</Dialog.Description>
        </header>
        {accounts.length > 0 && <PopoverSelect value={id} disabled={busy} allowEmpty={false}
          ariaLabel={t('Slack 账号', 'Slack account')} placeholder={t('选择 Slack 账号', 'Choose a Slack account')}
          options={accounts.map(a => ({ value: a.connectionId, label: [a.label, a.teamId, a.userId].join(' · ') }))}
          onChange={value => { clear(); setAttempt(undefined); setId(value); }} />}
        {/* A native form navigation carries user activation. The query is sent only in the separate no-store request. */}
        <iframe key={frame} name={frame} hidden title="Slack interaction" onLoad={finishGesture} />
        {account?.access === 'restricted' ? <p>{errors.distribution_restricted}</p> : account && <>
          {account.access === 'scope' && <p className="text-sm">{t('需要读取公开频道搜索结果的权限。确认后将更新此连接，已有 MCP 授权需重新确认。', 'Public search permission is required. Updating this connection requires renewed MCP consent.')}</p>}
          {attempt && !attempt.confirm ? <div className="flex items-center gap-4">
            <a href={attempt.url} target="_blank" rel="noreferrer noopener" className="text-accent">{t('前往 Slack 授权', 'Authorize in Slack')}</a>
            <button className={button} disabled={busy} onClick={() => void run({ ...binding, action: 'check', attemptId: attempt.id })}>{t('检查授权', 'Check authorization')}</button>
          </div> : <form className="flex gap-2" method="post" action={base + '/gesture'} target={frame}
            onSubmit={event => {
              if (busy || gesture.current || document.hidden || !event.nativeEvent.isTrusted) { event.preventDefault(); return; }
              const nonce = crypto.randomUUID();
              (event.currentTarget.elements.namedItem('nonce') as HTMLInputElement).value = nonce;
              gesture.current = { nonce, action, timer: window.setTimeout(() => { clear(); setError('gesture_required'); }, 5000) };
              setPage(undefined);
              setBusy(true);
            }}>
            <input type="hidden" name="nonce" />
            <input type="hidden" name="action" value={action} />
            <input type="hidden" name="conversationId" value={conversationId} />
            <input type="hidden" name="connectionId" value={id} />
            <input type="hidden" name="epoch" value={account.epoch} />
            {action === 'render' && <input className="min-w-0 flex-1 rounded-lg border border-edge bg-surface-panel px-3 text-sm" value={query}
              aria-label={t('搜索关键词', 'Search terms')} placeholder={t('输入关键词', 'Enter keywords')} maxLength={500}
              autoComplete="off" spellCheck={false} disabled={busy} onChange={event => { setQuery(event.target.value); setPage(undefined); }} />}
            <button type="submit" disabled={busy || (action === 'render' && !query.trim())} className={button}>
              {action === 'render' ? page ? t('重新查询', 'Search again') : t('搜索', 'Search') : action === 'confirm' ? t('确认更新此账号', 'Confirm account update') : t('申请搜索权限', 'Request search access')}
            </button>
          </form>}
        </>}
        <section className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm" aria-live="polite">
          {busy && <><Skeleton className="h-14 w-full" /><Skeleton className="h-20 w-full" /></>}
          {error && <p role="alert">{errors[error] ?? t('操作未完成，请重新打开后再试。', 'Could not complete this action. Reopen and try again.')}</p>}
          {!busy && !error && !accounts.length && <p>{t('请先在聊天中连接 Slack 账号。', 'Connect Slack in chat first.')}</p>}
          {page && !page.items.length && <p>{t('未找到匹配的消息。', 'No matching messages.')}</p>}
          {page?.items.map((item, index) => <article key={index} className="border-b border-edge pb-3">
            <div className="flex items-center gap-2 text-xs text-fg-muted">
              <strong className="truncate text-fg">{item.author}</strong>
              <time dateTime={item.postedAt}>{new Date(item.postedAt).toLocaleString()}</time>
              <a href={item.permalink} target="_blank" rel="noreferrer noopener" className="ml-auto inline-flex items-center gap-1 text-accent">Slack <ExternalLink size={12} /></a>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words" dir="auto">{item.text}</p>
          </article>)}
          {page?.hasMore && <p>{t('仅显示第一页，请缩小搜索范围。', 'Showing the first page. Narrow your search for more specific results.')}</p>}
        </section>
        <footer className="flex justify-end"><button className="rounded-lg px-3 py-2 text-sm hover:bg-surface-hover" onClick={clear}>{t('清空', 'Clear')}</button></footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
