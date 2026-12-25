export interface AppEventMap {
  'navigate-to-chat': {
    conversationId: string;
  };
  'note-updated': {
    noteId: string;
    source?: string;
    conversationId?: string | null;
  };
  'task-updated': {
    id?: string;
  } | undefined;
  'calendar-updated': {
    action?: string;
    eventId?: string;
    eventIds?: string[];
    updatedAtMs?: number;
  } | undefined;
  'project-resource-changed': {
    id?: string;
  } | undefined;
  'gateway-realtime-connected': undefined;
  'gateway-authenticated': {
    token?: string;
  } | undefined;
  'config-reload': unknown;
  'models-json-updated': unknown;
  'models-json-reloaded': unknown;
  'model-catalog-updated': unknown;
  'provider-auth-changed': unknown;
  'realtime-gap': {
    topic?: string;
    requestedSeq?: number;
    earliestSeq?: number;
    recoverable?: boolean;
  } | undefined;
  'agent-catalog': unknown;
  'agent-avatar-updated': {
    agentId?: string;
  } | undefined;
  'session-created': {
    key: string;
    conversationId?: string;
  };
  'session-updated': {
    key: string;
    name?: string;
    handoffUpdated?: boolean;
  };
  'session-schedule-updated': unknown;
  'ui-surface-updated': unknown;
}

export type AppEventName = keyof AppEventMap;

export function dispatchAppEvent<K extends AppEventName>(
  type: K,
  ...args: undefined extends AppEventMap[K] ? [detail?: AppEventMap[K]] : [detail: AppEventMap[K]]
): void {
  if (typeof window === 'undefined') return;
  const detail = args[0];
  window.dispatchEvent(
    detail === undefined ? new CustomEvent(type) : new CustomEvent(type, { detail }),
  );
}

export function subscribeAppEvent<K extends AppEventName>(
  type: K,
  listener: (detail: AppEventMap[K], event: CustomEvent<AppEventMap[K]>) => void,
  options?: boolean | AddEventListenerOptions,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const customEvent = event as CustomEvent<AppEventMap[K]>;
    listener(customEvent.detail, customEvent);
  };
  window.addEventListener(type, handler, options);
  return () => {
    window.removeEventListener(type, handler, options);
  };
}
