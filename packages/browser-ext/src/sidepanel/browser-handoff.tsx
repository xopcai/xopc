import { useEffect, useState } from 'react';

import { gatewayFetch, readProfile } from './auth';

type ChromeHandoff = { waitId: string; tabId: number; origin: string };

export function BrowserHandoff({ conversationId, gatewayId, deviceId, zh }: {
  conversationId: string;
  gatewayId: string;
  deviceId: string;
  zh: boolean;
}) {
  const [pending, setPending] = useState<ChromeHandoff>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `/api/browser/extension/${encodeURIComponent(conversationId)}`;

  useEffect(() => {
    let current = true;
    const refresh = async () => {
      try {
        const profile = await readProfile();
        if (profile?.gatewayId !== gatewayId || profile.deviceId !== deviceId) return;
        const response = await gatewayFetch(`${path}/assistance`, {}, profile);
        if (!response.ok) return;
        const { payload } = await response.json() as { payload: ChromeHandoff | null };
        if (current) setPending(payload ?? undefined);
      } catch { /* Recheck when the extension reconnects. */ }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 2000);
    return () => { current = false; window.clearInterval(timer); };
  }, [deviceId, gatewayId, path]);

  if (!pending) return null;
  const operate = async (action: 'open' | 'resume') => {
    setBusy(true);
    setError('');
    try {
      const tab = await chrome.tabs.get(pending.tabId);
      if (action === 'open') {
        await chrome.windows.update(tab.windowId, { focused: true });
        await chrome.tabs.update(pending.tabId, { active: true });
      } else {
        const parsedTabUrl = tab.url ? URL.parse(tab.url) : null;
        const expectedUrl = URL.parse(pending.origin);
        const originCompatible = Boolean(
          parsedTabUrl
          && expectedUrl
          && parsedTabUrl.protocol === expectedUrl.protocol
          && parsedTabUrl.port === expectedUrl.port
          && (
            parsedTabUrl.origin === pending.origin
            || parsedTabUrl.hostname.endsWith(`.${expectedUrl.hostname}`)
            || expectedUrl.hostname.endsWith(`.${parsedTabUrl.hostname}`)
          ),
        );
        if (!parsedTabUrl || !originCompatible) {
          throw new Error(zh ? '请在原标签返回原站点后交还。' : 'Return to the original site in the same Chrome tab.');
        }
        const status = await chrome.runtime.sendMessage({ type: 'browser/get-status' });
        if (status?.controlPaused) {
          throw new Error(zh ? '请先使用扩展中的「恢复浏览器控制」。' : 'Resume browser control in the extension first.');
        }
        const profile = await readProfile();
        if (profile?.gatewayId !== gatewayId || profile.deviceId !== deviceId) {
          throw new Error(zh ? '当前 Gateway 已切换。' : 'The active Gateway changed.');
        }
        const response = await gatewayFetch(`${path}/handback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ waitId: pending.waitId, tabId: pending.tabId, origin: parsedTabUrl.origin }),
        }, profile);
        if (!response.ok) {
          const result = await response.json() as { error?: { message?: string } };
          throw new Error(result.error?.message);
        }
        setPending(undefined);
      }
    } catch (cause) {
      setError(cause instanceof Error && cause.message
        ? cause.message : (zh ? 'Chrome 标签已不可用。' : 'The Chrome tab is unavailable.'));
    } finally { setBusy(false); }
  };

  return (
    <section className="notice-banner" role="status">
      <div className="notice-banner-body">
        <strong>{zh ? '需要你操作网页' : 'Your action is needed in Chrome'}</strong>
        <p>{pending.origin}</p>
        {error ? <p role="alert">{error}</p> : null}
      </div>
      <div className="notice-banner-actions">
        <button className="secondary" disabled={busy} onClick={() => void operate('open')}>
          {zh ? '打开原标签' : 'Open original tab'}
        </button>
        <button className="primary" disabled={busy} onClick={() => void operate('resume')}>
          {zh ? '交还给 Agent' : 'Return control to Agent'}
        </button>
      </div>
    </section>
  );
}
