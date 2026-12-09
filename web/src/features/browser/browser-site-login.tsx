import { useEffect, useRef, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import type { BrowserSiteLoginRequest, EmbeddedBrowserAPI } from '../../../../electron/ipc/electron-api-contract';

type LoginOperation = NonNullable<EmbeddedBrowserAPI['siteLogin']>;

export function BrowserSiteLogin({ tabId, origin, send, zh }: { tabId: string; origin: string; send: LoginOperation; zh: boolean }) {
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error?: boolean; text: string }>();
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let active = true;
    void send({ tabId, origin, action: 'status' }).then(result => {
      if (!active) return;
      if (result.ok) setSaved(Boolean(result.saved));
      else setNotice({ error: true, text: result.error ?? '' });
    }).catch(() => {});
    return () => { active = false; form.current?.reset(); };
  }, [origin, send, tabId]);

  const run = async (request: BrowserSiteLoginRequest) => {
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await send(request);
      if (result.saved !== undefined) setSaved(result.saved);
      if (!result.ok) throw new Error(result.error);
      const text = request.action === 'fill' ? (zh ? '已填写，请在网页上检查并继续登录。' : 'Filled. Review the page and continue signing in.')
        : request.action === 'forget' ? (zh ? '已移除保存的凭据。' : 'Removed the saved login.')
          : (zh ? '已保存到此设备。' : 'Saved on this device.');
      setNotice({ text });
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error && error.message ? error.message : zh ? '操作未完成。' : 'Unable to complete the operation.' });
    } finally {
      setBusy(false);
    }
  };

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const username = String(fields.get('username') ?? '');
    const password = String(fields.get('password') ?? '');
    event.currentTarget.reset();
    if (username && password) void run({ tabId, origin, action: 'save', username, password });
  };
  const field = 'min-w-0 flex-1 rounded-md border border-edge bg-surface-base px-2 py-1.5 text-xs text-fg';
  return <section className="space-y-2 border-b border-edge bg-surface-inset px-3 py-2" aria-label={zh ? '网站登录凭据' : 'Site login'}>
    <p className="truncate text-xs text-fg-muted" title={origin}>{origin}</p>
    <form ref={form} onSubmit={save} className="flex flex-wrap gap-2">
      <input className={field} name="username" aria-label={zh ? '用户名' : 'Username'} autoComplete="off" required maxLength={512} />
      <input className={field} name="password" aria-label={zh ? '密码' : 'Password'} autoComplete="off" type="password" required maxLength={4096} />
      <Button className="h-8 px-2 text-xs" variant="secondary" type="submit" disabled={busy}>{zh ? '保存到此设备' : 'Save on this device'}</Button>
    </form>
    {saved ? <div className="flex flex-wrap gap-2">
      <Button className="h-8 px-2 text-xs" type="button" disabled={busy} onClick={() => void run({ tabId, origin, action: 'fill' })}>
        {zh ? '填写到当前网页' : 'Fill in this page'}
      </Button>
      <Button className="h-8 px-2 text-xs" variant="secondary" type="button" disabled={busy} onClick={() => void run({ tabId, origin, action: 'forget' })}>
        {zh ? '移除保存的凭据' : 'Remove saved login'}
      </Button>
    </div> : null}
    {notice ? <p role={notice.error ? 'alert' : 'status'} className="text-xs text-fg-muted">{notice.text}</p> : null}
  </section>;
}
