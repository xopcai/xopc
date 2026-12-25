import { ChevronRight, ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import {
  fetchTunnelStatus,
  TUNNEL_CONSOLE_REGISTRATION_KEY_URL,
  tunnelRecoveryProofRejected,
  tunnelRegistrationKeyRejected,
} from '@/features/remote-access/tunnel-api';
import { openExternalHttpLink } from '@/lib/app-link';
import {
  runEnableCloudRoute,
  type CloudRouteError,
  type CloudRoutePhase,
} from './cloud-route-starter';

/** Compact presentation of the existing tunnel services for the pairing wizard. */
export function DevicePairingRouteSetup({ onEnabled, hideHint = false }: { onEnabled?: () => void; hideHint?: boolean } = {}) {
  const language = useLocaleStore(s => s.language);
  const m = messages(language);
  const f = m.endpointToolsSettings.deviceAccess.flow;
  const t = m.tunnelSettings;
  const { data, error: statusError, mutate } = useSWR('tunnel-status', fetchTunnelStatus, { refreshInterval: 1500 });
  const [consent, setConsent] = useState(false);
  const [showConsent, setShowConsent] = useState(false);
  const [autoStart, setAutoStart] = useState(true);
  const [phase, setPhase] = useState<CloudRoutePhase>('idle');
  const [error, setError] = useState<CloudRouteError>(null);
  const [errorDetail, setErrorDetail] = useState('');
  const [authorizationUrl, setAuthorizationUrl] = useState('');
  const alive = useRef(true);
  const notifiedConnected = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (data?.state === 'connected') {
      setError(null);
      setErrorDetail('');
      if (!notifiedConnected.current) {
        notifiedConnected.current = true;
        onEnabled?.();
      }
    } else {
      notifiedConnected.current = false;
    }
  }, [data?.state, onEnabled]);
  const registrationRejected = error ? error === 'registration-rejected'
    : data?.state === 'error' && tunnelRegistrationKeyRejected(new Error(data.lastError ?? ''));
  const recoveryRejected = error ? error === 'recovery-rejected'
    : data?.state === 'error' && tunnelRecoveryProofRejected(new Error(data.lastError ?? ''));
  const enable = async () => {
    if (!data) return;
    if (data.consentRequired && !consent) { setShowConsent(true); return; }
    setError(null);
    setErrorDetail('');
    const result = await runEnableCloudRoute({
      data,
      autoStart,
      registrationRejected,
      recoveryRejected,
      isAlive: () => alive.current,
      onPhaseChange: setPhase,
      onAuthorizationUrl: setAuthorizationUrl,
      onMutateStatus: () => mutate(),
    });
    if (alive.current && !result.ok && result.error) {
      setError(result.error);
      setErrorDetail(result.errorDetail);
    }
  };
  if (!data && !statusError) return <div className="space-y-5"><Skeleton className="h-5 w-4/5" /><Skeleton className="h-24 w-full" /></div>;
  const preparing = phase === 'provisioning' || phase === 'starting' || data?.state === 'connecting' || data?.state === 'reconnecting';
  const failed = phase === 'idle' && !preparing && (error || statusError || data?.state === 'error');
  const failureDetail = errorDetail || (statusError instanceof Error ? statusError.message : '') || (data?.state === 'error' ? data.lastError : '');
  const showHintLine = !hideHint || preparing || phase === 'authorizing';
  const showConsentBlock = (showConsent || data?.consentRequired) && phase === 'idle';
  return <div className="flex flex-col">
    {showHintLine ? <p className="text-sm leading-relaxed text-fg-muted">{preparing ? f.preparingHint : phase === 'authorizing' ? f.authorizing : f.enableHint}</p> : null}
    {authorizationUrl && phase === 'authorizing' ? <a href={authorizationUrl} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex min-h-11 items-center text-sm text-accent">{f.openAuthorization}</a> : null}
    {preparing ? <div className="mt-6 space-y-3" aria-label={f.preparing}><Skeleton className="h-2 w-full" /><p className="text-sm text-fg-muted">{f.preparing}</p></div> : null}
    <div className={showHintLine ? 'mt-4 rounded-xl border border-edge-subtle bg-surface-grouped px-4 py-3' : 'rounded-xl border border-edge-subtle bg-surface-grouped px-4 py-3'}>
      {showConsentBlock ? <div className="space-y-3 border-b border-edge-subtle pb-3 mb-3">
        <details open={showConsent} className="group text-xs leading-5 text-fg-muted">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-1 text-sm font-medium text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
            <span>{f.details}</span>
            <ChevronRight className="size-4 shrink-0 text-fg-subtle transition-transform group-open:rotate-90" aria-hidden="true" />
          </summary>
          <p className="mt-2">{t.consentIntro}</p>
          <ul className="mt-2 list-disc space-y-1.5 pl-4">{[t.consentBullet1, t.consentBullet2, t.consentBullet3].map(line => <li key={line}>{line}</li>)}</ul>
        </details>
        <label className="flex cursor-pointer items-start gap-2.5 text-sm text-fg"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="ui-checkbox mt-0.5 shrink-0" /><span>{t.consentCheckbox}</span></label>
      </div> : null}
      <label className="flex cursor-pointer items-center gap-2.5 text-sm text-fg-muted"><input type="checkbox" checked={autoStart} disabled={phase !== 'idle'} onChange={e => setAutoStart(e.target.checked)} className="ui-checkbox shrink-0" /><span>{f.autoStart}</span></label>
    </div>
    {failed && error === 'key-limit' ? <div role="alert" className="mt-4 rounded-xl bg-warning-soft p-4">
      <p className="text-sm font-medium text-warning-fg">{f.routeKeyLimitTitle}</p>
      <p className="mt-1 text-xs leading-5 text-fg-muted">{f.routeKeyLimitHint}</p>
      <Button variant="secondary" className="mt-3" onClick={() => void openExternalHttpLink(TUNNEL_CONSOLE_REGISTRATION_KEY_URL)}>
        {f.manageTunnelKeys}<ExternalLink className="size-3" />
      </Button>
    </div> : failed ? <div role="alert" className="mt-4 text-sm text-danger">
      <p>{statusError && !data ? f.readinessFailed : registrationRejected ? f.routeAuthorizationRequired : recoveryRejected ? f.routeRecoveryRequired : f.routeSetupFailed}</p>
      {failureDetail ? <details className="mt-2 text-xs text-fg-muted"><summary className="cursor-pointer py-1">{f.details}</summary><p className="break-words whitespace-pre-wrap">{failureDetail}</p></details> : null}
    </div> : null}
    <div className="mt-5">
      {statusError && !data ? <Button className="w-full" variant="primary" onClick={() => void mutate().catch(() => {})}>{f.retry}</Button> :
        <Button className="w-full" variant="primary" disabled={!data || phase !== 'idle' || preparing || (showConsent && !consent)} onClick={() => void enable()}>
          {phase === 'authorizing' ? f.authorizing : preparing ? f.preparing : registrationRejected ? f.authorize : recoveryRejected ? f.recoverRoute : failed ? f.retry : f.enable}
        </Button>}
    </div>
  </div>;
}
