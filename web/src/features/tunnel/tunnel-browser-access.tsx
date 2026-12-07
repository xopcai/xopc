import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { CopyTextRow } from '@/components/ui/copy-text-row';
import type { TunnelSettingsMessages } from '@/i18n/messages';
import { createTunnelBrowserCode, revokeTunnelBrowsers } from './tunnel-api';

export function TunnelBrowserAccess({ t, connected, copyLabels, inline = false }: {
  t: TunnelSettingsMessages;
  connected: boolean;
  copyLabels: React.ComponentProps<typeof CopyTextRow>['labels'];
  inline?: boolean;
}) {
  const [invitation, setInvitation] = useState<{ code: string; expiresAt: number }>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();

  useEffect(() => {
    if (!invitation) return;
    const timer = window.setTimeout(() => setInvitation(undefined), Math.max(0, invitation.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [invitation]);

  async function run(action: 'create' | 'revoke') {
    setBusy(true);
    setFeedback(undefined);
    setInvitation(undefined);
    try {
      if (action === 'create') setInvitation(await createTunnelBrowserCode());
      else {
        await revokeTunnelBrowsers();
        setFeedback({ text: t.browserRevoked });
      }
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : t.browserActionFailed, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={inline ? 'space-y-2' : 'space-y-3 rounded-xl border border-edge bg-surface-panel p-4'}>
      <div>
        {!inline ? <h2 className="text-sm font-semibold text-fg">{t.browserAccessTitle}</h2> : null}
        <p className="mt-1 text-sm text-fg-muted">{t.browserAccessHint}</p>
      </div>
      {connected && invitation ? <CopyTextRow label={t.browserCodeLabel} text={invitation.code} labels={copyLabels} /> : null}
      {feedback ? <p className="text-sm text-fg-muted" role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={busy || !connected} onClick={() => void run('create')}>{t.browserCodeCreate}</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => void run('revoke')}>{t.browserRevoke}</Button>
      </div>
    </section>
  );
}
