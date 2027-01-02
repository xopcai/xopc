import { describe, expect, it } from 'vitest';

import {
  DEFAULT_BROWSER_EXTENSION_SCOPES,
  DEFAULT_MOBILE_SCOPES,
  hasGatewayScope,
  parseGatewayScopes,
  requiredGatewayScope,
} from '../gateway-scopes.js';

describe('gateway scopes', () => {
  it('grants paired phones session-level access to generated music', () => {
    const jobs = '/api/music-generation/sessions/session-id/jobs';
    const audio = `${jobs}/${'a'.repeat(64)}/audio`;
    for (const path of [jobs, audio]) {
      expect(requiredGatewayScope('GET', path)).toBe('sessions.read');
    }
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'sessions.read')).toBe(true);
    expect(requiredGatewayScope('POST', jobs)).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/music-generation/settings')).toBe('gateway.admin');
  });
  it('allows paired phones to read chat starters and welcome readiness', () => {
    expect(requiredGatewayScope('GET', '/api/chat/welcome-readiness')).toBe('sessions.read');
    expect(requiredGatewayScope('GET', '/api/chat/starters')).toBe('sessions.read');
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'sessions.read')).toBe(true);
    expect(requiredGatewayScope('POST', '/api/chat/starters/feedback')).toBe('tasks.write');
    expect(requiredGatewayScope('POST', '/api/chat/starters/refresh')).toBe('sessions.write');
    expect(requiredGatewayScope('GET', '/api/chat/starters/refresh')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/chat/starters/feedback')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/chat/starters/feedback/extra')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/chat/starters')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/home')).toBe('gateway.admin');
  });
  it('allows paired phones to read and resolve proactive inbox items without granting browser extension access', () => {
    expect(requiredGatewayScope('GET', '/api/proactive/inbox')).toBe('tasks.read');
    expect(requiredGatewayScope('POST', '/api/proactive/inbox/item-1/act')).toBe('tasks.write');
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'tasks.read')).toBe(true);
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'tasks.write')).toBe(true);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'tasks.read')).toBe(false);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'tasks.write')).toBe(false);
    expect(requiredGatewayScope('POST', '/api/proactive/inbox')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/proactive/inbox/item-1/act')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/proactive/inbox/item-1/act/extra')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/proactive/signals/endpoint')).toBe('gateway.admin');
  });
  it('allows paired phones to read and update proactivity settings and following state while keeping metrics admin-only', () => {
    for (const path of [
      '/api/proactivity/following',
      '/api/proactivity/settings',
      '/api/proactivity/focus-rules',
      '/api/proactivity/autonomy-promotions',
      '/api/proactivity/matters',
      '/api/proactivity/matters/task-1',
      '/api/proactivity/attention/thread-1',
      '/api/proactivity/outreach/outreach-1/provenance',
    ]) {
      expect(requiredGatewayScope('GET', path)).toBe('tasks.read');
      expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'tasks.read')).toBe(true);
      expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'tasks.read')).toBe(false);
    }
    for (const [method, path] of [
      ['PATCH', '/api/proactivity/settings'],
      ['POST', '/api/proactivity/focus-rules'],
      ['PATCH', '/api/proactivity/focus-rules/rule-1'],
      ['DELETE', '/api/proactivity/focus-rules/rule-1'],
      ['POST', '/api/proactivity/autonomy-promotions/promo-1/accept'],
      ['POST', '/api/proactivity/autonomy-promotions/promo-1/dismiss'],
      ['POST', '/api/proactivity/autonomy-promotions/promo-1/rollback'],
      ['PATCH', '/api/proactivity/attention/thread-1'],
      ['POST', '/api/proactivity/attention/thread-1/stop'],
      ['POST', '/api/proactivity/attention/thread-1/strategy/rollback'],
      ['POST', '/api/proactivity/outreach/outreach-1/feedback'],
      ['POST', '/api/proactivity/matters/task-1/lifecycle'],
      ['POST', '/api/proactivity/matters/task-1/takeover'],
      ['POST', '/api/proactivity/matters/task-1/triggers'],
    ] as const) {
      expect(requiredGatewayScope(method, path)).toBe('tasks.write');
      expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'tasks.write')).toBe(true);
      expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'tasks.write')).toBe(false);
    }
    expect(requiredGatewayScope('GET', '/api/proactivity/metrics')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/proactivity/interests')).toBe('gateway.admin');
    expect(requiredGatewayScope('DELETE', '/api/proactivity/settings')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/proactivity/following')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/proactivity/autonomy-promotions/promo-1/unknown')).toBe('gateway.admin');
  });
  it('requires voice configuration permission and keeps browser extensions scoped', () => {
    expect(requiredGatewayScope('GET', '/api/voice/boson')).toBe('sessions.read');
    expect(requiredGatewayScope('PUT', '/api/voice/boson')).toBe('voice.configure');
    expect(requiredGatewayScope('PUT', '/api/voice/selection')).toBe('voice.configure');
    expect(requiredGatewayScope('POST', '/api/voice/boson/reveal-api-key')).toBe('voice.configure');
    expect(requiredGatewayScope('POST', '/api/voice/reveal-api-key')).toBe('gateway.admin');
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'sessions.read')).toBe(true);
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'voice.configure')).toBe(true);
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'gateway.admin')).toBe(true);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'voice.configure')).toBe(false);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'gateway.admin')).toBe(false);
  });
  it('allows paired phones to read and respond to session confirmations', () => {
    expect(requiredGatewayScope('GET', '/api/connectors/approvals')).toBe('sessions.read');
    expect(requiredGatewayScope('POST', '/api/connectors/approvals/respond')).toBe('sessions.write');
    for (const [method, path] of [['GET', '/api/connectors/approvals'], ['POST', '/api/connectors/approvals/respond']]) {
      expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, requiredGatewayScope(method, path)!)).toBe(true);
    }
    for (const [method, path] of [['GET', '/api/connectors/catalog'], ['POST', '/api/connectors/approvals'], ['DELETE', '/api/connectors/approvals/respond']]) {
      expect(requiredGatewayScope(method, path)).toBe('gateway.admin');
    }
  });
  it('maps read and write operations separately', () => {
    expect(requiredGatewayScope('GET', '/api/assistant')).toBe('sessions.read');
    expect(requiredGatewayScope('POST', '/api/assistant')).toBe('sessions.write');
    expect(requiredGatewayScope('PATCH', '/api/assistant/profile')).toBe('sessions.write');
    expect(requiredGatewayScope('PUT', '/api/assistant/avatar')).toBe('sessions.write');
    expect(requiredGatewayScope('GET', '/api/user-context/avatar')).toBe('sessions.read');
    expect(requiredGatewayScope('PUT', '/api/user-context/avatar')).toBe('sessions.write');
    expect(requiredGatewayScope('DELETE', '/api/user-context/avatar')).toBe('sessions.write');
    expect(requiredGatewayScope('GET', '/api/self-config/inspect')).toBe('gateway.status');
    expect(requiredGatewayScope('GET', '/api/self-config/changes')).toBe('gateway.status');
    expect(requiredGatewayScope('POST', '/api/self-config/changes/chg-1/rollback')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/setup/models')).toBe('gateway.admin');
    expect(requiredGatewayScope('PUT', '/api/agents/personal/avatar')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/assistant/activity')).toBe('tasks.read');
    expect(requiredGatewayScope('GET', '/api/assistant-other')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/automations/simulate')).toBe('automations.read');
    expect(requiredGatewayScope('GET', '/api/automations/ideas')).toBe('automations.read');
    expect(requiredGatewayScope('POST', '/api/automations/ideas/feedback')).toBe('automations.write');
    expect(requiredGatewayScope('POST', '/api/automations/ideas/activate')).toBe('automations.write');
    expect(requiredGatewayScope('POST', '/api/automations/ideas/refresh')).toBe('automations.write');
    expect(requiredGatewayScope('POST', '/api/automations/draft')).toBe('automations.write');
    expect(requiredGatewayScope('POST', '/api/automations/simulate-other')).toBe('automations.write');
    expect(requiredGatewayScope('GET', '/api/sessions/a')).toBe('sessions.read');
    expect(requiredGatewayScope('POST', '/api/sessions/a/inputs')).toBe('sessions.write');
    expect(requiredGatewayScope('GET', '/api/sidebar/chat-list')).toBe('sessions.read');
    expect(requiredGatewayScope('PUT', '/api/sidebar/layouts/projects')).toBe('sessions.write');
    expect(requiredGatewayScope('GET', '/api/chat-schedules')).toBe('sessions.read');
    expect(requiredGatewayScope('POST', '/api/chat-schedules')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/chat-schedules/extra')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/tasks')).toBe('tasks.read');
    expect(requiredGatewayScope('PATCH', '/api/tasks/a')).toBe('tasks.write');
    expect(requiredGatewayScope('GET', '/api/task-runs/a')).toBe('tasks.read');
    expect(requiredGatewayScope('GET', '/api/task-runs/a/events')).toBe('tasks.read');
    expect(requiredGatewayScope('POST', '/api/task-runs/a/feedback')).toBe('tasks.write');
    expect(requiredGatewayScope('POST', '/api/task-runs/a/cancel')).toBe('tasks.write');
    expect(requiredGatewayScope('GET', '/api/task-runs-other')).toBe('gateway.admin');
  });


  it('restricts AI usage and cost data to gateway administrators', () => {
    expect(requiredGatewayScope('GET', '/api/observability/traces')).toBe('gateway.admin');
    expect(requiredGatewayScope('PUT', '/api/observability/tracing/langfuse/credentials')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/usage/summary')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/usage/events')).toBe('gateway.admin');
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'gateway.admin')).toBe(true);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'gateway.admin')).toBe(false);
  });

  it('allows mobile workspace access to the shared library without gateway admin access', () => {
    expect(requiredGatewayScope('GET', '/api/spaces/items')).toBe('workspace.read');
    expect(requiredGatewayScope('GET', '/api/spaces/items/item/versions/version/content')).toBe('workspace.read');
    expect(requiredGatewayScope('PATCH', '/api/spaces/items/item')).toBe('workspace.write');
    expect(requiredGatewayScope('DELETE', '/api/spaces/items/item')).toBe('workspace.write');
    expect(requiredGatewayScope('POST', '/api/spaces/items/item/restore')).toBe('workspace.write');
    expect(requiredGatewayScope('POST', '/api/spaces/items/item/purge')).toBe('workspace.write');
    expect(requiredGatewayScope('GET', '/api/spaces/items-other')).toBe('gateway.admin');
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'workspace.write')).toBe(true);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'workspace.read')).toBe(false);
  });

  it('allows paired phones to list, create, sync, and refine custom apps without admin privileges', () => {
    expect(requiredGatewayScope('GET', '/api/local-apps')).toBe('workspace.read');
    expect(requiredGatewayScope('POST', '/api/local-apps')).toBe('workspace.write');
    expect(requiredGatewayScope('DELETE', '/api/local-apps')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/spaces/layout')).toBe('workspace.read');
    expect(requiredGatewayScope('PATCH', '/api/spaces/layout')).toBe('workspace.write');
    expect(requiredGatewayScope('DELETE', '/api/spaces/layout')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/local-apps/app-1/bundle/rel-1')).toBe('workspace.read');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/bundle/rel-1')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/extensions/local-app-1/ui-grant')).toBe('workspace.read');
    expect(requiredGatewayScope('POST', '/api/extensions/local-app-1/ui-grant')).toBe('gateway.admin');
    expect(requiredGatewayScope('DELETE', '/api/extensions/local-app-1/ui-grant')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/local-apps/app-1/records/habits')).toBe('workspace.read');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/records/habits')).toBe('workspace.write');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/records/sync')).toBe('workspace.write');
    expect(requiredGatewayScope('GET', '/api/local-apps/app-1/records/sync')).toBe('gateway.admin');
    expect(requiredGatewayScope('PATCH', '/api/local-apps/app-1/records/habits/rec-1')).toBe('workspace.write');
    expect(requiredGatewayScope('DELETE', '/api/local-apps/app-1/records/habits/rec-1')).toBe('workspace.write');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/mobile-refine')).toBe('workspace.write');
    expect(requiredGatewayScope('GET', '/api/local-apps/mobile-jobs')).toBe('workspace.read');
    expect(requiredGatewayScope('DELETE', '/api/local-apps/mobile-jobs')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/local-apps/mobile-create')).toBe('workspace.write');
    expect(requiredGatewayScope('GET', '/api/local-apps/mobile-create')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/blueprint/confirm')).toBe('workspace.write');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/mobile-publish')).toBe('workspace.write');
    expect(requiredGatewayScope('DELETE', '/api/local-apps/app-1/mobile-job')).toBe('workspace.write');
    expect(requiredGatewayScope('PATCH', '/api/local-apps/app-1/quick-settings')).toBe('workspace.write');
    expect(requiredGatewayScope('DELETE', '/api/local-apps/app-1/records/seed')).toBe('workspace.write');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/rollback')).toBe('workspace.write');
    expect(requiredGatewayScope('GET', '/api/local-apps/store')).toBe('workspace.read');
    expect(requiredGatewayScope('POST', '/api/local-apps/store')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/local-apps/store/morning-brief')).toBe('workspace.read');
    expect(requiredGatewayScope('POST', '/api/local-apps/store/install')).toBe('workspace.write');
    expect(requiredGatewayScope('GET', '/api/local-apps/store/install')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/upgrade')).toBe('workspace.write');
    expect(requiredGatewayScope('DELETE', '/api/local-apps/app-1/store')).toBe('workspace.write');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/records/payments/rec-1/review')).toBe('workspace.write');
    expect(requiredGatewayScope('GET', '/api/local-apps/app-1/records/payments/rec-1/review')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/local-apps/app-1/memory-slices')).toBe('workspace.read');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/memory-slices')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/local-apps/app-1/business-handoff')).toBe('workspace.write');
    expect(requiredGatewayScope('GET', '/api/local-apps/app-1/business-handoff')).toBe('gateway.admin');

    for (const [method, path] of [
      ['GET', '/api/local-apps/app-1'],
      ['PATCH', '/api/local-apps/app-1'],
      ['DELETE', '/api/local-apps/app-1'],
      ['POST', '/api/local-apps/app-1/install'],
      ['DELETE', '/api/local-apps/app-1/install'],
      ['POST', '/api/local-apps/app-1/enable'],
      ['POST', '/api/local-apps/app-1/disable'],
      ['POST', '/api/local-apps/app-1/validate'],
      ['POST', '/api/local-apps/app-1/development-conversation'],
    ]) {
      expect(requiredGatewayScope(method, path)).toBe('gateway.admin');
    }

    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, requiredGatewayScope('POST', '/api/local-apps')!)).toBe(true);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, requiredGatewayScope('GET', '/api/local-apps')!)).toBe(false);
  });

  it('authorizes only native capability panel reads and commands for supported categories', () => {
    const base = '/api/capabilities/mobile-actions/panel/';
    for (const category of ['plugins', 'skills', 'connections', 'agents', 'channels']) {
      expect(requiredGatewayScope('GET', base + category)).toBe('agents.read');
      expect(requiredGatewayScope('POST', base + category)).toBe('sessions.write');
    }
    expect(requiredGatewayScope('DELETE', base + 'channels')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', base + 'channel-admin')).toBe('gateway.admin');
    expect(requiredGatewayScope('PATCH', '/api/config')).toBe('gateway.admin');
  });

  it('allows phones to inspect and update user-model settings and profile', () => {
    expect(requiredGatewayScope('GET', '/api/user-model')).toBe('workspace.read');
    expect(requiredGatewayScope('PATCH', '/api/user-model/profile')).toBe('workspace.write');
    expect(requiredGatewayScope('PATCH', '/api/user-model/settings')).toBe('workspace.write');
    expect(requiredGatewayScope('POST', '/api/user-model/priorities')).toBe('workspace.write');
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'workspace.read')).toBe(true);
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'workspace.write')).toBe(true);
  });

  it('allows paired phones to use Memory 2.0 endpoints and turn memory references while keeping admin maintenance gated', () => {
    for (const path of [
      '/api/memory/tree',
      '/api/memory/docs/profile',
      '/api/memory/docs/project-xopc',
      '/api/memory/search',
      '/api/memory/revisions',
      '/api/memory/settings',
      '/api/memory/export',
    ]) {
      expect(requiredGatewayScope('GET', path)).toBe('workspace.read');
      expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, requiredGatewayScope('GET', path)!)).toBe(true);
      expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, requiredGatewayScope('GET', path)!)).toBe(false);
    }

    for (const [method, path] of [
      ['POST', '/api/memory/docs'],
      ['PUT', '/api/memory/docs/profile/raw'],
      ['POST', '/api/memory/docs/profile/patch'],
      ['DELETE', '/api/memory/docs/project-xopc'],
      ['POST', '/api/memory/quick-correct'],
      ['POST', '/api/memory/revisions/rev-1/revert'],
      ['POST', '/api/memory/consolidate'],
      ['POST', '/api/memory/feedback'],
      ['PATCH', '/api/memory/settings'],
    ]) {
      expect(requiredGatewayScope(method, path)).toBe('workspace.write');
      expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, requiredGatewayScope(method, path)!)).toBe(true);
      expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, requiredGatewayScope(method, path)!)).toBe(false);
    }

    expect(requiredGatewayScope('POST', '/api/memory/reindex')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/memory/debug-recall')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/memory/docs/profile/raw')).toBe('gateway.admin');
    expect(requiredGatewayScope('DELETE', '/api/memory/settings')).toBe('gateway.admin');

    expect(requiredGatewayScope('GET', '/api/turns/turn-1/execution-context')).toBe('sessions.read');
    expect(requiredGatewayScope('POST', '/api/turns/turn-1/execution-context/feedback')).toBe('sessions.write');
    expect(requiredGatewayScope('DELETE', '/api/turns/turn-1/execution-context')).toBe('gateway.admin');
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'sessions.read')).toBe(true);
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'sessions.write')).toBe(true);
  });

  it('fails closed for unclassified routes', () => {
    expect(requiredGatewayScope('GET', '/api/new-feature')).toBe('gateway.admin');
    expect(hasGatewayScope(['gateway.status'], 'gateway.admin')).toBe(false);
  });

  it('allows gateway administrators to access every scope', () => {
    expect(hasGatewayScope(['gateway.admin'], 'sessions.write')).toBe(true);
  });

  it('scopes agent store endpoints while isolating browser extensions from installing agents', () => {
    expect(requiredGatewayScope('GET', '/api/agents/store')).toBe('agents.read');
    expect(requiredGatewayScope('GET', '/api/agents/store/pr-reviewer')).toBe('agents.read');
    expect(requiredGatewayScope('POST', '/api/agents/store/install')).toBe('workspace.write');
    expect(requiredGatewayScope('POST', '/api/agents/pr-reviewer/upgrade')).toBe('gateway.admin');
    expect(requiredGatewayScope('DELETE', '/api/agents/pr-reviewer/store')).toBe('gateway.admin');
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'workspace.write')).toBe(true);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'workspace.write')).toBe(false);
  });

  it('limits browser extensions to chat, device, and automation capabilities', () => {
    expect(DEFAULT_BROWSER_EXTENSION_SCOPES).toEqual([
      'gateway.status',
      'agents.read',
      'agents.run',
      'sessions.read',
      'sessions.write',
      'device.self',
      'automations.read',
      'automations.write',
    ]);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'workspace.read')).toBe(false);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'gateway.admin')).toBe(false);
  });

  it('allows paired mobile clients to use two-tool browser interactions and unified Vault items endpoints', () => {
    expect(requiredGatewayScope('GET', '/api/browser/preview/conv-1/outcome-thumbnail')).toBe('sessions.read');
    expect(requiredGatewayScope('GET', '/api/browser/conversations/conv-1/interactions')).toBe('sessions.read');
    expect(requiredGatewayScope('POST', '/api/browser/input-forms/bform_1/peek')).toBe('agents.run');
    expect(requiredGatewayScope('POST', '/api/browser/input-forms/bform_1/start')).toBe('agents.run');
    expect(requiredGatewayScope('POST', '/api/browser/input-forms/bform_1/stage')).toBe('agents.run');
    expect(requiredGatewayScope('POST', '/api/browser/input-forms/bform_1/submit')).toBe('agents.run');
    expect(requiredGatewayScope('POST', '/api/browser/takeover/wait-1/open')).toBe('agents.run');
    expect(requiredGatewayScope('POST', '/api/browser/takeover/wait-1/dismiss')).toBe('agents.run');
    expect(requiredGatewayScope('POST', '/api/browser/takeover/wait-1/complete')).toBe('agents.run');
    expect(requiredGatewayScope('GET', '/api/browser/vault/items')).toBe('vault.manage');
    expect(requiredGatewayScope('POST', '/api/browser/vault/items')).toBe('vault.manage');
    expect(requiredGatewayScope('GET', '/api/browser/vault/items/credential/cred-1')).toBe('vault.manage');
    expect(requiredGatewayScope('PUT', '/api/browser/vault/items/personal_info/pi-1')).toBe('vault.manage');
    expect(requiredGatewayScope('DELETE', '/api/browser/vault/items/login/login-1')).toBe('vault.manage');
    expect(requiredGatewayScope('POST', '/api/browser/conversations/conv-1/interactions')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/browser/input-forms/bform_1/submit')).toBe('gateway.admin');
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'sessions.read')).toBe(true);
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'agents.run')).toBe(true);
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, 'vault.manage')).toBe(true);
    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'vault.manage')).toBe(false);
  });

  it('allows paired mobile clients to manage hosted publications and Space sharing without admin access', () => {
    for (const [method, path, expected] of [
      ['GET', '/api/hosted-publications', 'workspace.read'],
      ['GET', '/api/hosted-publications/capabilities', 'workspace.read'],
      ['GET', '/api/hosted-publications/pub-1/revisions', 'workspace.read'],
      ['POST', '/api/hosted-publications/files', 'workspace.write'],
      ['POST', '/api/hosted-publications/static-sites', 'workspace.write'],
      ['PATCH', '/api/hosted-publications/pub-1', 'workspace.write'],
      ['POST', '/api/hosted-publications/pub-1/renew', 'workspace.write'],
      ['DELETE', '/api/hosted-publications/pub-1', 'workspace.write'],
      ['GET', '/api/local-apps/app-1/share', 'workspace.read'],
      ['POST', '/api/local-apps/app-1/share/publish', 'workspace.write'],
      ['PATCH', '/api/local-apps/app-1/share/policy', 'workspace.write'],
      ['DELETE', '/api/local-apps/app-1/share', 'workspace.write'],
      ['POST', '/api/local-apps/app-1/share/sync', 'workspace.write'],
      ['POST', '/api/local-apps/app-1/share/collaborators', 'workspace.write'],
      ['GET', '/api/local-apps/blueprint/fetch-remote', 'workspace.read'],
      ['POST', '/api/local-apps/blueprint/import', 'workspace.write'],
    ] as const) {
      expect(requiredGatewayScope(method, path)).toBe(expected);
      expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, expected)).toBe(true);
      expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, expected)).toBe(false);
    }
  });

  it('allows paired mobile clients to load, interact with, and promote chat previews without admin access', () => {
    for (const [method, path, expected] of [
      ['GET', '/api/chat-previews/preview-1', 'sessions.read'],
      ['GET', '/api/chat-previews/preview-1/revisions/0123456789abcdef', 'sessions.read'],
      ['PATCH', '/api/chat-previews/preview-1/state', 'sessions.write'],
      ['POST', '/api/chat-previews/preview-1/submit', 'sessions.write'],
      ['POST', '/api/chat-previews/preview-1/fix-guidance', 'sessions.write'],
      ['POST', '/api/chat-previews/preview-1/promote', 'workspace.write'],
    ] as const) {
      expect(requiredGatewayScope(method, path)).toBe(expected);
      expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, expected)).toBe(true);
    }

    expect(hasGatewayScope(DEFAULT_BROWSER_EXTENSION_SCOPES, 'workspace.write')).toBe(false);
    expect(requiredGatewayScope('DELETE', '/api/chat-previews/preview-1')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/chat-previews/preview-1/revisions/abc')).toBe('gateway.admin');
    expect(requiredGatewayScope('GET', '/api/chat-previews/preview-1/promote')).toBe('gateway.admin');
    expect(requiredGatewayScope('POST', '/api/chat-previews/preview-1/unknown')).toBe('gateway.admin');
  });

  it('drops retired phone scopes when reading stored devices while still rejecting unknown scopes', () => {
    expect(parseGatewayScopes(JSON.stringify(['gateway.status', 'phone.view', 'phone.control', 'sessions.read']))).toEqual([
      'gateway.status',
      'sessions.read',
    ]);
    expect(() => parseGatewayScopes(JSON.stringify(['gateway.status', 'unknown.scope']))).toThrow('Stored device scopes are invalid');
  });
});
