/**
 * Lightweight core bridge connecting Gateway Hono/Realtime to the bundled Slack
 * extension without introducing circular imports or eager SDK loading.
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

let webhookDispatcher: SlackWebhookDispatcher | undefined;
let realtimePublisher: SlackRealtimePublisher | undefined;

export function setSlackWebhookDispatcher(dispatcher: SlackWebhookDispatcher | undefined): void {
  webhookDispatcher = dispatcher;
}

export async function dispatchSlackWebhookViaBridge(
  req: SlackWebhookIncomingRequest,
): Promise<SlackWebhookOutgoingResponse | null> {
  if (!webhookDispatcher) return null;
  return webhookDispatcher(req);
}

export function setSlackRealtimeEventPublisher(publisher: SlackRealtimePublisher | undefined): void {
  realtimePublisher = publisher;
}

export function publishSlackRealtimeEvent(event: Record<string, unknown>): void {
  try {
    realtimePublisher?.(event);
  } catch {
    // Ignore publisher errors during shutdown or test teardown.
  }
}
