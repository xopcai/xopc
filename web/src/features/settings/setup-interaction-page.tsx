import * as Dialog from '@radix-ui/react-dialog';
import { ExternalLink, LockKeyhole, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

type Setup = {
  id: string;
  conversationId: string;
  revision: number;
  stale?: boolean;
  state: string;
  source?: string;
  resumeObjective?: string;
  summary?: string;
  settingsPath?: string;
  endpoints?: Array<{ endpointId: string; displayName: string }>;
};

const MANAGED_SCENE_REDIRECTS: Record<string, (conversationId: string) => string> = {
  models: (conversationId) => (
    conversationId
      ? `/settings/capabilities/models?returnTo=${encodeURIComponent(`/chat/${encodeURIComponent(conversationId)}`)}`
      : '/settings/capabilities/models'
  ),
  web_search: () => '/settings/capabilities/search',
  voice: (conversationId) => (
    conversationId
      ? `/settings/capabilities/models?configure=speech&returnTo=${encodeURIComponent(`/chat/${encodeURIComponent(conversationId)}`)}`
      : '/settings/capabilities/models?configure=speech'
  ),
  channels: () => '/capabilities/channels',
  computer: () => '/settings/computer-use',
};

/**
 * Redirects managed setup scenes directly to their full configuration pages
 * (supporting QR pairing, OAuth, all providers, and OS permission diagnostics),
 * while keeping the bounded Chrome-extension verification modal for `browser`.
 */
export function SetupInteractionPage() {
  const { scene, setupId } = useParams();
  const [params] = useSearchParams();
  const conversationId = params.get('conversationId') ?? '';
  const zh = useLocaleStore(state => state.language) === 'zh';
  const navigate = useNavigate();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const returning = useRef(false);

  useEffect(() => {
    returning.current = false;
    setSelected('');
    setError('');
  }, [scene, setupId, conversationId]);

  const managedRedirect = scene ? MANAGED_SCENE_REDIRECTS[scene] : undefined;
  const isBrowserScene = scene === 'browser';
  const valid = isBrowserScene && Boolean(setupId && conversationId);
  const endpointUrl = apiUrl('/api/browser/setup');

  const request = async (action: string, extra: Record<string, unknown> = {}) =>
    (await fetchJson<{ payload: Setup }>(endpointUrl, {
      method: 'POST',
      body: JSON.stringify({ conversationId, setupId, action, ...extra }),
    })).payload;

  const { data, error: loadError } = useSWR(
    valid ? ['setup-interaction', scene, setupId, conversationId] : null,
    () => request('get'),
    { refreshInterval: 2000 },
  );

  if (managedRedirect) {
    return <Navigate to={managedRedirect(conversationId)} replace />;
  }

  const current = (value: Setup) =>
    value.id === setupId
    && value.conversationId === conversationId
    && !value.stale
    && !['cancelled', 'completed'].includes(value.state);

  const close = () => {
    if (!busy && !returning.current) {
      navigate(`/chat/${encodeURIComponent(conversationId)}`, { replace: true });
    }
  };

  const resume = async (selection = '') => {
    if (returning.current) return;
    returning.current = true;
    setBusy(true);
    setError('');
    try {
      const fresh = await request('recheck');
      if (!current(fresh)) throw new Error('changed');
      if (!fresh.endpoints?.some(endpoint => endpoint.endpointId === selection)) {
        throw new Error('not-connected');
      }
      const approval = zh
        ? '允许仅在独立测试页进行读取、点击和示例输入的有界验收，完成后关闭并确认释放，不操作业务网页。'
        : 'I authorize bounded read, click and sample input on the isolated test page only; close and confirm release afterwards. Do not operate business pages.';
      const draft = zh
        ? `人工配置步骤已完成。${approval}请先重新检查并验证本对话 Browser Use 的配置进度，继续此前已授权的流程。${selection ? `本次选择：${selection}。` : ''}不要扩大设备、权限或任务范围；取消或过期的授权不能恢复。`
        : `The manual setup step is complete. ${approval} Recheck and verify this conversation’s Browser Use setup before continuing the previously authorized flow.${selection ? ` Selected target: ${selection}.` : ''} Do not widen device, permission or task scope, or revive cancelled or expired grants.`;
      const query = new URLSearchParams({ draft, autoSend: '1' });
      navigate(`/chat/${encodeURIComponent(conversationId)}?${query}`, { replace: true });
    } catch {
      returning.current = false;
      setError(zh ? '尚未检测到有效配置，或原请求已变更。请检查后重试。' : 'The setup is not ready or the original request changed. Check and try again.');
    } finally {
      setBusy(false);
    }
  };

  const active = data && current(data);
  const fullSettingsPath = data?.settingsPath || '/settings/agent-browser';

  return (
    <main className="h-full bg-surface-base">
      <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-scrim" />
          <Dialog.Content
            onOpenAutoFocus={event => { event.preventDefault(); titleRef.current?.focus(); }}
            className="fixed inset-x-0 bottom-0 z-[70] flex h-[min(36rem,calc(100dvh-1rem))] flex-col overflow-hidden rounded-t-3xl border border-edge bg-surface-overlay text-fg sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-[30rem] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl"
          >
            <header className="relative shrink-0 px-6 pb-5 pt-8 text-center">
              <Button variant="ghost" className="absolute right-2 top-2 size-11 p-0" disabled={busy} aria-label={zh ? '暂时关闭' : 'Close for now'} onClick={close}>
                <X className="size-4" aria-hidden />
              </Button>
              <LockKeyhole className="mx-auto mb-4 size-6 text-accent-fg" aria-hidden />
              <Dialog.Title ref={titleRef} tabIndex={-1} className="text-xl font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                {zh ? '完成浏览器连接' : 'Finish browser connection'}
              </Dialog.Title>
              <Dialog.Description className="mt-3 text-sm text-fg-muted">
                {zh ? '只完成需要你操作的一步，密钥不会进入对话。' : 'Complete only the step that needs you. Secrets never enter the conversation.'}
              </Dialog.Description>
            </header>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-5">
              {!data && !loadError && valid ? (
                <Skeleton className="h-32 w-full rounded-xl" />
              ) : !active ? (
                <p role="alert" className="text-sm text-fg-muted">
                  {zh ? '此配置请求已失效或无法读取，请返回原对话重新检查。' : 'This setup is no longer valid or could not be loaded. Return to the original chat to recheck.'}
                </p>
              ) : (
                <>
                  <p className="text-sm leading-relaxed text-fg-muted">
                    {zh ? '在 Gateway 所在电脑的 Chrome 加载已准备的扩展，并接受你同意的原生权限。随后选择这个 Chrome，系统会在独立测试页验证读取、点击和输入，再释放控制。' : 'Load the prepared extension in Chrome on the Gateway computer and accept the native permissions you agree to. Select that Chrome to verify read, click and fill on an isolated test page, then release control.'}
                  </p>
                  <label className="block space-y-2 text-sm">
                    <span>{zh ? '用于验收的 Chrome' : 'Chrome to verify'}</span>
                    <Select aria-label={zh ? '用于验收的 Chrome' : 'Chrome to verify'} value={selected} onChange={event => setSelected(event.target.value)}>
                      <SelectOption value="">{zh ? '选择 Chrome' : 'Choose Chrome'}</SelectOption>
                      {data.endpoints?.map(endpoint => (
                        <SelectOption key={endpoint.endpointId} value={endpoint.endpointId}>{endpoint.displayName}</SelectOption>
                      ))}
                    </Select>
                  </label>
                </>
              )}

              {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
            </div>

            <footer className="shrink-0 space-y-2 border-t border-edge p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
              {active ? (
                <Button variant="primary" className="min-h-12 w-full" disabled={busy || !selected} onClick={() => { void resume(selected); }}>
                  {zh ? '核对并开始安全验收' : 'Recheck and start safe test'}
                </Button>
              ) : null}
              <Button asChild variant="secondary" className="min-h-11 w-full">
                <Link to={fullSettingsPath}>
                  <ExternalLink className="size-4" aria-hidden />
                  {zh ? '前往完整设置页' : 'Open full settings page'}
                </Link>
              </Button>
              <Button variant="ghost" className="min-h-11 w-full" disabled={busy} onClick={close}>
                {zh ? '返回原对话' : 'Return to original chat'}
              </Button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
