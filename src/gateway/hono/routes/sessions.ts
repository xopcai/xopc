import type { Hono } from 'hono';
import { compress } from 'hono/compress';

import type { AuthenticatedRouteDeps } from './deps.js';
import { registerSessionDiscoveryAndConfigRoutes } from './sessions/discovery-and-config-routes.js';
import { registerSessionHistoryAndTranscriptRoutes } from './sessions/history-and-transcript-routes.js';
import { registerSessionLifecycleAndMutationRoutes } from './sessions/lifecycle-and-mutation-routes.js';
import { registerSessionSidebarRoutes } from './sessions/sidebar-routes.js';

export function registerSessionsRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const sessionCompress = compress();
  authenticated.use('/api/sessions/:key/messages', sessionCompress);
  authenticated.use('/api/sessions/:key/history', sessionCompress);
  authenticated.use('/api/sessions/:key/tool-calls/:toolCallId', sessionCompress);

  // Order matters: static paths (/api/sessions, /stats, /chat-ids, /resolve, /import)
  // and subpath handlers must register before parameterized /api/sessions/:key.
  registerSessionSidebarRoutes(authenticated, deps);
  registerSessionDiscoveryAndConfigRoutes(authenticated, deps);
  registerSessionHistoryAndTranscriptRoutes(authenticated, deps);
  registerSessionLifecycleAndMutationRoutes(authenticated, deps);
}
