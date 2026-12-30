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
});
