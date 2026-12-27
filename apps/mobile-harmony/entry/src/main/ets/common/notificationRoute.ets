export interface XopcNotificationTarget { kind: string; conversationId?: string; taskId?: string; automationId?: string; runId?: string; browserWaitId?: string; }
export interface XopcNotificationRoute { gatewayId: string; eventId: string; target: XopcNotificationTarget; }

export function isBrowserTakeoverNotification(target: XopcNotificationTarget): boolean {
  if (target.kind === 'browser_takeover') return true;
  const hasValidWait = typeof target.browserWaitId === 'string'
    && /^[A-Za-z0-9_.:-]{1,160}$/.test(target.browserWaitId);
  if (!hasValidWait) return false;
  if (target.kind === 'chat') return true;
  if (target.kind === 'task' && typeof target.conversationId === 'string'
    && /^[A-Za-z0-9_.:-]{1,160}$/.test(target.conversationId)) {
    return true;
  }
  return false;
}

export function notificationRoute(json: string, gatewayId: string): XopcNotificationRoute | undefined {
  if (json.length > 4096) return undefined;
  try {
    const route = JSON.parse(json) as XopcNotificationRoute;
    if (!route || route.gatewayId !== gatewayId || typeof route.eventId !== 'string' || route.eventId.length > 160 || !route.target) return undefined;
    const target = route.target;
    const id = target.kind === 'chat' || target.kind === 'browser_takeover'
      ? target.conversationId
      : target.kind === 'task' ? target.taskId : target.kind === 'automation_run' ? target.runId : undefined;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(id)) return undefined;
    return route;
  } catch (_error) { return undefined; }
}
