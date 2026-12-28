import { DesktopGatewayConnection } from '@/features/settings/desktop-gateway-connection';
import { ChevronDown, ExternalLink, LoaderCircle } from 'lucide-react';
import { useState } from 'react';

import { APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { BrandLogo } from '@/components/shell/brand-logo';
import { CloudAuthLanding } from '@/components/shell/cloud-auth-landing';
import { CloudInviteGate } from '@/components/shell/cloud-invite-gate';
import { GatewayTokenForm } from '@/components/shell/gateway-token-form';
import { Button } from '@/components/ui/button';
import { PreferenceSelectFields } from '@/components/shell/preference-select-fields';
import { messages } from '@/i18n/messages';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { docsGuidePageUrl } from '@/navigation';
import { initGatewayFromWindow, useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

/** Shown when no gateway token is stored: full-page connect flow (first visit or after 401). */
export function GatewayConnectLanding() {
  const baseUrl = useGatewayStore((s) => s.baseUrl);
  const tokenExpired = useGatewayStore((s) => s.tokenExpired);
  const gatewayIdentityError = useGatewayStore((s) => s.gatewayIdentityError);
  const tunnelBrowser = useGatewayStore((s) => s.tunnelBrowser);
  const credentialModeKnown = useGatewayStore((s) => s.credentialModeKnown);
  const cloudMode = useGatewayStore((s) => s.cloudMode);
  const setBrowserSession = useGatewayStore((s) => s.setBrowserSession);

  const cloudBootstrap = useGatewayStore((s) => s.cloudBootstrap);
  const [retrying, setRetrying] = useState(false);

  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const l = m.gatewayLanding;
  const appearanceLabel = m.appearanceSettings.pageTitle;

  if (cloudMode || isCloudModeEnabled()) {
    if (cloudBootstrap?.access && !cloudBootstrap.access.allowed) {
      return <CloudInviteGate />;
    }
    return <CloudAuthLanding />;
  }
  if (typeof window !== 'undefined' && window.electronAPI?.gateway?.connection) return <div className="flex min-h-full flex-col justify-center p-6"><div className="mx-auto w-full max-w-2xl"><DesktopGatewayConnection /></div></div>;

  return (
    <div className="relative flex min-h-full flex-1 flex-col bg-surface-base">
      <div className={`flex h-14 shrink-0 items-center justify-end px-3 sm:px-4 ${APP_CHROME_DRAG_CLASS}`}>
        <div className={APP_CHROME_NO_DRAG_CLASS} role="group" aria-label={appearanceLabel}>
          <PreferenceSelectFields variant="toolbar" sections={['language', 'theme']} />
        </div>
      </div>
      <main id="app-main-content" className="flex flex-1 flex-col items-center justify-center px-4 py-10 sm:px-6">
        <div className="w-full max-w-md rounded-xl border border-edge bg-surface-panel p-6 shadow-popover sm:p-8">
          <div className="flex flex-col items-center gap-2 text-center">
            <BrandLogo className="size-14 shrink-0" alt={m.appBrand} />
            <h1 className="text-balance text-xl font-semibold tracking-tight text-fg">
              {tunnelBrowser ? m.tunnelSettings.browserCodeLabel : credentialModeKnown ? l.headline : m.appBrand}
            </h1>
            {credentialModeKnown ? <p className="max-w-md text-sm leading-relaxed text-fg-muted">{tunnelBrowser ? m.tunnelSettings.browserConnectHint : l.subline}</p> : null}
          </div>

          {gatewayIdentityError ? (
            <div
              className="mt-5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm text-fg"
              role="alert"
            >
              {gatewayIdentityError}
            </div>
          ) : tokenExpired && credentialModeKnown ? (
            <div
              className="mt-5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm text-fg"
              role="status"
            >
              {l.sessionExpired}
            </div>
          ) : null}

          {credentialModeKnown ? <GatewayTokenForm
            baseUrl={baseUrl}
            onSubmit={setBrowserSession}
            className="mt-6"
          /> : <div className="mt-6 space-y-3">
            <p role="status" className="text-sm text-fg-muted">{m.token.gatewayUnreachable}</p>
            <Button
              type="button"
              variant="secondary"
              disabled={retrying}
              onClick={() => {
                if (retrying) return;
                setRetrying(true);
                void initGatewayFromWindow().finally(() => setRetrying(false));
              }}
            >
              {retrying ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
              {language === 'zh' ? '重试' : 'Retry'}
            </Button>
          </div>}

          {credentialModeKnown && !tunnelBrowser ? <details className="group mt-6 border-t border-edge-subtle pt-4 text-sm text-fg-muted">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-medium text-fg hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
              {l.tokenHelpSummary}
              <ChevronDown className="size-4 shrink-0 transition-transform duration-150 group-open:rotate-180" aria-hidden />
            </summary>
            <div className="mt-3 space-y-2 leading-relaxed">
              <p>{l.tokenHelpOnboard}</p>
              <p>{l.tokenHelpLink}</p>
            </div>
          </details> : null}

          <div className="mt-5 flex justify-center text-sm">
            <a
              href={docsGuidePageUrl(language, 'gateway')}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-accent hover:underline"
            >
              {l.docsGatewayLink}
              <ExternalLink className="size-3.5 opacity-80" aria-hidden />
            </a>
          </div>
        </div>
      </main>
    </div>
  );
}
