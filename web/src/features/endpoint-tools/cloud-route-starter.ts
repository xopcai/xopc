import {
  patchTunnelConfig,
  provisionTunnelRegistrationKey,
  recordTunnelConsent,
  startTunnel,
  tunnelApiErrorCode,
  tunnelApiRequiresAuthorization,
  tunnelRecoveryProofRejected,
  tunnelRegistrationKeyRejected,
  type TunnelStatusResponse,
} from '@/features/remote-access/tunnel-api';
import { cleanupOAuthSession, fetchOAuthSessionStatus, startAsyncOAuthLogin } from '@/features/settings/oauth-api';
import {
  closeOAuthAuthorizationWindow,
  openOAuthAuthorizationUrl,
  reserveOAuthAuthorizationWindow,
} from '@/features/settings/oauth-authorization-window';

export type CloudRoutePhase = 'idle' | 'provisioning' | 'authorizing' | 'starting';
export type CloudRouteError = 'key-limit' | 'registration-rejected' | 'recovery-rejected' | 'failed' | null;

export interface RunEnableCloudRouteResult {
  ok: boolean;
  error: CloudRouteError;
  errorDetail: string;
}

export function classifyCloudRouteError(cause: unknown): Exclude<CloudRouteError, null> {
  if (tunnelApiErrorCode(cause) === 'tunnel_key_limit_reached') return 'key-limit';
  if (tunnelRegistrationKeyRejected(cause)) return 'registration-rejected';
  if (tunnelRecoveryProofRejected(cause)) return 'recovery-rejected';
  return 'failed';
}

export function needsCloudRegistration(
  data: TunnelStatusResponse | undefined,
  registrationRejected: boolean,
): boolean {
  return registrationRejected || !data?.registrationSecret?.configured;
}

/**
 * Enables the cloud connection route (consent -> registration/OAuth -> start -> autoStart).
 * Must be called from a user gesture when OAuth may be needed so popup reservation works in browsers.
 */
export async function runEnableCloudRoute(options: {
  data: TunnelStatusResponse;
  autoStart: boolean;
  registrationRejected: boolean;
  recoveryRejected: boolean;
  reservedPopup?: Window | null;
  isAlive: () => boolean;
  onPhaseChange: (phase: CloudRoutePhase) => void;
  onAuthorizationUrl: (url: string) => void;
  onMutateStatus: () => Promise<unknown>;
}): Promise<RunEnableCloudRouteResult> {
  const {
    data,
    autoStart,
    registrationRejected,
    recoveryRejected,
    isAlive,
    onPhaseChange,
    onAuthorizationUrl,
    onMutateStatus,
  } = options;
  const needsRegistration = needsCloudRegistration(data, registrationRejected);
  const popup = options.reservedPopup !== undefined
    ? options.reservedPopup
    : (needsRegistration ? reserveOAuthAuthorizationWindow() : null);
  let sessionId: string | undefined;
  let terminal = false;

  try {
    if (data.consentRequired) {
      await recordTunnelConsent();
    }
    if (needsRegistration) {
      onPhaseChange('provisioning');
      if (registrationRejected) {
        await patchTunnelConfig({ registrationSecret: null });
      }
      let authorizationRequired = false;
      try {
        await provisionTunnelRegistrationKey();
      } catch (cause) {
        if (!tunnelApiRequiresAuthorization(cause)) throw cause;
        authorizationRequired = true;
      }
      if (authorizationRequired) {
        onPhaseChange('authorizing');
        const saved = sessionStorage.getItem('device-pairing-oauth');
        const pending = saved ? JSON.parse(saved) as { sessionId: string; expiresAt: number } : null;
        sessionId = pending && pending.expiresAt > Date.now()
          ? pending.sessionId
          : (await startAsyncOAuthLogin('xopc-tunnel')).sessionId;
        sessionStorage.setItem(
          'device-pairing-oauth',
          JSON.stringify({
            sessionId,
            expiresAt: pending && pending.expiresAt > Date.now() ? pending.expiresAt : Date.now() + 5 * 60_000,
          }),
        );
        let opened = '';
        const until = Date.now() + 5 * 60_000;
        let authorized = false;
        while (isAlive() && Date.now() < until) {
          const current = await fetchOAuthSessionStatus(sessionId);
          if (current.authUrl && current.authUrl !== opened) {
            opened = current.authUrl;
            if (!await openOAuthAuthorizationUrl(opened, popup)) {
              onAuthorizationUrl(opened);
            }
          }
          if (current.status === 'completed') {
            authorized = true;
            terminal = true;
            break;
          }
          if (current.status === 'failed' || current.status === 'cancelled') {
            throw new Error('Authorization cancelled');
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        if (!isAlive()) {
          return { ok: false, error: null, errorDetail: '' };
        }
        if (!authorized) {
          throw new Error('Authorization expired');
        }
        await provisionTunnelRegistrationKey();
      }
      await onMutateStatus();
    }
    if (!isAlive()) {
      return { ok: false, error: null, errorDetail: '' };
    }
    onPhaseChange('starting');
    await startTunnel(recoveryRejected ? { recoverActiveLease: true } : undefined);
    if (autoStart) {
      await patchTunnelConfig({ autoStart: true });
    }
    await onMutateStatus();
    terminal = true;
    return { ok: true, error: null, errorDetail: '' };
  } catch (cause) {
    terminal = true;
    return {
      ok: false,
      error: classifyCloudRouteError(cause),
      errorDetail: cause instanceof Error ? cause.message : '',
    };
  } finally {
    closeOAuthAuthorizationWindow(popup);
    if (terminal) {
      sessionStorage.removeItem('device-pairing-oauth');
      if (sessionId) {
        void cleanupOAuthSession(sessionId).catch(() => {});
      }
    }
    if (isAlive()) {
      onPhaseChange('idle');
      onAuthorizationUrl('');
    }
  }
}
