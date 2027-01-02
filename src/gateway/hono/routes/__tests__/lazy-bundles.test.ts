import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { registerAgentsRoutes } from '../agents.js';
import { registerChannelRoutes } from '../channels.js';
import { registerCommandsSkillsRoutes } from '../commands-skills.js';
import { getDefinedGatewayRoutes } from '../define-route.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import {
  APP_LAZY_ROUTE_BUNDLES,
  AUTHENTICATED_LAZY_ROUTE_BUNDLES,
  anyOfMatchers,
  exactPaths,
  excludePaths,
  findAppLazyRouteBundle,
  findAuthenticatedLazyRouteBundle,
  prefixPaths,
  resourcePrefixSubpaths,
  resourceSubpaths,
  routeTemplates,
} from '../lazy-bundles.js';
import { registerNotesRoutes } from '../notes.js';
import { registerSecretRequestRoutes } from '../secret-requests.js';
import { registerHostedShareRoutes, registerLocalShareRoutes } from '../shares.js';
import { registerSideChatRoutes } from '../side-chats.js';
import { registerSiteShareRoutes } from '../site-shares.js';

it('routes session schedules without matching retired event-subscriptions paths', () => {
  expect(findAuthenticatedLazyRouteBundle('/api/event-sources')).toBeUndefined();
  expect(findAuthenticatedLazyRouteBundle('/api/sessions/s1/event-subscriptions')).toBeUndefined();
  expect(findAuthenticatedLazyRouteBundle('/api/sessions/s1/schedules')?.id).toBe('chat-schedules');
});

it('loads the media playback ticket issuer through the media bundle', () => {
  expect(findAuthenticatedLazyRouteBundle('/api/media/playback-ticket')?.id).toBe('media');
  expect(findAuthenticatedLazyRouteBundle('/api/media-playback/playback-ticket')?.id).not.toBe('media');
});

it('routes encrypted backup export without capturing neighboring paths', () => {
  expect(findAuthenticatedLazyRouteBundle('/api/backup/export')?.id).toBe('backup');
  expect(findAuthenticatedLazyRouteBundle('/api/backup/restore')?.id).not.toBe('backup');
  expect(findAuthenticatedLazyRouteBundle('/api/backup')?.id).not.toBe('backup');
});

it('routes desktop-power endpoints without capturing neighboring desktop-host routes', () => {
  for (const path of [
    '/api/desktop/power-state',
    '/api/desktop/power-commands/next',
    '/api/desktop/power-commands/req-123/result',
  ]) {
    expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('desktop-power');
  }
  for (const path of [
    '/api/desktop-host/status',
    '/api/desktop/power-state/extra',
    '/api/desktop/power-commands/req-123/other',
  ]) {
    expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('desktop-power');
  }
});

it('routes signal-hooks management endpoints without capturing public push ingress or unrelated paths', () => {
  for (const path of [
    '/api/signal-hooks',
    '/api/signal-hooks/hk_1234',
    '/api/signal-hooks/hk_1234/rotate-secret',
    '/api/signal-hooks/hk_1234/test',
  ]) {
    expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('signal-hooks');
  }
  for (const path of [
    '/api/signals/in/hk_1234',
    '/api/signal-hooks/hk_1234/other',
    '/api/signal-hook/hk_1234',
  ]) {
    expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('signal-hooks');
  }
});

it('routes each ticketed chat attachment type to its existing authenticated bundle', () => {
  expect(findAuthenticatedLazyRouteBundle('/api/media/read')?.id).toBe('media');
  expect(findAuthenticatedLazyRouteBundle('/api/files/space.ZmlsZQ/content')?.id).toBe('files');
  expect(findAuthenticatedLazyRouteBundle('/api/files/space.ZmlsZQ/versions/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/content')?.id).toBe('files');
  expect(findAuthenticatedLazyRouteBundle('/api/notes/note-id/media/attachment-id')?.id).toBe('notes');
  expect(findAuthenticatedLazyRouteBundle('/api/media-read')?.id).not.toBe('media');
});

describe('lazy route bundles', () => {
  it('routes execution-jobs endpoints without capturing neighboring paths', () => {
    for (const path of [
      '/api/execution/environments',
      '/api/execution/jobs',
      '/api/execution/jobs/job-1',
      '/api/execution/jobs/job-1/cancel',
      '/api/execution/jobs/job-1/approvals/apr-1',
      '/api/execution/jobs/job-1/finalize',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('execution-jobs');
    }
    for (const path of [
      '/api/execution',
      '/api/execution/jobs/job-1/other',
      '/api/execution/jobs/job-1/approvals',
      '/api/endpoint-tools/targets/conv-1',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('execution-jobs');
    }
  });

  it('registers task-scoped external actions without reviving the old outbox routes', () => {
    for (const path of ['/api/tasks/t1/external-actions', '/api/tasks/t1/external-actions/a1/decision']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('task-external-actions');
    }
    for (const path of ['/api/tasks/t1/external-actions/a1', '/api/tasks/t1/retry', '/api/outbox', '/api/home']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('task-external-actions');
    }
  });

  it('routes task-orchestration-live endpoints without capturing neighboring task or session routes', () => {
    for (const path of [
      '/api/tasks/t1/live-activity',
      '/api/tasks/t1/worker-history',
      '/api/tasks/t1/worktree/merge',
      '/api/sessions/s1/handoff-back-to-assistant',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('task-orchestration-live');
    }
    for (const path of [
      '/api/tasks/t1',
      '/api/tasks/t1/follow-up',
      '/api/tasks/t1/resume',
      '/api/tasks/t1/cancel',
      '/api/tasks/t1/waits/w1/resolve',
      '/api/tasks/t1/retry',
      '/api/tasks/t1/worktree/other',
      '/api/sessions/s1',
      '/api/sessions/s1/handoff',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('task-orchestration-live');
    }
  });

  it('loads unread session endpoints without capturing neighboring session routes', () => {
    for (const path of ['/api/sessions/unread-summary', '/api/sessions/read-all', '/api/sessions/session-1/read', '/api/sessions/session-1/unread']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('session-unread');
    }
    for (const path of ['/api/sessions/session-1', '/api/sessions/session-1/read/extra', '/api/sessions/session-1/unread/extra', '/api/sessions/read-all-other']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('session-unread');
    }
  });

  it('loads session-authorization endpoints without capturing neighboring session routes', () => {
    for (const path of [
      '/api/sessions/session-1/interaction-policy',
      '/api/sessions/session-1/approvals',
      '/api/sessions/session-1/approvals/grant-1',
      '/api/sessions/session-1/approvals/all',
      '/api/settings/trust-policy',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('session-authorization');
    }
    for (const path of [
      '/api/sessions/session-1',
      '/api/sessions/session-1/input-control',
      '/api/sessions/session-1/interaction-policy/extra',
      '/api/sessions/session-1/approvals/grant-1/extra',
      '/api/settings/trust-policy/extra',
      '/api/settings/other',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('session-authorization');
    }
  });

  it('loads chat-schedules endpoints without capturing neighboring session routes', () => {
    for (const path of [
      '/api/chat-schedules',
      '/api/sessions/session-1/schedules',
      '/api/sessions/session-1/schedules/cs_1',
      '/api/sessions/session-1/schedules/cs_1/activate',
      '/api/sessions/session-1/schedules/cs_1/cancel-draft',
      '/api/sessions/session-1/schedules/cs_1/trigger',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('chat-schedules');
    }
    for (const path of ['/api/chat-schedules/extra', '/api/sessions/session-1', '/api/sessions/session-1/inputs', '/api/sessions/session-1/schedule']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('chat-schedules');
    }
  });

  it('loads async-handles endpoints without capturing neighboring session routes', () => {
    for (const path of [
      '/api/sessions/session-1/async-handles',
      '/api/sessions/session-1/async-handles/handle-1/cancel',
      '/api/sessions/session-1/async-handles/handle-1/dismiss',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('async-handles');
    }
    for (const path of [
      '/api/sessions/session-1',
      '/api/sessions/session-1/async-handles/handle-1',
      '/api/sessions/session-1/async-handles/handle-1/unknown',
      '/api/sessions/session-1/input-control',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('async-handles');
    }
  });

  it('loads the task retry endpoint without capturing neighboring task routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/tasks/task-id/retry')?.id).toBe('task-retry');
    expect(findAuthenticatedLazyRouteBundle('/api/tasks/task-id/commands')?.id).not.toBe('task-retry');
    expect(findAuthenticatedLazyRouteBundle('/api/tasks/task-id/retry/extra')?.id).not.toBe('task-retry');
  });

  it('routes app store endpoints without capturing spaces or installed app details', () => {
    for (const path of [
      '/api/local-apps/store',
      '/api/local-apps/store/install',
      '/api/local-apps/store/morning-brief',
      '/api/local-apps/app-1/upgrade',
      '/api/local-apps/app-1/store',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('local-app-store');
    }
    for (const path of [
      '/api/local-apps/store/morning-brief/extra',
      '/api/local-apps/app-1',
      '/api/local-apps/app-1/bundle/rel-1',
      '/api/local-apps/app-1/development-conversation',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('local-app-store');
    }
  });

  it('routes agent store endpoints without capturing standard agents CRUD or external runtime routes', () => {
    for (const path of [
      '/api/agents/store',
      '/api/agents/store/install',
      '/api/agents/store/pr-reviewer',
      '/api/agents/pr-reviewer/upgrade',
      '/api/agents/pr-reviewer/store',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('agent-store');
    }
    for (const path of [
      '/api/agents',
      '/api/agents/main',
      '/api/agents/pr-reviewer/files',
      '/api/agents/external-runtimes',
      '/api/agents/store/pr-reviewer/extra',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('agents');
    }
  });

  it('loads custom spaces bundle, records, layout, and mobile-refine routes without overlapping space library or local-app development routes', () => {
    for (const path of [
      '/api/spaces/layout',
      '/api/local-apps/promote',
      '/api/local-apps/capture',
      '/api/local-apps/blueprint/import',
      '/api/local-apps/blueprint/fetch-remote',
      '/api/local-apps/mobile-jobs',
      '/api/local-apps/mobile-create',
      '/api/local-apps/app-1/bundle/rel-1',
      '/api/local-apps/app-1/records/expenses',
      '/api/local-apps/app-1/records/expenses/rec-1',
      '/api/local-apps/app-1/records/expenses/rec-1/review',
      '/api/local-apps/app-1/business-handoff',
      '/api/local-apps/app-1/records/sync',
      '/api/local-apps/app-1/records/seed',
      '/api/local-apps/app-1/memory-slices',
      '/api/local-apps/app-1/blueprint/export',
      '/api/local-apps/app-1/share',
      '/api/local-apps/app-1/share/publish',
      '/api/local-apps/app-1/share/policy',
      '/api/local-apps/app-1/share/renew',
      '/api/local-apps/app-1/share/collaborators',
      '/api/local-apps/app-1/share/collaborators/bob@example.com',
      '/api/local-apps/app-1/share/sync',
      '/api/local-apps/app-1/mobile-refine',
      '/api/local-apps/app-1/blueprint/confirm',
      '/api/local-apps/app-1/mobile-publish',
      '/api/local-apps/app-1/mobile-job',
      '/api/local-apps/app-1/quick-settings',
      '/api/local-apps/app-1/rollback',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('local-app-spaces');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/spaces/items')?.id).toBe('space');
    expect(findAuthenticatedLazyRouteBundle('/api/shares')?.id).toBe('shares-local');
    expect(findAuthenticatedLazyRouteBundle('/api/shares/auto')?.id).toBe('shares-hosted');
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/development-conversation')?.id).toBe('local-app-development');
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/share/extra/deep')?.id).not.toBe('local-app-spaces');
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/records/expenses/rec-1/extra')?.id).not.toBe('local-app-spaces');
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/business-handoff/extra')?.id).not.toBe('local-app-spaces');
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/feeds')?.id).not.toBe('local-app-spaces');
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/recipes')?.id).not.toBe('local-app-spaces');
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/decision-packs')?.id).not.toBe('local-app-spaces');
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/shares/sh-1/extra')?.id).not.toBe('local-app-spaces');
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/blueprint/extra')?.id).not.toBe('local-app-spaces');
  });

  it('maps proactive hub endpoints without capturing adjacent or retired RSI paths', () => {
    for (const path of [
      '/api/proactive/inbox',
      '/api/proactive/inbox/item-1/act',
      '/api/proactive/feedback',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('proactive');
    }
    for (const path of [
      '/api/proactive',
      '/api/proactive-other/inbox',
      '/api/proactive/inbox/item-1',
      '/api/proactive/inbox/item-1/act/extra',
      '/api/proactive/feedback/extra',
      '/api/proactive/digests',
      '/api/proactive/briefings',
      '/api/proactive/signals/endpoint',
      '/api/proactive/subscriptions',
      '/api/rsi/candidates',
      '/api/rsi/candidates/cand-1/adopt',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('proactive');
    }
  });
  it('mounts remote MCP, discovery documents, and built-in OAuth endpoints on their own exact paths', () => {
    const bundle = APP_LAZY_ROUTE_BUNDLES.find(candidate => candidate.id === 'mcp-remote');
    expect(bundle?.prefixes).toEqual([
      '/mcp',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-authorization-server',
      '/mcp/oauth',
    ]);
    for (const path of [
      '/mcp',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-authorization-server',
      '/mcp/oauth/jwks',
      '/mcp/oauth/register',
      '/mcp/oauth/authorize',
      '/mcp/oauth/token',
      '/mcp/oauth/revoke',
    ]) {
      expect(bundle?.match(path)).toBe(true);
      expect(bundle?.match(path + '/other')).toBe(false);
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
    expect(bundle?.match('/mcp/other')).toBe(false);
    expect(bundle?.match('/mcp/oauth/unknown')).toBe(false);
  });

  it('isolates the local MCP bridge and MCP server admin routes from outbound MCP routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/bridge')?.id).toBe('mcp-bridge');
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/bridge/other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/servers')?.id).toBe('mcp');
    for (const path of [
      '/api/mcp-server/overview',
      '/api/mcp-server/config',
      '/api/mcp-server/audit',
      '/api/mcp-server/grants/local',
      '/api/mcp-server/grants/local/conn-1',
      '/api/mcp-server/grants/remote',
      '/api/mcp-server/grants/remote/conn-2',
      '/api/mcp-server/oauth-clients/client-1',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('mcp-server-admin');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/mcp-server/grants/local/conn-1/extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/mcp-server/unknown')).toBeUndefined();
  });

  it('routes the mobile catalog through the capability bundle', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/capabilities/mobile-catalog')?.id).toBe('capabilities');
    for (const route of ['skills', 'plugin/id', 'agent/id', 'panel/plugins', 'panel/skills',
      'panel/connections', 'panel/agents', 'panel/channels']) {
      expect(findAuthenticatedLazyRouteBundle('/api/capabilities/mobile-actions/' + route)?.id).toBe('capabilities');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/capabilities-other/mobile-catalog')).toBeUndefined();
  });

  it('maps p2p-link endpoints cleanly without capturing adjacent prefixes', () => {
    for (const path of [
      '/api/p2p-link/status',
      '/api/p2p-link/peers',
      '/api/p2p-link/start',
      '/api/p2p-link/stop',
      '/api/p2p-link/network-changed',
      '/api/p2p-link/peers/register',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('p2p-link');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/p2p-link-other/status')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/tunnel/status')?.id).toBe('tunnel');
    expect(findAuthenticatedLazyRouteBundle('/api/exposure/status')?.id).toBe('exposure');
  });

  it('routes file versions through the authenticated files bundle', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/files/spaces/workspace/upload')?.id).toBe('files');
    expect(findAuthenticatedLazyRouteBundle('/api/files-other/spaces/workspace/upload')?.id).not.toBe('files');
    expect(findAuthenticatedLazyRouteBundle('/api/files/file-id/versions')?.id).toBe('files');
    expect(findAuthenticatedLazyRouteBundle('/api/files/file-id/versions/version-id/content')?.id).toBe('files');
    expect(findAuthenticatedLazyRouteBundle('/api/files-other/file-id/versions')?.id).not.toBe('files');
  });

  it('maps music jobs and their audio under authenticated routes', () => {
    const jobs = '/api/music-generation/sessions/session/jobs';
    const audio = `${jobs}/${'a'.repeat(64)}/audio`;
    expect(findAuthenticatedLazyRouteBundle('/api/music-generation/settings')?.id).toBe('music-generation');
    expect(findAuthenticatedLazyRouteBundle('/api/music-generation/settings/credentials/mureka-global')?.id).toBe('music-generation');
    expect(findAuthenticatedLazyRouteBundle('/api/music-generation/settings/credentials/tencent-mps')?.id).toBe('music-generation');
    expect(findAuthenticatedLazyRouteBundle('/api/music-generation/settings/credentials/mureka-global/extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle(jobs)?.id).toBe('music-generation');
    expect(findAuthenticatedLazyRouteBundle(audio)?.id).toBe('music-generation');
    expect(findAuthenticatedLazyRouteBundle(`${audio}/extra`)).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle(`${jobs}/other/audio`)).toBeUndefined();
  });

  it('maps conversation video jobs and their media without capturing nearby routes', () => {
    for (const path of ['/api/video-generation/settings', '/api/video-generation/sessions/session/jobs', '/api/video-generation/sessions/session/jobs/confirm-draft', '/api/video-generation/sessions/session/jobs/job/video']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('video-generation');
    }
    for (const path of ['/api/media/read', '/api/video-generation/settings/extra', '/api/video-generation/sessions/session/jobs/job', '/api/video-generation/sessions/session/jobs/job/video/extra']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('video-generation');
    }
  });

  it('maps TUI session controls without capturing neighboring routes', () => {
    for (const path of ['/api/tui/manage', '/api/tui/side', '/api/tui/sessions/id/search', '/api/tui/sessions/id/side', '/api/tui/sessions/id/checkpoints', '/api/tui/sessions/id/checkpoints/turn-1/diff', '/api/tui/sessions/id/rewind', '/api/tui/sessions/id/jobs/job/resize', '/api/tui/sessions/id/jobs/job/terminal-ticket', '/api/tui/sessions/id/subagents/child/steer', '/api/tui/sessions/id/subagents/child/resume', '/api/tui/sessions/id/subagents/child/transcript', '/api/tui/startup-resources', '/api/tui/diff', '/api/tui/capabilities/skills', '/api/tui/capabilities/mcp', '/api/tui/capabilities/plugins', '/api/tui/sessions/id/policy', '/api/tui/sessions/id/jobs',
      '/api/tui/sessions/id/jobs/job', '/api/tui/sessions/id/jobs/job/stop', '/api/tui/sessions/id/jobs/job/stdin',
      '/api/tui/sessions/id/subagents', '/api/tui/sessions/id/subagents/child', '/api/tui/sessions/id/subagents/child/stop']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('tui');
    }
    for (const path of ['/api/tui-other', '/api/tui/diff/extra', '/api/tui/sessions/id/policy/extra', '/api/tui/sessions/id/jobs/job/stop/extra', '/api/tui/sessions/id/side/extra', '/api/tui/sessions/id/rewind/extra', '/api/tui/sessions/id/checkpoints/turn-1/restore', '/api/tui/sessions/id/jobs/job/terminal-ticket/extra']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('tui');
    }
  });
  it('routes app development handoffs without capturing previews or other app routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app/development-conversation')?.id).toBe('local-app-development');
    for (const path of ['/api/local-apps/app', '/api/local-apps/app/validate', '/api/local-apps/app/development-conversation/extra', '/api/local-apps/preview/token/draft/ui/index.html']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('local-app-development');
    }
  });
  it('routes preview leases separately from installed capabilities and public assets', () => {
    for (const path of ['/api/local-app-previews/app/sessions', '/api/local-app-previews/sessions/lease', '/api/local-app-previews/sessions/lease/requests']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('local-app-previews');
    }
    for (const path of ['/api/local-app-previews/app/sessions/extra', '/api/local-app-previews/sessions/lease/requests/extra', '/api/local-apps/preview/token/draft/ui/index.html', '/api/local-app-capabilities/catalog']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('local-app-previews');
    }
  });
  it('keeps Local App catalog, grants and resource options in their owning bundles', () => {
    for (const path of ['/api/local-app-capabilities/catalog', '/api/local-app-capabilities/app', '/api/local-app-capabilities/app/xopc.notes.get/invocations', '/api/local-app-capabilities/app/runs/run/events']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('local-app-capabilities');
    }
    for (const path of ['/api/extensions/app/ui-grant', '/api/extensions/app/resource-options', '/api/extensions/app/access-audit', '/api/extensions/app/automation-proposals/proposal', '/api/extensions/app/automation-proposals/proposal/review', '/api/extensions/app/resource-requests/request', '/api/extensions/app/resource-requests/request/review']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('auth-registry-extensions');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/local-app-capabilities/app/resource-requests/request')?.id).not.toBe('local-app-capabilities');
    expect(findAuthenticatedLazyRouteBundle('/api/local-app-capabilities/app/resource-options')?.id).not.toBe('local-app-capabilities');
    expect(findAuthenticatedLazyRouteBundle('/api/local-app-capabilities/app/runs/run/events/extra')?.id).not.toBe('local-app-capabilities');
  });
  it('maps device host enrollment independently', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/hosts/enrollment')?.id).toBe('device-hosts');
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/hosts/enrollment/extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/hosts-other/enrollment')).toBeUndefined();
  });

  it('maps task target routes without capturing adjacent routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/targets/id')?.id).toBe('device-targets');
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/device-connections')?.id).toBe('device-connections');
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/device-connections/folders')?.id).toBe('device-connections');
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/device-connections/capabilities')?.id).toBe('device-connections');
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/device-connections/capabilities/other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/device-connections/chat')?.id).toBe('device-connections');
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/device-connections/folders/other')).toBeUndefined();
    for (const path of ['/api/endpoint-tools/targets', '/api/endpoint-tools/targets/id/extra', '/api/endpoint-tools/targets-other/id']) expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
  });
  it('routes provider catalogs and admission without capturing adjacent endpoint routes', () => {
    for (const path of ['/api/endpoint-tools/providers', '/api/endpoint-tools/providers/admission', '/api/endpoint-tools/provider-operations/id',
      '/api/endpoint-tools/artifact-transfers', '/api/endpoint-tools/artifact-transfers/id', '/api/endpoint-tools/invocations/id/artifact',
      '/api/endpoint-tools/delegations', '/api/endpoint-tools/delegations/id', '/api/endpoint-tools/interactions/id']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('device-providers');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/provider-operations/id/extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/invocations/id/artifact/extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/delegations/id/extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/interactions/id/extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/providers-other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/providers/admission/extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/compatibility')?.id).toBe('endpoint-compatibility');
    const sampleSha = 'a'.repeat(64);
    expect(findAuthenticatedLazyRouteBundle(`/api/endpoint-tools/artifacts/${sampleSha}/download-grant`)?.id).toBe('endpoint-artifact-grants');
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/artifacts/not-a-sha/download-grant')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle(`/api/endpoint-tools/artifacts/${sampleSha}/download-grant/extra`)).toBeUndefined();
  });
  it('maps independent desktop discovery and pairing without capturing chat or nearby routes', () => {
    for (const path of ['/api/desktop-host/execution', '/api/desktop-host/operations', '/api/desktop-host/operations/operation-id', '/api/desktop-host/operations/operation-id/review', '/api/desktop-host/devices/device-id/execution']) expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('desktop-host');
    for (const path of ['/api/desktop-host/operations/operation-id/extra', '/api/desktop-host/operations/operation-id/review/extra', '/api/desktop-host/execution/extra', '/api/desktop-host/devices/device-id/execution/extra', '/api/desktop-host/execution-other']) expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('desktop-host');
    for (const path of ['/api/desktop-host/compatibility', '/api/desktop-host/pairing-setups', '/api/desktop-host/observation', '/api/desktop-host/devices/device-id/observation', '/api/desktop-host/status', '/api/desktop-host/screen', '/api/desktop-host/devices/device-id/screen']) expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('desktop-host');
    for (const path of ['/api/desktop-chat/bootstrap', '/api/desktop-host/compatibility/extra', '/api/desktop-host-other/compatibility', '/api/device-pairing/setups', '/api/desktop-host/devices/device-id/observation/extra', '/api/desktop-host/devices/device-id/control']) expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('desktop-host');
    for (const path of ['/api/desktop-host/status/extra', '/api/desktop-host/devices/device-id/screen/extra', '/api/desktop-host/screen-other']) expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('desktop-host');
  });

  it('does not register the retired desktop chat API', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/desktop-chat/bootstrap')).toBeUndefined();
  });
  it('maps session input control without capturing input and transcript routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/input-control')?.id).toBe('session-input-control');
    for (const path of ['/api/sessions/id/inputs', '/api/sessions/id/input-control/extra', '/api/sessions/id/input-state']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('session-input-control');
    }
  });
  it('maps secret requests routes without capturing nearby session or root routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/secret-requests')?.id).toBe('secret-requests');
    expect(findAuthenticatedLazyRouteBundle('/api/secret-requests/req-1/responses')?.id).toBe('secret-requests');
    for (const path of [
      '/api/sessions/id/secret-requests/extra',
      '/api/sessions/id/inputs',
      '/api/secret-requests/req-1',
      '/api/secret-requests/req-1/responses/extra',
      '/api/secret-requests-other/req-1/responses',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('secret-requests');
    }
  });
  it('routes secure conversational MCP setup without capturing nearby paths', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/setup/goal-id')?.id).toBe('mcp');
    expect(findAuthenticatedLazyRouteBundle('/mcp-setup/callback/goal-id')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/setup/conversations/session-id')?.id).toBe('mcp');
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/setup/conversations/session-id/extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/setup-other/goal-id')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/setup/goal-id/extra')).toBeUndefined();
  });
  it('maps authorized location sharing separately from read-only environment routes', () => {
    for (const path of ['/api/user-context/environment/location-shares', '/api/user-context/environment/location-shares/id', '/api/user-context/environment/location-shares/id/samples'])
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('location-sharing');
    expect(findAuthenticatedLazyRouteBundle('/api/user-context/environment/location-shares-other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/user-context/environment/location-shares/id/other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/user-context/environment/reports')).toBeUndefined();
    for (const path of ['/api/phone/devices/id/environment', '/api/phone/devices/id/environment/cleanup', '/api/phone/status', '/api/phone/setup']) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
  });
  it('maps per-endpoint environment paths without capturing neighboring namespaces', () => {
    for (const path of ['/api/user-context/environment',
      '/api/user-context/environment/endpoints/phone']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('endpoint-environment');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/user-context/environment/heartbeats')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/user-context/environment-other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/user-context/environment/reports/extra')).toBeUndefined();
  });
  it('maps Browser guided setup before general browser routes without capturing neighboring shapes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/browser/setup')?.id).toBe('browser-setup');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/setup-other')?.id).not.toBe('browser-setup');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/status')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/profile/clear-site')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/profile/reset-managed')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser-other/profile/reset-managed')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser/playbooks')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/playbooks/pb-1')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/chrome-attach/discover')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/chrome-attach/open-debug-page')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser-other/chrome-attach/open-debug-page')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser-other/playbooks')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser-profile/clear-site')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/conv-1/viewport')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/conv-1/pause-grace')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/conv-1/recover-assistance')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/conv-1/stop')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/conv-1/focus-window')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser-other/managed/conv-1/focus-window')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser/extension/conv-1/assistance')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/extension/conv-1/handback')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/extension/conv-1/focus')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/extension/conv-1/resume')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser-other/extension/conv-1/focus')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser-other/extension/conv-1/handback')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser-other/managed/conv-1/viewport')).toBeUndefined();
  });
  it('maps runtime tool management without capturing neighboring prefixes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/runtime-tools/status')?.id).toBe('runtime-tools');
    expect(findAuthenticatedLazyRouteBundle('/api/runtime-tools-other/status')).toBeUndefined();
  });
  it('maps provider setup preview and apply through the models bundle', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/mobile/model-settings')?.id).toBe('mobile-model-settings');
    expect(findAuthenticatedLazyRouteBundle('/api/mobile/model-settings-other')?.id).not.toBe('mobile-model-settings');
    expect(findAuthenticatedLazyRouteBundle('/api/providers/meta')?.id).toBe('models');
    expect(findAuthenticatedLazyRouteBundle('/api/providers-other/meta')).toBeUndefined();
    for (const path of ['/api/models/setup/qwen-token-plan-cn', '/api/models/setup/xopc-cloud/preview', '/api/models/setup/xiaomi-token-plan-cn/apply']) expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('models');
    expect(findAuthenticatedLazyRouteBundle('/api/models-setup/xopc-cloud')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/global-defaults')?.id).not.toBe('models');
  });
  it('maps next turn suggestions without capturing adjacent session endpoints', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/next-turn-suggestion')?.id).toBe('next-turn-suggestions');
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/next-turn-suggestion-feedback')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/next-turn-suggestion-other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/inputs')?.id).not.toBe('next-turn-suggestions');
  });
  it('maps single-call device authorization routes without capturing adjacent devices', () => {
    for (const path of ['/api/endpoint-tools/target-authorizations', '/api/endpoint-tools/target-authorizations/grant']) expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('device-authorizations');
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/target-authorizations-extra')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/devices/id')?.id).toBe('device-settings');
  });
  it('does not register retired recording and workflow bundles', () => {
    for (const path of ['/api/browser/recordings/availability', '/api/browser/recordings/control', '/api/browser/automations', '/api/browser/automations/id/test', '/api/browser/automation-runs']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('browser');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/browser/setup')?.id).toBe('browser-setup');
  });
  it('maps tracing routes without capturing usage or neighboring paths', () => {
    for (const path of [
      '/api/observability/tracing/settings',
      '/api/observability/tracing/status',
      '/api/observability/tracing/langfuse/credentials',
      '/api/observability/tracing/langfuse/credentials/publicKey/reveal',
      '/api/observability/tracing/langfuse/credentials/secretKey/reveal',
      '/api/observability/tracing/langfuse/test',
      '/api/observability/traces',
      '/api/observability/traces/prune',
      '/api/observability/traces/id',
      '/api/observability/traces/id/export',
      '/api/observability/workbench/runs',
      '/api/observability/workbench/runs/0123456789abcdef0123456789abcdef',
      '/api/observability/workbench/by-run/run-123',
      '/api/observability/workbench/blobs',
      '/api/observability/workbench/conversations/conv-1/agents',
      '/api/observability/workbench/conversations/conv-1/subagents/child-1/stop',
      '/api/observability/workbench/feedback',
    ]) expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('observability');
    expect(findAuthenticatedLazyRouteBundle('/api/observability-other/traces')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/observability-workbench/runs')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/usage/traces/id')?.id).toBe('usage');
  });
  it('maps Cloud onboarding to models without capturing neighboring routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/models/cloud-onboarding')?.id).toBe('models');
    expect(findAuthenticatedLazyRouteBundle('/api/models-cloud-onboarding')).toBeUndefined();
  });
  it('maps user avatar and self-config routes without capturing retired setup scene paths', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/user-context/avatar')?.id).toBe('user-avatar');
    expect(findAuthenticatedLazyRouteBundle('/api/user-context/avatar-other')).toBeUndefined();
    for (const path of [
      '/api/self-config/inspect',
      '/api/self-config/changes',
      '/api/self-config/changes/chg-1/rollback',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('self-config');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/setup/models')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/self-config-other')).toBeUndefined();
  });
  it('maps personal Agent routes without catching neighboring paths', () => {
    for (const path of ['/api/assistant', '/api/assistant/unread', '/api/assistant/read', '/api/assistant/onboarding', '/api/assistant/profile', '/api/assistant/conversation/reset', '/api/assistant/avatar', '/api/assistant/activity']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('assistant');
    }
    for (const path of ['/api/proactivity/settings', '/api/proactivity/outreach/outreach-id/provenance', '/api/proactivity/outreach/outreach-id/feedback', '/api/proactivity/attention/thread-id', '/api/proactivity/interests', '/api/proactivity/attention/thread-id/strategy/rollback']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('proactivity');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/assistant-other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/proactivity-other')).toBeUndefined();
  });
  it('leaves the eagerly registered execution detail route to sessions', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/execution-detail')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/execution-detail-other')).toBeUndefined();
  });
  it('leaves the eagerly registered tool call detail route to sessions without lazy-bundle overlap', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/tool-calls/tc-1')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/tool-calls')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/id/tool-calls/tc-1/extra')).toBeUndefined();
  });
  it('maps usage routes without capturing neighboring paths', () => {
    for (const path of ['/api/usage/summary', '/api/usage/events', '/api/usage/events/id', '/api/usage/traces/trace']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('usage');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/usage-other')).toBeUndefined();
  });
  it('maps chat-starters routes and does not register retired workbench routes', () => {
    for (const path of [
      '/api/chat/welcome-readiness',
      '/api/chat/starters',
      '/api/chat/starters/feedback',
      '/api/chat/starters/refresh',
    ]) expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('chat-starters');
    for (const path of [
      '/api/chat/other',
      '/api/chat/starters/feedback/extra',
      '/api/home',
      '/api/home/starters',
      '/api/home/welcome-readiness',
      '/api/outbox',
      '/api/spaces/glances',
      '/api/tasks/overnight-templates',
    ]) expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
  });
  it('maps native extension routes without capturing unrelated prefixes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/servers/plugin_demo/oauth/callback')).toBeUndefined();
    for (const path of ['/api/extensions/native/config', '/api/extensions/native/activation']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('auth-registry-extensions');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/marketplace')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/extensions-other/native/activation')).toBeUndefined();
  });
  it('maps local app capability endpoints without intercepting management routes', () => {
    for (const path of ['/api/local-app-capabilities/ext', '/api/local-app-capabilities/ext/xopc.notes.get/invocations']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('local-app-capabilities');
    }
    for (const path of ['/api/local-app-capabilities-other/ext', '/api/local-apps/ext', '/api/local-app-capabilities/ext/grant']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('local-app-capabilities');
    }
  });
  it('keeps draft and preview adapters in their authenticated domain bundles', () => {
    for (const path of ['/api/automation-runs', '/api/automation-runs/product-events', '/api/automation-runs/run-1', '/api/automation-runs/run-1/read', '/api/automations/draft', '/api/automations/simulate', '/api/automations/ideas', '/api/automations/ideas/feedback', '/api/automations/ideas/activate', '/api/automations/ideas/refresh', '/api/automation-runs/run/repair-draft', '/api/automation-events', '/api/automation-events/event-1/replay', '/api/automation-deliveries', '/api/automation-deliveries/run-1/gateway_event/retry']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('automations');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/notes/note/chat')?.id).toBe('notes');
    for (const path of ['/api/automations-other/draft', '/api/automations-other/ideas', '/api/automation-runs-other', '/api/notes-other/note/chat']) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
  });
  it('does not intercept eagerly registered chat preview routes', () => {
    for (const path of [
      '/api/chat-previews/id',
      '/api/chat-previews/id/state',
      '/api/chat-previews/id/submit',
      '/api/chat-previews/id/revisions/hash',
      '/api/chat-previews/id/fix-guidance',
      '/api/chat-previews/id/promote',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
  });
  it('does not intercept eagerly registered project pin adapters', () => {
    for (const path of ['/api/projects/id/pin', '/api/projects/id/unpin']) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
    expect(findAuthenticatedLazyRouteBundle('/api/projects-other/id/pin')).toBeUndefined();
  });
  it('separates operation invocation from the connector marketplace', () => {
    for (const path of ['/api/capabilities/operations', '/api/capabilities/operations/xopc.notes.get', '/api/capabilities/operations/xopc.notes.get/invocations']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('capability-operations');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/capabilities/connectors')?.id).toBe('capabilities');
    expect(findAuthenticatedLazyRouteBundle('/api/capabilities/connectors/recommended')?.id).toBe('capabilities');
    for (const action of ['available', 'gesture', 'request']) {
      expect(findAuthenticatedLazyRouteBundle('/api/connectors/managed/slack-private/' + action)?.id).toBe('slack-private');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/connectors/managed/slack-private-other')?.id).toBe('connectors');
    expect(findAuthenticatedLazyRouteBundle('/api/connectors/installed')?.id).toBe('connectors');
    expect(findAuthenticatedLazyRouteBundle('/api/capabilities/operations-other')?.id).not.toBe('capability-operations');
  });
  it('maps CLI authorization, accounts and policy routes', () => {
    for (const path of ['/api/connectors/executions/id/artifact', '/api/connectors/feishu-workspace/executions', '/api/connectors/feishu-workspace/accounts', '/api/connectors/feishu-workspace/authorizations', '/api/connectors/feishu-workspace/policy', '/api/connectors/authorizations/id', '/api/connectors/authorizations/id/cancel', '/api/connectors/authorizations/id/artifact', '/api/connectors/accounts/id']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('connectors');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/connectors-other')).toBeUndefined();
  });
  it('routes Memory 2.0 Markdown API paths without overlapping memory-learning or memory-maintenance', () => {
    for (const path of [
      '/api/memory/tree',
      '/api/memory/docs/profile',
      '/api/memory/docs/project-xopc/patch',
      '/api/memory/docs/project-xopc/raw',
      '/api/memory/quick-correct',
      '/api/memory/search',
      '/api/memory/revisions',
      '/api/memory/revisions/rev-1/revert',
      '/api/memory/consolidate',
      '/api/memory/reindex',
      '/api/memory/debug-recall',
      '/api/memory/feedback',
      '/api/memory/settings',
      '/api/memory/export',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('memory-v2');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/memory-other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/memory-learning/status')?.id).toBe('user-model');
    expect(findAuthenticatedLazyRouteBundle('/api/memory-maintenance/runs')).toBeUndefined();
  });

  it('maps user-model and memory-learning routes without intercepting neighboring or retired paths', () => {
    for (const path of [
      '/api/user-model',
      '/api/user-model/settings',
      '/api/user-model/profile',
      '/api/user-model/goals',
      '/api/user-model/priorities/id',
      '/api/memory-learning/status',
      '/api/memory-learning/jobs/id',
      '/api/memory-learning/rebuild',
      '/api/memory-learning/owner-identities',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('user-model');
    }
    for (const path of ['/api/user-model-other', '/api/knowledge-memory', '/api/knowledge-memory/id', '/api/memory-learning-other']) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
  });

  it('does not register retired scene routes', () => {
    for (const path of ['/api/scenes/templates', '/api/scenes/activations', '/api/scenes/preferences']) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
  });

  it('maps connector account management without swallowing nearby paths', () => {
    for (const path of ['/api/connectors/composio/accounts/account-1', '/api/connectors/composio/setup-status', '/api/connectors/composio/authorizations/attempt-1', '/api/connectors/composio/backends/backend-1']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('connectors');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/connectors-other')).toBeUndefined();
  });
  it('maps device settings without intercepting revoke or device list', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/devices/phone')?.id).toBe('device-settings');
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/devices/revoke')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/devices')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/devices-other/phone')).toBeUndefined();
  });
  it('maps the compatibility preflight without intercepting endpoint core routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/endpoint-tools/compatibility')?.id).toBe('endpoint-compatibility');
    for (const path of ['/api/endpoint-tools/principals', '/api/endpoint-tools/invocations', '/api/endpoint-tools/compatibility-other']) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
  });
  it('maps every import route family without swallowing nearby paths', () => {
    for (const path of ['/api/imports/sources', '/api/imports/sources/codex/scan', '/api/imports/sources/claude-code/scan', '/api/imports/inventories/id', '/api/imports/inventories/id/items/item/preview', '/api/imports/runs', '/api/imports/runs/id']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('imports');
    }
    for (const path of ['/api/imports-other', '/api/import', '/api/migrations']) expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('imports');
  });
  it('does not route retired project understanding, space share, or migrations endpoints', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/projects/example/understanding')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/shares')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/local-apps/app-1/shares/sh-1')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/migrations/status')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/migrations/apply')).toBeUndefined();
  });
  it('maps note recordings under notes and does not load retired discussion routes', () => {
    for (const path of [
      '/api/notes/note-1/recordings',
      '/api/notes/note-1/recordings/rec-1/stream-ticket',
      '/api/notes/note-1/recordings/rec-1/finish',
      '/api/notes/note-1/recordings/rec-1/audio',
      '/api/notes/note-1/recordings/rec-1',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('notes');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/notes/note-1/hosted-publications')?.id).not.toBe('notes');
    for (const retired of ['/api/discussions', '/api/discussions/id', '/api/discussion-capture/settings', '/api/discussion-capture/preflight']) {
      expect(findAuthenticatedLazyRouteBundle(retired)).toBeUndefined();
    }
  });
  it('maps browser sessions without swallowing browser control routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/browser-session')?.id).toBe('browser-session');
    expect(findAuthenticatedLazyRouteBundle('/api/tunnel/browser-sessions')?.id).toBe('tunnel');
    expect(findAuthenticatedLazyRouteBundle('/api/tunnel/reconnect')?.id).toBe('tunnel');
    expect(findAuthenticatedLazyRouteBundle('/api/browser-session/tunnel')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser-sessions')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser/tab-bindings')?.id).not.toBe('browser-session');
  });
  it('does not load retired proactive endpoints', () => {
    for (const path of ['/api/proactive/metrics', '/api/proactive/presence', '/api/proactive/digests/id', '/api/proactive/follow-ups', '/api/proactive/follow-ups/sources', '/api/proactive/follow-ups/id', '/api/proactive/overview', '/api/proactive/delegations', '/api/proactive/subscriptions/id/check', '/api/proactive/web-push/probes', '/api/proactive/web-push/probes/id/opened', '/api/proactive/web-push/subscriptions/id/test', '/api/proactive/preferences', '/api/inbox/judgments', '/api/inbox/judgments/changes', '/api/inbox/judgments/card/actions', '/api/internal/proactive/health']) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
    expect(findAuthenticatedLazyRouteBundle('/api/inbox/other')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/proactive-other')).toBeUndefined();
  });
  it('keeps chat-critical routes off the lazy registry', () => {
    const paths = [
      '/api/status',
      '/api/realtime/tickets',
      '/api/sessions/example/inputs',
      '/api/sessions/example/materialize',
      '/api/sessions/example/input-receipts/client-message-id',
      '/api/sessions/example/preparation/retry',
      '/api/sessions/example/turns/turn-1/replace',
      '/api/send',
    ];
    for (const path of paths) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
  });

  it('maps admin routes to lazy bundles', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/config')?.id).toBe('config');
    expect(findAuthenticatedLazyRouteBundle('/api/logs')?.id).toBe('logs');
    expect(findAuthenticatedLazyRouteBundle('/api/support/report')?.id).toBe('support');
    expect(findAuthenticatedLazyRouteBundle('/api/extensions')?.id).toBe('auth-registry-extensions');
    expect(findAuthenticatedLazyRouteBundle('/api/automations/abc')?.id).toBe('automations');
    expect(findAuthenticatedLazyRouteBundle('/api/capabilities/connectors')?.id).toBe('capabilities');
  });

  it('loads the config bundle for listener and CORS candidates without swallowing gateway methods', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/gateway/cors-origin-candidates')?.id).toBe('config');
    expect(findAuthenticatedLazyRouteBundle('/api/gateway/cors-origin-candidates-preview')?.id).toBe('extension-gateway');
  });

  it('does not register retired knowledge-memory routes', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/knowledge-memory/item-1/review')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/knowledge-memory-other/item-1/review')).toBeUndefined();
  });

  it('routes all voice endpoints including voice models to the voice bundle without swallowing neighbors', () => {
    for (const path of ['/api/voice/catalog', '/api/voice/catalog/refresh', '/api/voice/selection', '/api/voice/boson', '/api/voice/boson/reveal-api-key', '/api/voice/models', '/api/voice/providers', '/api/voice/realtime/sessions/cancel']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('voice');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/voice-other/boson/reveal-api-key')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/agents')?.id).toBe('agents');
  });

  it('routes browser install SSE streams to browser-install, not the broader browser bundle', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/browser/playwright/install/stream')?.id).toBe(
      'browser-install',
    );
    expect(findAuthenticatedLazyRouteBundle('/api/browser/playwright/install/cancel')?.id).toBe(
      'browser-install',
    );
    // Non-stream browser settings (doctor / launch / CDP / remote) live in the
    // `browser` bundle — separate from `config` so the giant config patcher
    // does not load when the UI is only inspecting the extension status.
    expect(findAuthenticatedLazyRouteBundle('/api/browser/playwright/doctor')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/status')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/test')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/extension/install')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/extension/archive')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/tabs')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/preview/request-1/snapshot')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/preview/session-1')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/preview/session-1/outcome-thumbnail')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browserish/preview/session-1/outcome-thumbnail')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/session-1/frame')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/session-1/takeover')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/session-1/heartbeat')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/session-1/release')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/session-1/handback')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browser/managed/session-1/input')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browserish/managed/session-1/takeover')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browserish/preview/session-1')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/browser/tab-bindings/session-1')?.id).toBe('browser');
    expect(findAuthenticatedLazyRouteBundle('/api/browserish/tab-bindings/session-1')).toBeUndefined();
  });

  it('routes MCP resources through the MCP bundle without capturing nearby paths', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/resources')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/servers/docs/unknown')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/servers')?.id).toBe('mcp');
    expect(findAuthenticatedLazyRouteBundle('/api/mcpish/resources')).toBeUndefined();
  });

  it('routes image generation APIs to models, not agents', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/image-generation/catalog')?.id).toBe('image-generation');
    expect(findAuthenticatedLazyRouteBundle('/api/image-generation/default')?.id).toBe('image-generation');
    expect(findAuthenticatedLazyRouteBundle('/api/image-generation/default/setup')?.id).toBe('image-generation');
    expect(findAuthenticatedLazyRouteBundle('/api/agents/main/image-generation')?.id).toBe('image-generation');
    expect(findAuthenticatedLazyRouteBundle('/api/agents')?.id).toBe('agents');
    expect(findAuthenticatedLazyRouteBundle('/api/agents/external-runtimes')?.id).toBe('agents');
    expect(findAuthenticatedLazyRouteBundle('/api/agents/external-runtimes/probe')?.id).toBe('agents');
  });

  it('routes gateway auth secret reveal to config, not extension-gateway', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/gateway/reveal-auth-secret/token')?.id).toBe('config');
    expect(findAuthenticatedLazyRouteBundle('/api/gateway/reveal-auth-secret')?.id).toBe('config');
    expect(findAuthenticatedLazyRouteBundle('/api/gateway/some-method')?.id).toBe('extension-gateway');
  });

  it('routes search api key reveal to config', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/tools/web/reveal-search-api-key')?.id).toBe('config');
  });

  it('routes session workspace trust to the commands and skills bundle', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/chat/workspace-trust')?.id).toBe('commands-skills');
  });

  it('routes session share APIs to the shares-hosted bundle and drops retired local session share routes', () => {
    const paths = [
      '/api/sessions/agent%3Amain%3Achat/share-preview',
      '/api/sessions/agent%3Amain%3Achat/hosted-shares',
      '/api/sessions/agent%3Amain%3Achat/hosted-shares/share-1/refresh',
    ];
    for (const path of paths) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('shares-hosted');
    }
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/agent%3Amain%3Achat/shares')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/example/inputs')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/example/checkpoints/turn-1/diff')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/example/checkpoints/turn-1/restore')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/sessions/example/shares-extra')).toBeUndefined();
  });

  it('routes hosted publication APIs to shares-hosted and blocks local shares in Cloud Cell', () => {
    const paths = [
      '/api/shares/auto',
      '/api/hosted-publications',
      '/api/hosted-publications/capabilities',
      '/api/hosted-publications/files',
      '/api/hosted-publications/static-sites',
      '/api/hosted-publications/pub-1/renew',
      '/api/notes/note-1/hosted-publications',
      '/api/notes/note-1/hosted-publications/publication-1/refresh',
    ];
    for (const path of paths) {
      const bundle = findAuthenticatedLazyRouteBundle(path);
      expect(bundle?.id).toBe('shares-hosted');
      expect(bundle?.blockedInCloudCell).toBeUndefined();
    }
    expect(findAuthenticatedLazyRouteBundle('/api/shares')?.blockedInCloudCell).toBeDefined();
    expect(findAuthenticatedLazyRouteBundle('/api/site-shares')?.blockedInCloudCell).toBeDefined();
    expect(findAuthenticatedLazyRouteBundle('/api/notes/note-1')?.id).toBe('notes');
    expect(findAuthenticatedLazyRouteBundle('/api/notes/tag-summaries')?.id).toBe('notes');
    expect(findAuthenticatedLazyRouteBundle('/api/notes/note-1/backlinks')?.id).toBe('notes');
    expect(findAuthenticatedLazyRouteBundle('/api/notes-other/tag-summaries')).toBeUndefined();
  });

  it('routes models-json config endpoints to the models bundle', () => {
    // /api/models-json is `/api/models` + `-json`, not `/api/models/...`,
    // so the prefix matcher needs an explicit entry. Without it the
    // models settings panel sees a 404 on every load.
    expect(findAuthenticatedLazyRouteBundle('/api/models-json')?.id).toBe('models');
    expect(findAuthenticatedLazyRouteBundle('/api/models-json/validate')?.id).toBe('models');
    expect(findAuthenticatedLazyRouteBundle('/api/models-json/reload')?.id).toBe('models');
    expect(findAuthenticatedLazyRouteBundle('/api/models-json/test-api-key')?.id).toBe('models');
    expect(findAuthenticatedLazyRouteBundle('/api/capabilities/readiness')?.id).toBe('models');
  });

  it('routes MCP tool discovery without matching unrelated paths', () => {
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/servers/docs/tools')?.id).toBe('mcp');
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/servers/docs/tools/execute')).toBeUndefined();
    expect(findAuthenticatedLazyRouteBundle('/api/mcp/servers-extra')).toBeUndefined();
  });

  it('routes MCP connection probes and authorization attempts', () => {
    for (const path of ['/api/mcp/servers/docs/probe', '/api/mcp/servers/docs/auth', '/api/mcp/auth/attempt', '/api/mcp/auth/attempt/redirect']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('mcp');
    }
    for (const path of ['/api/mcp/auth', '/api/mcp/auth/attempt/extra', '/api/mcp/servers/docs/auth/extra', '/api/mcp/authentication/attempt']) {
      expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
    }
  });

  it('has unique bundle ids', () => {
    const ids = AUTHENTICATED_LAZY_ROUTE_BUNDLES.map((bundle) => bundle.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

it('routes MCP draft testing, OAuth, tools, deletion and commit without overlapping unrelated routes', () => {
  for (const path of ['/api/mcp/servers/docs', '/api/mcp/drafts', '/api/mcp/drafts/id', '/api/mcp/drafts/id/probe', '/api/mcp/drafts/id/auth', '/api/mcp/drafts/id/auth/redirect', '/api/mcp/drafts/id/commit', '/api/mcp/drafts/id/tools']) {
    expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('mcp');
  }
  for (const path of ['/api/mcp/drafts-extra', '/api/mcp/drafts/id/extra', '/api/mcp/drafts/id/commit/extra', '/api/mcp/drafts/id/auth/extra']) {
    expect(findAuthenticatedLazyRouteBundle(path)).toBeUndefined();
  }
});

it('maps task configuration conversations without matching neighboring automation prefixes', () => {
  for (const path of ['/api/automations/configuration-conversations', '/api/automations/configuration-conversations/session-id']) {
    expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('automations');
  }
  expect(findAuthenticatedLazyRouteBundle('/api/automations-other/configuration-conversations')).toBeUndefined();
});

it('keeps purpose-authenticated stop receipts outside owner/device-token lazy routes', () => {
  expect(findAuthenticatedLazyRouteBundle('/api/device-auth/execution-stops')).toBeUndefined();
  expect(findAuthenticatedLazyRouteBundle('/api/device-auth/execution-stops/extra')).toBeUndefined();
  expect(findAuthenticatedLazyRouteBundle('/api/desktop-host/execution')?.id).toBe('desktop-host');
});

it('routes UI surfaces and MCP Apps endpoints to their dedicated bundles without overlapping MCP management routes', () => {
  expect(findAuthenticatedLazyRouteBundle('/api/ui-surfaces/surface_1')?.id).toBe('ui-surfaces');
  expect(findAuthenticatedLazyRouteBundle('/api/ui-surfaces/surface_1/actions')?.id).toBe('ui-surfaces');
  expect(findAuthenticatedLazyRouteBundle('/api/conversations/conv-1/ui-surfaces')?.id).toBe('ui-surfaces');
  expect(findAuthenticatedLazyRouteBundle('/api/ui-surfaces/surface_1/unknown')).toBeUndefined();

  expect(findAuthenticatedLazyRouteBundle('/api/mcp-apps/mcp_1/resource')?.id).toBe('mcp-apps');
  expect(findAuthenticatedLazyRouteBundle('/api/mcp-apps/mcp_1/tools/call')?.id).toBe('mcp-apps');
  expect(findAuthenticatedLazyRouteBundle('/api/mcp-apps/mcp_1/context')?.id).toBe('mcp-apps');
  expect(findAuthenticatedLazyRouteBundle('/api/mcp-apps/mcp_1/other')).toBeUndefined();
  expect(findAuthenticatedLazyRouteBundle('/api/mcp/servers')?.id).toBe('mcp');
});

it('matches the authenticated Space routes without taking neighboring paths', () => {
  for (const path of ['/api/spaces/items', '/api/spaces/items/item', '/api/spaces/items/item/restore',
    '/api/spaces/items/item/purge',
    '/api/spaces/items/item/versions', '/api/spaces/items/item/versions/version/content', '/api/spaces/artifacts/media', '/api/spaces/deliveries/result']) {
    expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('space');
  }
  expect(findAuthenticatedLazyRouteBundle('/api/spaces/items/item/versions/version')?.id).not.toBe('space');
  expect(findAuthenticatedLazyRouteBundle('/api/spaces/items/item/workbook')?.id).not.toBe('space');
  expect(findAuthenticatedLazyRouteBundle('/api/spaces/items/item/workbook-actions')?.id).not.toBe('space');
  expect(findAuthenticatedLazyRouteBundle('/api/notes')?.id).toBe('notes');
});

it('maps the screenshot AI analysis endpoint without matching neighboring routes', () => {
  expect(findAuthenticatedLazyRouteBundle('/api/screenshot/analyze')?.id).toBe('screenshot-ai');
  expect(findAuthenticatedLazyRouteBundle('/api/screenshot/analyze/extra')).toBeUndefined();
  expect(findAuthenticatedLazyRouteBundle('/api/screenshot-other/analyze')).toBeUndefined();
});

it('maps personal one-shot follow-up detail and stop routes without neighboring overlap', () => {
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/following')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/matters')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/matters/task-1')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/matters/task-1/lifecycle')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/matters/task-1/takeover')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/matters/task-1/triggers')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity-other/matters')).toBeUndefined();
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/focus-rules')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/focus-rules/rule-1')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/metrics')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/autonomy-promotions')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/autonomy-promotions/promo-1/accept')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/attention/thread-1')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity/attention/thread-1/stop')?.id).toBe('proactivity');
  expect(findAuthenticatedLazyRouteBundle('/api/proactivity-other/attention/thread-1')).toBeUndefined();
  expect(findAuthenticatedLazyRouteBundle('/api/home/attention/acknowledge')).toBeUndefined();
});

it('maps external runtime probe and auth endpoints through the agents bundle', () => {
  for (const path of [
    '/api/agents/external-runtimes',
    '/api/agents/external-runtimes/probe',
    '/api/agents/external-runtimes/quick-setup',
    '/api/agents/external-runtimes/auth/start',
    '/api/agents/external-runtimes/auth/flow-123',
    '/api/agents/external-runtimes/auth/flow-123/respond',
    '/api/agents/external-runtimes/auth/flow-123/cancel',
    '/api/agents/external-runtimes/auth/logout',
    '/api/agents/codex-agent/runtime-models',
  ]) {
    expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('agents');
  }
  expect(findAuthenticatedLazyRouteBundle('/api/agents-other/external-runtimes')).toBeUndefined();
  expect(findAuthenticatedLazyRouteBundle('/api/agents-other/external-runtimes/quick-setup')).toBeUndefined();
});

it('maps session handoff endpoint to session-handoff bundle without capturing neighboring session routes', () => {
  expect(findAuthenticatedLazyRouteBundle('/api/sessions/conv-123/handoff')?.id).toBe('session-handoff');
  expect(findAuthenticatedLazyRouteBundle('/api/sessions/conv-123/handoff/extra')?.id).not.toBe('session-handoff');
  expect(findAuthenticatedLazyRouteBundle('/api/sessions/conv-123/fork-at-turn')?.id).not.toBe('session-handoff');
  expect(findAuthenticatedLazyRouteBundle('/api/sessions/conv-123/input-control')?.id).toBe('session-input-control');
  expect(findAuthenticatedLazyRouteBundle('/api/sessions-other/conv-123/handoff')).toBeUndefined();
});

describe('declarative matcher builders, samplePaths anti-shadowing, and defineGatewayRoute introspection', () => {
  it('builds segment-safe matchers with exactPaths, prefixPaths, resourceSubpaths, and routeTemplates', () => {
    const exact = exactPaths('/api/a', '/api/b');
    expect(exact('/api/a')).toBe(true);
    expect(exact('/api/a/extra')).toBe(false);

    const prefix = prefixPaths('/api/notes');
    expect(prefix('/api/notes')).toBe(true);
    expect(prefix('/api/notes/n1')).toBe(true);
    expect(prefix('/api/notes-other')).toBe(false);

    const sub = resourceSubpaths('/api/sessions', ['input-control', 'handoff']);
    expect(sub('/api/sessions/conv-1/input-control')).toBe(true);
    expect(sub('/api/sessions/conv-1/handoff')).toBe(true);
    expect(sub('/api/sessions/conv-1/handoff/extra')).toBe(false);
    expect(sub('/api/sessions/handoff')).toBe(false);

    const prefixSub = resourcePrefixSubpaths('/api/notes', ['hosted-publications']);
    expect(prefixSub('/api/notes/n1/hosted-publications')).toBe(true);
    expect(prefixSub('/api/notes/n1/hosted-publications/pub-1/refresh')).toBe(true);
    expect(prefixSub('/api/notes/n1/shares')).toBe(false);

    const templated = routeTemplates('/api/items/:id/versions/:versionId/content');
    expect(templated('/api/items/item-1/versions/v2/content')).toBe(true);
    expect(templated('/api/items/item-1/versions/v2')).toBe(false);

    const combined = excludePaths(
      anyOfMatchers(prefix, exact),
      resourcePrefixSubpaths('/api/notes', ['hosted-publications']),
    );
    expect(combined('/api/notes/n1/shares')).toBe(true);
    expect(combined('/api/notes/n1/hosted-publications')).toBe(false);
    expect(combined('/api/b')).toBe(true);
  });

  it('verifies every AUTHENTICATED_LAZY_ROUTE_BUNDLES and APP_LAZY_ROUTE_BUNDLES entry has unique IDs and unshadowed samplePaths', () => {
    const authIds = AUTHENTICATED_LAZY_ROUTE_BUNDLES.map((bundle) => bundle.id);
    const appIds = APP_LAZY_ROUTE_BUNDLES.map((bundle) => bundle.id);
    expect(new Set(authIds).size).toBe(authIds.length);
    expect(new Set(appIds).size).toBe(appIds.length);
    expect(new Set([...authIds, ...appIds]).size).toBe(authIds.length + appIds.length);

    for (const bundle of AUTHENTICATED_LAZY_ROUTE_BUNDLES) {
      expect(bundle.samplePaths.length, `bundle "${bundle.id}" must declare samplePaths`).toBeGreaterThan(0);
      for (const samplePath of bundle.samplePaths) {
        expect(bundle.match(samplePath), `bundle "${bundle.id}" must match its own samplePath "${samplePath}"`).toBe(true);
        expect(
          findAuthenticatedLazyRouteBundle(samplePath)?.id,
          `samplePath "${samplePath}" for bundle "${bundle.id}" must resolve to "${bundle.id}" without shadowing`,
        ).toBe(bundle.id);
      }
    }

    for (const bundle of APP_LAZY_ROUTE_BUNDLES) {
      expect(bundle.prefixes.length).toBeGreaterThan(0);
      expect(bundle.samplePaths.length, `app bundle "${bundle.id}" must declare samplePaths`).toBeGreaterThan(0);
      for (const samplePath of bundle.samplePaths) {
        expect(bundle.match(samplePath)).toBe(true);
        expect(
          bundle.prefixes.some((prefix) => samplePath === prefix || samplePath.startsWith(`${prefix}/`)),
          `app bundle "${bundle.id}" samplePath "${samplePath}" must fall under one of its mounted prefixes`,
        ).toBe(true);
        expect(findAppLazyRouteBundle(samplePath)?.id).toBe(bundle.id);
        expect(findAuthenticatedLazyRouteBundle(samplePath)).toBeUndefined();
      }
    }
  });

  it('verifies every defineGatewayRoute endpoint in migrated modules resolves to its expected lazy bundle (or core)', () => {
    const stubDeps = {
      service: {
        currentConfig: { gateway: {} },
      },
    } as unknown as AuthenticatedRouteDeps;

    const migratedModules: ReadonlyArray<{
      name: string;
      expectedBundleId: string | null;
      register: (app: Hono, deps: AuthenticatedRouteDeps) => void;
    }> = [
      { name: 'notes.ts', expectedBundleId: 'notes', register: registerNotesRoutes },
      { name: 'commands-skills.ts', expectedBundleId: 'commands-skills', register: registerCommandsSkillsRoutes },
      { name: 'agents.ts', expectedBundleId: 'agents', register: registerAgentsRoutes },
      { name: 'secret-requests.ts', expectedBundleId: 'secret-requests', register: registerSecretRequestRoutes },
      { name: 'channels.ts', expectedBundleId: 'channels', register: registerChannelRoutes },
      { name: 'site-shares.ts', expectedBundleId: 'site-shares', register: registerSiteShareRoutes },
      { name: 'shares.ts (hosted)', expectedBundleId: 'shares-hosted', register: registerHostedShareRoutes },
      { name: 'shares.ts (local)', expectedBundleId: 'shares-local', register: registerLocalShareRoutes },
      { name: 'side-chats.ts', expectedBundleId: null, register: registerSideChatRoutes },
    ];

    let totalVerifiedRoutes = 0;
    for (const mod of migratedModules) {
      const app = new Hono();
      mod.register(app, stubDeps);
      const definedRoutes = getDefinedGatewayRoutes(app);
      expect(definedRoutes.length, `${mod.name} must register routes via defineGatewayRoute`).toBeGreaterThan(0);

      for (const route of definedRoutes) {
        expect(route.bundleId, `${mod.name} ${route.method.toUpperCase()} ${route.path} bundleId`).toBe(
          mod.expectedBundleId,
        );
        const matched = findAuthenticatedLazyRouteBundle(route.samplePath);
        if (mod.expectedBundleId === null) {
          expect(
            matched,
            `core route ${route.method.toUpperCase()} ${route.path} (${route.samplePath}) must not be shadowed by lazy bundle "${matched?.id}"`,
          ).toBeUndefined();
        } else {
          expect(
            matched?.id,
            `lazy route ${route.method.toUpperCase()} ${route.path} (${route.samplePath}) in ${mod.name} must match bundle "${mod.expectedBundleId}"`,
          ).toBe(mod.expectedBundleId);
        }
        totalVerifiedRoutes += 1;
      }
    }

    expect(totalVerifiedRoutes).toBeGreaterThanOrEqual(90);
  });

  it('routes browser vault and managed vault-fill endpoints through the browser bundle', () => {
    for (const path of [
      '/api/browser/vault',
      '/api/browser/vault/items',
      '/api/browser/vault/items/credential/vcred_1',
      '/api/browser/vault/items/personal_info/vinfo_1',
      '/api/browser/vault/audit',
      '/api/browser/vault/providers',
      '/api/browser/vault/import-csv',
      '/api/browser/vault/vault_1234',
      '/api/browser/conversations/conv-1/interactions',
      '/api/browser/input-forms/bform_1/peek',
      '/api/browser/input-forms/bform_1/start',
      '/api/browser/input-forms/bform_1/stage',
      '/api/browser/input-forms/bform_1/submit',
      '/api/browser/takeover/wait-1/open',
      '/api/browser/takeover/wait-1/dismiss',
      '/api/browser/takeover/wait-1/complete',
      '/api/browser/managed/conv-1/vault-fill',
      '/api/browser/managed/conv-1/vault-totp',
      '/api/browser/managed/conv-1/vault-save',
      '/api/browser/vault/items',
      '/api/browser/vault/items/credential/cred-1',
      '/api/browser/vault/items/personal_info/pi-1',
    ]) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).toBe('browser');
    }
    for (const path of ['/api/browser-session', '/api/vault', '/api/browser-setup', '/api/browser-assistance/conv-1/vault']) {
      expect(findAuthenticatedLazyRouteBundle(path)?.id).not.toBe('browser');
    }
  });

  it('reflects every Hono route registered by every authenticated and app lazy bundle back to its own bundle ID', async () => {
    const noopMiddleware = async (_c: unknown, next: () => Promise<void>) => {
      await next();
    };
    const makeRegistrationProxy = (): unknown => {
      const fn = () => makeRegistrationProxy();
      return new Proxy(fn, {
        get(_target, prop) {
          if (prop === 'then') return undefined;
          if (prop === 'currentConfig') return { gateway: {} };
          return makeRegistrationProxy();
        },
      });
    };
    const stubDeps = {
      service: makeRegistrationProxy(),
      gatewayListener: { host: '127.0.0.1', port: 0 },
      strictRateLimitMiddleware: noopMiddleware,
      chatRateLimitMiddleware: noopMiddleware,
      mediaRateLimitMiddleware: noopMiddleware,
      taskRateLimitMiddleware: noopMiddleware,
      xopcCloudPollRateLimitMiddleware: noopMiddleware,
      channelRateLimitMiddleware: noopMiddleware,
    } as unknown as AuthenticatedRouteDeps;

    const HEX_JOB_ID_BUNDLES = new Set(['music-generation', 'image-generation-jobs']);

    const toConcretePaths = (bundleId: string, honoPath: string): string[] => {
      if (honoPath === '/api/tui/capabilities/:kind') {
        return ['/api/tui/capabilities/skills', '/api/tui/capabilities/mcp', '/api/tui/capabilities/plugins'];
      }
      const expandWildcard = (path: string): string[] => {
        if (path.endsWith('/*')) {
          const base = path.slice(0, -2);
          return [`${base}/sample-1`, `${base}/sample-1/nested`];
        }
        return [path.replace(/\/\*\/?/g, '/sample-1/')];
      };
      const variants: string[] = [honoPath];
      // If the route has optional trailing parameter(s) like `/:param?`, test both omitted and populated forms.
      if (/\/:[a-zA-Z0-9_]+(?:\{[^}]+\})?\?/.test(honoPath)) {
        variants.push(honoPath.replace(/\/:[a-zA-Z0-9_]+(?:\{[^}]+\})?\?/g, ''));
      }
      const concrete = new Set<string>();
      for (const variant of variants) {
        const replaced = variant.replace(/:([a-zA-Z0-9_]+)(?:\{[^}]+\})?\??/g, (_m, name: string) => {
          if (name === 'sha256') return 'a'.repeat(64);
          if (name === 'jobId' && HEX_JOB_ID_BUNDLES.has(bundleId)) return 'a'.repeat(64);
          if (name === 'index') return '0';
          return 'sample-1';
        });
        for (const path of expandWildcard(replaced)) {
          concrete.add(path || '/');
        }
      }
      return [...concrete];
    };

    const createInstrumentedApp = () => {
      const sub = new Hono();
      const allHandlerPaths = new Set<string>();
      const origAll = sub.all.bind(sub);
      sub.all = ((pathOrHandler: unknown, ...rest: unknown[]) => {
        if (typeof pathOrHandler === 'string') {
          allHandlerPaths.add(pathOrHandler);
        }
        return (origAll as (...args: unknown[]) => Hono)(pathOrHandler, ...rest);
      }) as typeof sub.all;
      return { sub, allHandlerPaths };
    };

    const httpMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
    const mismatches: string[] = [];
    let inspectedRoutes = 0;

    for (const bundle of AUTHENTICATED_LAZY_ROUTE_BUNDLES) {
      const mod = await bundle.load();
      const { sub, allHandlerPaths } = createInstrumentedApp();
      mod.register(sub, stubDeps);

      const seenPaths = new Set<string>();
      for (const route of sub.routes) {
        const isExplicitAll = route.method === 'ALL' && allHandlerPaths.has(route.path);
        if (!httpMethods.has(route.method) && !isExplicitAll) continue;
        if (seenPaths.has(route.path)) continue;
        seenPaths.add(route.path);
        inspectedRoutes += 1;

        for (const concretePath of toConcretePaths(bundle.id, route.path)) {
          const matched = findAuthenticatedLazyRouteBundle(concretePath);
          if (matched?.id !== bundle.id) {
            mismatches.push(
              `auth bundle "${bundle.id}" registered ${route.method} ${route.path} (sample: ${concretePath}), but router matched "${matched?.id ?? 'NONE'}"`,
            );
          }
        }
      }
    }

    let inspectedAppRoutes = 0;
    for (const bundle of APP_LAZY_ROUTE_BUNDLES) {
      const mod = await bundle.load();
      const { sub, allHandlerPaths } = createInstrumentedApp();
      mod.registerOnApp(sub, stubDeps.service);

      const seenPaths = new Set<string>();
      for (const route of sub.routes) {
        const isExplicitAll = route.method === 'ALL' && allHandlerPaths.has(route.path);
        if (!httpMethods.has(route.method) && !isExplicitAll) continue;
        if (seenPaths.has(route.path)) continue;
        seenPaths.add(route.path);
        inspectedAppRoutes += 1;

        for (const concretePath of toConcretePaths(bundle.id, route.path)) {
          const matched = findAppLazyRouteBundle(concretePath);
          const underPrefix = bundle.prefixes.some(
            (prefix) => concretePath === prefix || concretePath.startsWith(`${prefix}/`),
          );
          if (matched?.id !== bundle.id || !underPrefix) {
            mismatches.push(
              `app bundle "${bundle.id}" registered ${route.method} ${route.path} (sample: ${concretePath}), matched="${matched?.id ?? 'NONE'}", underPrefix=${String(underPrefix)}`,
            );
          }
        }
      }
    }

    expect(inspectedRoutes).toBeGreaterThan(200);
    expect(inspectedAppRoutes).toBeGreaterThan(5);
    expect(mismatches).toEqual([]);
  }, 30_000);
});
