import {
  DEFAULT_BROWSER_EXTENSION_SCOPES,
  DEFAULT_MOBILE_SCOPES,
  GATEWAY_SCOPES,
  hasGatewayScope,
  isGatewayScope,
  parseGatewayScopes,
  type GatewayScope,
} from '../../infra/gateway-scopes.js';

export {
  DEFAULT_BROWSER_EXTENSION_SCOPES,
  DEFAULT_MOBILE_SCOPES,
  GATEWAY_SCOPES,
  hasGatewayScope,
  isGatewayScope,
  parseGatewayScopes,
  type GatewayScope,
};

function methodScope(
  method: string,
  read: GatewayScope,
  write: GatewayScope,
): GatewayScope {
  return method === 'GET' ? read : write;
}

const mediaPathSegment = '[a-zA-Z0-9_-]+';
const libraryPlaybackPath = new RegExp(`^/api/spaces/items/${mediaPathSegment}/versions/${mediaPathSegment}/content$`);
const generatedPlaybackPath = new RegExp(`^/api/(?:music-generation/sessions/${mediaPathSegment}/jobs/[a-f0-9]{64}/audio|video-generation/sessions/${mediaPathSegment}/jobs/${mediaPathSegment}/video)$`);
const chatPlaybackPath = new RegExp(`^/api/(?:media/read|files/${mediaPathSegment}\\.${mediaPathSegment}(?:/versions/[a-fA-F0-9-]{36})?/content|notes/${mediaPathSegment}/(?:media/${mediaPathSegment}|recordings/${mediaPathSegment}/audio))$`);

export function isMediaPlaybackPath(path: string): boolean {
  return path.length <= 2048 && (libraryPlaybackPath.test(path) || generatedPlaybackPath.test(path) || chatPlaybackPath.test(path));
}

export function requiredGatewayScope(method: string, path: string): GatewayScope | undefined {
  if (method === 'HEAD' && isMediaPlaybackPath(path)) method = 'GET';
  if (/^\/api\/local-app-capabilities\/[^/]+(?:\/[^/]+\/invocations|\/runs\/[^/]+\/events)?$/.test(path)) return undefined;
  // Authentication admits this surface; the dispatcher checks each capability's scopes.
  if (path === '/api/capabilities/operations' || path.startsWith('/api/capabilities/operations/')) return undefined;
  if (method === 'GET' && path === '/api/desktop-host/compatibility') return 'device.self';
  if (method === 'GET' && (path === '/api/desktop-host/operations' || /^\/api\/desktop-host\/operations\/[^/]+$/.test(path)) || method === 'POST' && /^\/api\/desktop-host\/operations\/[^/]+\/review$/.test(path)) return 'device.self';
  if (method === 'GET' && path === '/api/desktop-host/status') return 'device.self';
  if (['GET', 'POST', 'DELETE'].includes(method) && path === '/api/desktop-host/execution') return 'device.self';
  if (method === 'DELETE' && ['/api/desktop-host/observation', '/api/desktop-host/screen'].includes(path)) return 'device.self';
  if (path === '/api/mobile/model-settings') return methodScope(method, 'agents.read', 'sessions.write');
  if (path === '/api/settings/trust-policy') return methodScope(method, 'sessions.read', 'gateway.admin');
  if (path === '/api/realtime/tickets' || path.startsWith('/api/status')) return 'gateway.status';
  if (path === '/api/browser-session' && (method === 'GET' || method === 'DELETE')) return 'gateway.status';
  if (path === '/api/device-auth/refresh' || path === '/api/devices/me') return 'device.self';
  if (method === 'POST' && path === '/api/p2p-link/peers/register') return 'device.self';
  if (path.startsWith('/api/devices/me/push')) return 'notifications.self';
  if (method === 'POST' && /^\/api\/notifications\/[^/]+\/ack$/.test(path)) return 'notifications.self';
  if (method === 'POST' && path === '/api/endpoint-tools/devices/revoke') return 'gateway.admin';
  if (path === '/api/endpoint-tools/hosts/enrollment' || path === '/api/endpoint-tools/providers/admission' || path.startsWith('/api/endpoint-tools/provider-operations/')) return 'gateway.admin';
  if (path.startsWith('/api/endpoint-tools')) return 'device.self';
  if (path === '/api/user-context/avatar') return methodScope(method, 'sessions.read', 'sessions.write');
  if (path === '/api/self-config/inspect' || path === '/api/self-config/changes') return 'gateway.status';
  if (/^\/api\/self-config\/changes\/[^/]+\/rollback$/.test(path)) return 'gateway.admin';
  if (/^\/api\/setup\/(?:models|web_search|voice|channels)$/.test(path)) return 'gateway.admin';
  if (path === '/api/user-context/environment' || path.startsWith('/api/user-context/environment/')) return 'device.self';
  if (path === '/api/assistant/activity') return 'tasks.read';
  if (method === 'GET' && path === '/api/proactive/inbox') return 'tasks.read';
  if (method === 'POST' && /^\/api\/proactive\/inbox\/[^/]+\/act$/.test(path)) return 'tasks.write';
  if (
    method === 'GET' && (
      path === '/api/proactivity/following'
      || path === '/api/proactivity/settings'
      || path === '/api/proactivity/focus-rules'
      || path === '/api/proactivity/autonomy-promotions'
      || path === '/api/proactivity/matters'
      || /^\/api\/proactivity\/matters\/[^/]+$/.test(path)
      || /^\/api\/proactivity\/attention\/[^/]+$/.test(path)
      || /^\/api\/proactivity\/outreach\/[^/]+\/provenance$/.test(path)
    )
  ) {
    return 'tasks.read';
  }
  if (
    (method === 'PATCH' && (
      path === '/api/proactivity/settings'
      || /^\/api\/proactivity\/focus-rules\/[^/]+$/.test(path)
      || /^\/api\/proactivity\/attention\/[^/]+$/.test(path)
    ))
    || (method === 'DELETE' && /^\/api\/proactivity\/focus-rules\/[^/]+$/.test(path))
    || (method === 'POST' && (
      path === '/api/proactivity/focus-rules'
      || /^\/api\/proactivity\/autonomy-promotions\/[^/]+\/(?:accept|dismiss|rollback)$/.test(path)
      || /^\/api\/proactivity\/attention\/[^/]+\/(?:stop|strategy\/rollback)$/.test(path)
      || /^\/api\/proactivity\/outreach\/[^/]+\/feedback$/.test(path)
      || /^\/api\/proactivity\/matters\/[^/]+\/(?:lifecycle|takeover|triggers)$/.test(path)
    ))
  ) {
    return 'tasks.write';
  }
  if (method === 'GET' && path === '/api/chat-schedules') return 'sessions.read';
  if (path === '/api/assistant' || path.startsWith('/api/assistant/')) {
    return methodScope(method, 'sessions.read', 'sessions.write');
  }
  if (/^\/api\/browser\/preview\/[^/]+\/snapshot$/.test(path)) return methodScope(method, 'sessions.read', 'device.self');
  if (method === 'GET' && /^\/api\/browser\/preview\/[^/]+\/outcome-thumbnail$/.test(path)) return 'sessions.read';
  if (method === 'GET' && /^\/api\/browser\/preview\/[^/]+$/.test(path)) return 'sessions.read';
  if (method === 'GET' && /^\/api\/browser\/extension\/[^/]+\/assistance$/.test(path)) return 'sessions.read';
  if (method === 'POST' && /^\/api\/browser\/extension\/[^/]+\/handback$/.test(path)) return 'agents.run';
  if (method === 'GET' && path === '/api/browser/vault') return 'sessions.read';
  if (method === 'GET' && path === '/api/browser/vault/audit') return 'vault.manage';
  if (method === 'GET' && path === '/api/browser/vault/providers') return 'sessions.read';
  if (['GET', 'POST'].includes(method) && path === '/api/browser/vault/items') return 'vault.manage';
  if (['GET', 'PUT', 'DELETE'].includes(method) && /^\/api\/browser\/vault\/items\/(?:login|credential|personal_info)\/[^/]+$/.test(path)) {
    return 'vault.manage';
  }
  if (['POST', 'PATCH', 'DELETE'].includes(method) && (path === '/api/browser/vault' || path === '/api/browser/vault/import-csv' || /^\/api\/browser\/vault\/[^/]+$/.test(path))) {
    return 'vault.manage';
  }
  if (method === 'GET' && /^\/api\/browser\/conversations\/[^/]+\/interactions$/.test(path)) return 'sessions.read';
  if (method === 'POST' && /^\/api\/browser\/input-forms\/[^/]+\/(?:peek|start|stage|submit)$/.test(path)) return 'agents.run';
  if (method === 'POST' && /^\/api\/browser\/takeover\/[^/]+\/(?:open|dismiss|complete)$/.test(path)) return 'agents.run';
  if (method === 'GET' && /^\/api\/browser\/managed\/[^/]+\/frame$/.test(path)) return 'sessions.read';
  if (method === 'POST' && /^\/api\/browser\/managed\/[^/]+\/(?:takeover|heartbeat|pause-grace|recover-assistance|release|handback|input|viewport|stop|vault-fill|vault-totp|vault-save)$/.test(path)) return 'agents.run';
  if (method === 'POST' && /^\/api\/browser\/extension\/[^/]+\/(?:focus|resume)$/.test(path)) return 'agents.run';
  if (path.startsWith('/api/browser/tab-bindings')) {
    return methodScope(method, 'sessions.read', 'sessions.write');
  }
  if (method === 'GET' && path === '/api/connectors/approvals') return 'sessions.read';
  if (method === 'POST' && path === '/api/connectors/approvals/respond') return 'sessions.write';
  if (path === '/api/agent' || path.startsWith('/api/agent/')) return 'agents.run';
  if (path === '/api/observability' || path.startsWith('/api/observability/')) return 'gateway.admin';
  if (path.startsWith('/api/usage')) return 'gateway.admin';
  if (path === '/api/agents/store' || /^\/api\/agents\/store\/[^/]+$/.test(path)) {
    if (method === 'GET') return 'agents.read';
    if (method === 'POST' && path === '/api/agents/store/install') return 'workspace.write';
    return 'gateway.admin';
  }
  if (/^\/api\/agents\/[^/]+\/(?:upgrade|store)$/.test(path)) {
    return 'gateway.admin';
  }
  if (path === '/api/models-json' || path.startsWith('/api/models-json/')) {
    return 'gateway.admin';
  }
  if (path.startsWith('/api/agents') || path.startsWith('/api/models')) {
    return methodScope(method, 'agents.read', 'gateway.admin');
  }
  if (path === '/api/video-generation/settings') return 'gateway.admin';
  if (path.startsWith('/api/video-generation/')) return methodScope(method, 'sessions.read', 'sessions.write');
  if (method === 'GET' && /^\/api\/music-generation\/sessions\/[^/]+\/jobs(?:\/[a-f0-9]{64}\/audio)?$/.test(path)) {
    return 'sessions.read';
  }
  if (/^\/api\/sessions\/[^/]+\/environment(?:\/recover)?$/.test(path)) {
    return methodScope(method, 'sessions.read', 'workspace.write');
  }
  if (path.startsWith('/api/sessions') || path.startsWith('/api/side-chats') || path.startsWith('/api/sidebar/')) {
    return methodScope(method, 'sessions.read', 'sessions.write');
  }
  if (path.startsWith('/api/tasks')) return methodScope(method, 'tasks.read', 'tasks.write');
  if (path === '/api/task-runs' || path.startsWith('/api/task-runs/')) return methodScope(method, 'tasks.read', 'tasks.write');
  if (method === 'POST' && path === '/api/automations/simulate') return 'automations.read';
  if (path.startsWith('/api/automations') || path.startsWith('/api/automation-runs')) {
    return methodScope(method, 'automations.read', 'automations.write');
  }

  if (path === '/api/voice/reveal-api-key') return 'gateway.admin';
  if (method === 'GET' && path === '/api/voice/boson') return 'sessions.read';
  if (path === '/api/voice/selection' || path === '/api/voice/catalog/refresh' || path === '/api/voice/boson' || path === '/api/voice/boson/reveal-api-key') return 'voice.configure';
  if (method === 'POST' && path === '/api/media/playback-ticket') return undefined;
  if (path.startsWith('/api/voice') || path.startsWith('/api/media') || path.startsWith('/api/clarifications') || path.startsWith('/api/secret-requests') || (method === 'POST' && path === '/api/screenshot/analyze')) {
    return 'sessions.write';
  }
  if (/^\/api\/capabilities\/mobile-actions\/panel\/(?:skills|connections|agents|plugins|channels)$/.test(path)) {
    if (method === 'GET') return 'agents.read';
    if (method === 'POST') return 'sessions.write';
  }
  if (method === 'GET' && path === '/api/capabilities/mobile-catalog') return 'agents.read';
  if (method === 'GET' && /^\/api\/capabilities\/mobile-actions\/(?:skills|(?:agent|plugin)\/[^/]+)$/.test(path)) return 'agents.read';
  if (method === 'POST' && /^\/api\/capabilities\/mobile-actions\/(?:skills|mcp(?:\/[^/]+)?|(?:agent|plugin)\/[^/]+)$/.test(path)) return 'sessions.write';
  if (method === 'POST' && path === '/api/chat/starters/feedback') return 'tasks.write';
  if (method === 'POST' && path === '/api/chat/starters/refresh') return 'sessions.write';
  if (method === 'GET' && (path === '/api/chat/welcome-readiness' || path === '/api/chat/starters')) return 'sessions.read';
  if (method === 'GET' && path === '/api/chat/skills') return 'agents.read';
  if (path.startsWith('/api/commands') || path.startsWith('/api/skills')) {
    return methodScope(method, 'agents.read', 'gateway.admin');
  }
  if (path === '/api/user-model' || path.startsWith('/api/user-model/')) {
    return methodScope(method, 'workspace.read', 'workspace.write');
  }
  if (method === 'GET' && (
    path === '/api/memory/tree'
    || path === '/api/memory/search'
    || path === '/api/memory/revisions'
    || path === '/api/memory/settings'
    || path === '/api/memory/export'
    || /^\/api\/memory\/docs\/[^/]+$/.test(path)
  )) {
    return 'workspace.read';
  }
  if (
    (method === 'POST' && (
      path === '/api/memory/docs'
      || /^\/api\/memory\/docs\/[^/]+\/patch$/.test(path)
      || path === '/api/memory/quick-correct'
      || /^\/api\/memory\/revisions\/[^/]+\/revert$/.test(path)
      || path === '/api/memory/consolidate'
      || path === '/api/memory/feedback'
    ))
    || (method === 'PUT' && /^\/api\/memory\/docs\/[^/]+\/raw$/.test(path))
    || (method === 'DELETE' && /^\/api\/memory\/docs\/[^/]+$/.test(path))
    || (method === 'PATCH' && path === '/api/memory/settings')
  ) {
    return 'workspace.write';
  }
  if (method === 'GET' && /^\/api\/turns\/[^/]+\/execution-context$/.test(path)) {
    return 'sessions.read';
  }
  if (method === 'POST' && /^\/api\/turns\/[^/]+\/execution-context\/feedback$/.test(path)) {
    return 'sessions.write';
  }
  if (/^\/api\/ui-surfaces\/[^/]+$/.test(path) && method === 'GET') return 'sessions.read';
  if (/^\/api\/conversations\/[^/]+\/ui-surfaces$/.test(path) && method === 'GET') return 'sessions.read';
  if (/^\/api\/ui-surfaces\/[^/]+\/actions$/.test(path) && method === 'POST') return 'sessions.write';
  if (/^\/api\/chat-previews\/[^/]+(?:\/revisions\/[^/]+)?$/.test(path) && method === 'GET') return 'sessions.read';
  if (/^\/api\/chat-previews\/[^/]+\/state$/.test(path) && method === 'PATCH') return 'sessions.write';
  if (/^\/api\/chat-previews\/[^/]+\/(?:submit|fix-guidance)$/.test(path) && method === 'POST') return 'sessions.write';
  if (/^\/api\/chat-previews\/[^/]+\/promote$/.test(path) && method === 'POST') return 'workspace.write';
  if (/^\/api\/mcp-apps\/[^/]+\/resource$/.test(path) && method === 'GET') return 'sessions.read';
  if (/^\/api\/mcp-apps\/[^/]+\/(?:tools\/call|context)$/.test(path) && method === 'POST') return 'sessions.write';
  if (
    path === '/api/spaces/layout'
  ) {
    if (method === 'GET') return 'workspace.read';
    if (method === 'PATCH') return 'workspace.write';
    return 'gateway.admin';
  }
  if (path === '/api/local-apps') {
    if (method === 'GET') return 'workspace.read';
    if (method === 'POST') return 'workspace.write';
    return 'gateway.admin';
  }
  if (path === '/api/local-apps/store') {
    return method === 'GET' ? 'workspace.read' : 'gateway.admin';
  }
  if (path === '/api/local-apps/store/install') {
    return method === 'POST' ? 'workspace.write' : 'gateway.admin';
  }
  if (/^\/api\/local-apps\/store\/[^/]+$/.test(path)) {
    return method === 'GET' ? 'workspace.read' : 'gateway.admin';
  }
  if (/^\/api\/local-apps\/[^/]+\/upgrade$/.test(path)) {
    return method === 'POST' ? 'workspace.write' : 'gateway.admin';
  }
  if (/^\/api\/local-apps\/[^/]+\/store$/.test(path)) {
    return method === 'DELETE' ? 'workspace.write' : 'gateway.admin';
  }
  if (method === 'GET' && /^\/api\/extensions\/[^/]+\/ui-grant$/.test(path)) {
    return 'workspace.read';
  }
  if (method === 'GET' && /^\/api\/local-apps\/[^/]+\/bundle\/[^/]+$/.test(path)) {
    return 'workspace.read';
  }
  if (path === '/api/local-apps/mobile-jobs') {
    return method === 'GET' ? 'workspace.read' : 'gateway.admin';
  }
  if (path === '/api/local-apps/mobile-create') {
    return method === 'POST' ? 'workspace.write' : 'gateway.admin';
  }
  if (/^\/api\/local-apps\/[^/]+\/records\/sync$/.test(path)) {
    return method === 'POST' ? 'workspace.write' : 'gateway.admin';
  }
  if (/^\/api\/local-apps\/[^/]+\/records\/seed$/.test(path)) {
    return method === 'DELETE' ? 'workspace.write' : 'gateway.admin';
  }
  if (/^\/api\/local-apps\/[^/]+\/records\/[^/]+$/.test(path)) {
    if (method === 'GET') return 'workspace.read';
    if (method === 'POST') return 'workspace.write';
    return 'gateway.admin';
  }
  if (/^\/api\/local-apps\/[^/]+\/records\/[^/]+\/[^/]+$/.test(path)) {
    if (method === 'PATCH' || method === 'DELETE') return 'workspace.write';
    return 'gateway.admin';
  }
  if (method === 'POST' && /^\/api\/local-apps\/[^/]+\/records\/[^/]+\/[^/]+\/review$/.test(path)) {
    return 'workspace.write';
  }
  if (method === 'GET' && /^\/api\/local-apps\/[^/]+\/memory-slices$/.test(path)) {
    return 'workspace.read';
  }
  if (method === 'POST' && /^\/api\/local-apps\/[^/]+\/business-handoff$/.test(path)) {
    return 'workspace.write';
  }
  if (method === 'POST' && /^\/api\/local-apps\/[^/]+\/mobile-refine$/.test(path)) {
    return 'workspace.write';
  }
  if (method === 'POST' && /^\/api\/local-apps\/[^/]+\/blueprint\/confirm$/.test(path)) {
    return 'workspace.write';
  }
  if (method === 'POST' && /^\/api\/local-apps\/[^/]+\/mobile-publish$/.test(path)) {
    return 'workspace.write';
  }
  if (method === 'DELETE' && /^\/api\/local-apps\/[^/]+\/mobile-job$/.test(path)) {
    return 'workspace.write';
  }
  if (method === 'PATCH' && /^\/api\/local-apps\/[^/]+\/quick-settings$/.test(path)) {
    return 'workspace.write';
  }
  if (method === 'POST' && /^\/api\/local-apps\/[^/]+\/rollback$/.test(path)) {
    return 'workspace.write';
  }
  if (
    /^\/api\/local-apps\/[^/]+\/share(?:\/(?:publish|policy|renew|sync|collaborators(?:\/[^/]+)?))?$/.test(path)
    || /^\/api\/local-apps\/[^/]+\/blueprint\/export$/.test(path)
    || path === '/api/local-apps/blueprint/fetch-remote'
    || path === '/api/local-apps/blueprint/import'
  ) {
    return methodScope(method, 'workspace.read', 'workspace.write');
  }
  if (
    path.startsWith('/api/workspace')
    || path.startsWith('/api/files')
    || path === '/api/spaces/items' || path.startsWith('/api/spaces/items/')
    || path.startsWith('/api/spaces/artifacts/') || path.startsWith('/api/spaces/deliveries/')
    || path.startsWith('/api/projects')
    || path.startsWith('/api/notes')
    || path.startsWith('/api/shares')
    || path.startsWith('/api/hosted-publications')
  ) {
    return methodScope(method, 'workspace.read', 'workspace.write');
  }
  return 'gateway.admin';
}
