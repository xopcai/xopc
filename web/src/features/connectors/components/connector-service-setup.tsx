import { useState } from 'react';

import { OAuthProviderConnect } from '@/features/settings/models-hub/oauth-provider-connect';
import type { ConnectorsSettingsMessages } from '@/i18n/messages';

import { getComposioSetupStatus, type ComposioSetupStatus } from '../connectors-api';
import { ConnectorServiceDialog } from '../connector-service-page';

export function ConnectorServiceSetup({ t, onReady }: {
  t: ConnectorsSettingsMessages;
  onReady: (status: ComposioSetupStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  async function refresh(reportFailure = true) {
    try {
      const status = await getComposioSetupStatus();
      setError(reportFailure && !status.configured);
      if (status.configured) onReady(status);
    } catch {
      setError(true);
    }
  }
  return <section className="rounded-2xl border border-accent/25 bg-accent-soft/50 p-4">
    <h3 className="text-sm font-semibold text-fg">{t.composioSetupTitle}</h3>
    <p className="mb-3 mt-1 text-xs leading-5 text-fg-muted">{t.composioSetupHint}</p>
    <OAuthProviderConnect providerId="xopc-cloud" displayName="XOPC Cloud" connected={false}
      onConnected={() => void refresh()} />
    <button type="button" onClick={() => setOpen(true)} className="mt-3 block text-xs text-accent-fg hover:underline">
      {t.composioSetupByok}
    </button>
    <ConnectorServiceDialog open={open} onOpenChange={value => {
      setOpen(value);
      if (!value) void refresh(false);
    }} hideTrigger onConfigured={() => { setOpen(false); void refresh(); }} />
    {error && <p role="alert" className="mt-2 text-xs text-fg-muted">{t.composioSetupSignInRequired}</p>}
  </section>;
}
