/**
 * Lightweight core bridge connecting Gateway Hono/Realtime to the bundled Slack
 * extension without introducing circular imports or eager SDK loading.
 * Backed by a `globalThis[Symbol.for(...)]` slot so standalone Electron extension
 * bundles share state with `out/server/gateway.js`.
 */

export interface SlackWebhookIncomingRequest {
  path: string;
  rawBody: string;
  contentType: string;
  signature: string;
  timestamp: string;
}

export interface SlackWebhookOutgoingResponse {
  status: number;
  body?: unknown;
  text?: string;
  contentType?: string;
}

type SlackWebhookDispatcher = (
  req: SlackWebhookIncomingRequest,
) => Promise<SlackWebhookOutgoingResponse | null>;

type SlackRealtimePublisher = (event: Record<string, unknown>) => void;

interface SlackRuntimeBridgeState {
  webhookDispatcher?: SlackWebhookDispatcher;
  realtimePublisher?: SlackRealtimePublisher;
}

const SLACK_RUNTIME_BRIDGE_KEY = Symbol.for('xopc.slackRuntimeBridge');

function getBridgeState(): SlackRuntimeBridgeState {
  const g = globalThis as Record<symbol, unknown>;
  let state = g[SLACK_RUNTIME_BRIDGE_KEY] as SlackRuntimeBridgeState | undefined;
  if (!state) {
    state = {};
    g[SLACK_RUNTIME_BRIDGE_KEY] = state;
  }
  return state;
}

export function setSlackWebhookDispatcher(dispatcher: SlackWebhookDispatcher | undefined): void {
  getBridgeState().webhookDispatcher = dispatcher;
}

export async function dispatchSlackWebhookViaBridge(
  req: SlackWebhookIncomingRequest,
): Promise<SlackWebhookOutgoingResponse | null> {
  const dispatcher = getBridgeState().webhookDispatcher;
  if (!dispatcher) return null;
  return dispatcher(req);
}

export function setSlackRealtimeEventPublisher(publisher: SlackRealtimePublisher | undefined): void {
  getBridgeState().realtimePublisher = publisher;
}

export function publishSlackRealtimeEvent(event: Record<string, unknown>): void {
  try {
    getBridgeState().realtimePublisher?.(event);
  } catch {
    // Ignore publisher errors during shutdown or test teardown.
  }
}
