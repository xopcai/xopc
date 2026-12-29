import { useEffect, useRef } from 'react';

import {
  isGatewayRealtimeActive,
  setGatewayNetworkStatus,
  startGatewayRealtime,
  wakeupGatewayRealtime,
} from '@/features/gateway/gateway-realtime';
import { useGatewayStore } from '@/stores/gateway-store';

const LONG_HIDDEN_THRESHOLD_MS = 30_000;

export function useGatewayRealtime(): void {
  const conversationId = useGatewayStore((state) => state.conversationId);
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;
  const cleanupRef = useRef<(() => void) | undefined>(undefined);
  const hiddenAtRef = useRef<number | null>(
    typeof document !== 'undefined' && document.visibilityState === 'hidden' ? Date.now() : null,
  );

  useEffect(() => {
    if (conversationIdRef.current && !cleanupRef.current && !isGatewayRealtimeActive()) {
      cleanupRef.current = startGatewayRealtime();
    }
    const onAuthenticated = () => {
      if (!cleanupRef.current && !isGatewayRealtimeActive()) {
        cleanupRef.current = startGatewayRealtime();
        return;
      }
      wakeupGatewayRealtime('credentials-changed');
    };
    window.addEventListener('gateway-authenticated', onAuthenticated);
    const stopRecovered = window.electronAPI?.gateway?.onRecovered?.(() => {
      if (!cleanupRef.current && !isGatewayRealtimeActive()) {
        cleanupRef.current = startGatewayRealtime();
      } else {
        wakeupGatewayRealtime('credentials-changed');
      }
      window.dispatchEvent(new CustomEvent('gateway-recovered'));
    });
    return () => {
      window.removeEventListener('gateway-authenticated', onAuthenticated);
      stopRecovered?.();
      cleanupRef.current?.();
      cleanupRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (conversationId && !cleanupRef.current && !isGatewayRealtimeActive()) {
      cleanupRef.current = startGatewayRealtime();
    }
  }, [conversationId]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        const hiddenAt = hiddenAtRef.current;
        hiddenAtRef.current = null;
        const elapsed = hiddenAt === null ? 0 : Date.now() - hiddenAt;
        wakeupGatewayRealtime(
          elapsed >= LONG_HIDDEN_THRESHOLD_MS ? 'application-active-long' : 'application-active',
        );
      }
    };
    const onOnline = () => {
      setGatewayNetworkStatus('online');
      wakeupGatewayRealtime('network-changed');
    };
    const onOffline = () => {
      setGatewayNetworkStatus('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
}
