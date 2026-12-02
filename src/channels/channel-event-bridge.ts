/**
 * Lightweight core bridge connecting Gateway Realtime to bundled channel extensions
 * (Slack, Discord, DingTalk, WeCom) without circular imports.
 */

export interface ChannelObservedRealtimeEvent {
  channel: string;
  type: string;
  accountId: string;
  summary: string;
  timestampMs: number;
  [key: string]: unknown;
}

type ChannelRealtimePublisher = (eventName: string, event: Record<string, unknown>) => void;

let realtimePublisher: ChannelRealtimePublisher | undefined;

export function setChannelRealtimeEventPublisher(publisher: ChannelRealtimePublisher | undefined): void {
  realtimePublisher = publisher;
}

export function publishChannelRealtimeEvent(eventName: string, event: Record<string, unknown>): void {
  try {
    realtimePublisher?.(eventName, event);
  } catch {
    // Ignore publisher errors during shutdown or test teardown.
  }
}
