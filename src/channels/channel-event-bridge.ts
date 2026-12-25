/**
 * Generic lightweight bridge for channel plugins (Discord, DingTalk, WeCom, etc.)
 * to publish real-time events to Gateway Realtime without circular imports.
 * Backed by a `globalThis[Symbol.for(...)]` slot so standalone Electron extension
 * bundles share the same publisher with `out/server/gateway.js`.
 */

type ChannelRealtimePublisher = (eventName: string, event: Record<string, unknown>) => void;

interface ChannelEventBridgeState {
  publisher?: ChannelRealtimePublisher;
}

const CHANNEL_EVENT_BRIDGE_KEY = Symbol.for('xopc.channelEventBridge');

function getBridgeState(): ChannelEventBridgeState {
  const g = globalThis as Record<symbol, unknown>;
  let state = g[CHANNEL_EVENT_BRIDGE_KEY] as ChannelEventBridgeState | undefined;
  if (!state) {
    state = {};
    g[CHANNEL_EVENT_BRIDGE_KEY] = state;
  }
  return state;
}

export function setChannelRealtimeEventPublisher(
  publisher: ChannelRealtimePublisher | undefined,
): void {
  getBridgeState().publisher = publisher;
}

export function publishChannelRealtimeEvent(
  eventName: string,
  event: Record<string, unknown>,
): void {
  try {
    getBridgeState().publisher?.(eventName, event);
  } catch {
    // Ignore publisher errors during shutdown or test teardown.
  }
}
