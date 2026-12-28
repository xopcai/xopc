import { useEffect } from 'react';

import { prepareGatewayRealtimeEndpoint } from '@/features/gateway/gateway-realtime';
import { getWebClientMetadata } from '@/lib/client-metadata';
import { isElectron } from '@/lib/electron-env';
import { DESKTOP_ENDPOINT_TOOL_DEFINITIONS } from './desktop-tools';
import { EndpointToolConfirmationDialog } from './confirmation-dialog';
import { EndpointToolHost } from './host';
import { EndpointReenrollmentDialog } from './reenrollment-dialog';
import { requestEndpointReenrollment, settleEndpointReenrollment } from './reenrollment-store';
import { WEB_ENDPOINT_TOOL_DEFINITIONS } from './tools';
import { publishEndpointTurnClaim, clearEndpointTurnClaim } from './turn-claim';

export function EndpointToolBridge() {
  useEffect(() => {
    const desktop = isElectron();
    if (desktop && window.electronAPI?.desktopEndpoint) {
      let stopped = false;
      const sync = async () => {
        try {
          const state = await window.electronAPI!.desktopEndpoint!.status();
          if (stopped) return;
          if (state?.claim) {
            publishEndpointTurnClaim(state.claim.endpointId, state.claim.token);
          } else clearEndpointTurnClaim();
        } catch { if (!stopped) clearEndpointTurnClaim(); }
      };
      void sync();
      const timer = window.setInterval(() => { void sync(); }, 1000);
      return () => {
        stopped = true;
        window.clearInterval(timer); clearEndpointTurnClaim();
      };
    }
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const confirmReenrollment = () => {
      // Chat can connect while the user decides whether to register the device again.
      release();
      return requestEndpointReenrollment();
    };
    const appVersion = getWebClientMetadata().version;
    const host = new EndpointToolHost(desktop ? {
      kind: 'desktop',
      platform: window.electronAPI?.platform ?? 'desktop',
      displayName: 'xopc Desktop',
      appVersion,
      definitions: DESKTOP_ENDPOINT_TOOL_DEFINITIONS,
      confirmReenrollment,
    } : {
      kind: 'web',
      platform: 'web',
      displayName: 'Web browser',
      appVersion,
      definitions: WEB_ENDPOINT_TOOL_DEFINITIONS,
      confirmReenrollment,
    });
    // StrictMode may dispose this host before its first registration.
    let disposed = false;
    const cancel = prepareGatewayRealtimeEndpoint(ready);
    queueMicrotask(() => {
      if (!disposed) void host.start().then(release, release);
    });
    return () => {
      disposed = true;
      cancel();
      release();
      settleEndpointReenrollment(false);
      host.stop();
    };
  }, []);

  return (
    <>
      <EndpointToolConfirmationDialog />
      <EndpointReenrollmentDialog />
    </>
  );
}
