import { describe, expect, it } from 'vitest';
import { adaptivePolicyForQuality, XopcNetBridge } from '../entry/src/main/ets/service/xopcNetBridge.ets';

describe('XopcNetBridge weak-network QoS policy', () => {
  it('downgrades immediately on high RTT, pauses P2, downscales image target, and uses 10s hysteresis for upgrade', () => {
    const bridge = new XopcNetBridge();
    expect(bridge.updateOsState('cellular', false, 1000)).toBe('good');
    expect(bridge.shouldDeferBackgroundWork()).toBe(false);

    expect(bridge.recordSample(950, false, 1500)).toBe('poor');
    expect(bridge.shouldDeferBackgroundWork()).toBe(true);
    expect(bridge.currentPolicy().imageTarget).toEqual({
      maxDimension: 1280,
      targetBytes: 400 * 1024,
      quality: 64
    });

    // Rapid low RTT samples before 10s hysteresis do not flap back up
    for (let i = 1; i <= 6; i++) {
      bridge.recordSample(50, false, 1500 + i * 500);
    }
    expect(bridge.currentQuality()).toBe('poor');

    // After 10s stability window upgrades cleanly
    expect(bridge.recordSample(40, false, 12000)).toBe('good');
    expect(adaptivePolicyForQuality('good').uploadChunkBytes).toBe(512 * 1024);
  });

  it('tracks P2P circuit breaker, dynamic stagger, promotion backoff, and route traffic telemetry', () => {
    const bridge = new XopcNetBridge();
    bridge.updateOsState('cellular', false, 1000);
    expect(bridge.realtimeStaggerMs('xopc-link', false, false, 1000)).toBe(900);
    expect(bridge.realtimeStaggerMs('xopc-link', true, false, 1000)).toBe(1200);
    expect(bridge.p2pObservationWindowMs('cellular')).toBe(2000);
    expect(bridge.p2pObservationWindowMs('wifi')).toBe(0);

    // Two consecutive P2P failures open circuit -> 0ms stagger
    bridge.recordRouteOutcome('xopc-link', undefined, true, 1100);
    expect(bridge.isRouteCircuitOpen('xopc-link', 1150)).toBe(false);
    bridge.recordRouteOutcome('xopc-link', undefined, true, 1200);
    expect(bridge.isRouteCircuitOpen('xopc-link', 1250)).toBe(true);
    expect(bridge.realtimeStaggerMs('xopc-link', false, true, 1250)).toBe(0);

    // Network environment switch clears circuit
    bridge.updateOsState('wifi', false, 1300);
    expect(bridge.isRouteCircuitOpen('xopc-link', 1300)).toBe(false);
    expect(bridge.realtimeStaggerMs('xopc-link', false, false, 1300)).toBe(1200);

    // Promotion backoff & foreground/busy/constrained guards
    expect(bridge.nextP2pPromotionDelayMs(0)).toBe(30000);
    expect(bridge.nextP2pPromotionDelayMs(1)).toBe(60000);
    expect(bridge.nextP2pPromotionDelayMs(2)).toBe(180000);
    expect(bridge.nextP2pPromotionDelayMs(9)).toBe(300000);
    expect(bridge.shouldAttemptP2pPromotion(true, false)).toBe(true);
    expect(bridge.shouldAttemptP2pPromotion(false, false)).toBe(false);
    expect(bridge.shouldAttemptP2pPromotion(true, true)).toBe(false);

    // Route traffic telemetry
    bridge.recordTraffic('p2p', 'direct_lan', 4096);
    bridge.recordTraffic('xopc-secure-link', undefined, 1024);
    const snap = bridge.telemetrySnapshot();
    expect(snap.totalRequests).toBe(2);
    expect(snap.totalBytes).toBe(5120);
    expect(snap.p2pDirectRequestRatio).toBe(0.5);
    expect(snap.publicRelayRequestRatio).toBe(0.5);
  });
});
