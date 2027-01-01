import { describe, expect, it } from 'vitest';

import {
  appendProductDeliveryText,
  parseProductDeliveryEnvelope,
  parseProductDeliveryText,
  parseProductReferenceDeepLink,
  parseSystemSettingsRoutePane,
  productReferenceDeepLink,
  productReferenceOpenRoute,
  productReferenceRoute,
  readRichUiDelivery,
  type ProductDeliveryEnvelope,
} from './product-delivery.js';

const delivery: ProductDeliveryEnvelope = {
  version: 2,
  operation: 'created',
  primary: {
    kind: 'note',
    id: 'note/with spaces',
    title: 'Research note',
    capabilities: ['open', 'edit', 'continue_in_chat'],
  },
};

describe('product delivery contract', () => {
  it('round trips an automation execution identity through model links and persisted deliveries', () => {
    const reference = { kind: 'automation' as const, id: 'task/one', runId: 'run/first', title: 'Progress', capabilities: ['open' as const] };
    const link = productReferenceDeepLink(reference);
    expect(parseProductReferenceDeepLink(link)).toEqual({ kind: 'automation', id: 'task/one', runId: 'run/first' });
    expect(productReferenceRoute(reference)).toBe('/automations?automation=task%2Fone&view=run&run=run%2Ffirst');
    const result = { version: 2 as const, operation: 'started' as const, primary: reference };
    expect(parseProductDeliveryText(appendProductDeliveryText('Queued', result))).toEqual(result);
    expect(appendProductDeliveryText('Queued', result)).toContain('runId=run%2Ffirst');
  });
  it('validates bounded read-only table and proposed edit presentations', () => {
    const table: ProductDeliveryEnvelope = { version: 2, operation: 'opened', presentation: { kind: 'table', items: [delivery.primary!], truncated: false } };
    expect(parseProductDeliveryText(appendProductDeliveryText('Rows', table))).toEqual(table);
    expect(parseProductDeliveryEnvelope({ ...table, presentation: { ...table.presentation, items: Array(51).fill(delivery.primary) } })).toBeNull();
    expect(parseProductDeliveryEnvelope({ version: 2, operation: 'opened', presentation: {
      kind: 'diff', title: 'Proposal', truncated: false, edits: [{ from: 5, to: 1, text: 'bad range' }],
    } })).toBeNull();
    expect(parseProductDeliveryEnvelope({ version: 2, operation: 'opened', presentation: {
      kind: 'diff', title: 'Proposal', truncated: false, edits: [{ from: 0, to: 1, text: 'x'.repeat(16001) }],
    } })).toBeNull();
    const inline = parseProductDeliveryEnvelope({ version: 2, operation: 'opened', presentation: {
      kind: 'inline_app', preferredHeight: 520,
      reference: { kind: 'local_app', id: 'app-1', title: 'Dashboard', revision: 'a'.repeat(64), capabilities: ['open', 'fix'] },
      snapshot: { sourceHash: 'a'.repeat(64) },
    } });
    expect(inline?.presentation).toMatchObject({ kind: 'inline_app', preferredHeight: 520 });
    expect(readRichUiDelivery({ delivery: inline })).toEqual(inline);
    expect(parseProductDeliveryEnvelope({ version: 2, operation: 'opened', presentation: {
      kind: 'inline_app', preferredHeight: 520,
      reference: { kind: 'note', id: 'note-1', title: 'No', capabilities: [] },
      snapshot: { sourceHash: 'a'.repeat(64) },
    } })).toBeNull();
    expect(parseProductDeliveryEnvelope({ version: 2, operation: 'opened', presentation: {
      kind: 'inline_app', preferredHeight: 520,
      reference: { kind: 'local_app', id: 'app-1', title: 'Dashboard', revision: 'b'.repeat(64), capabilities: [] },
      snapshot: { sourceHash: 'a'.repeat(64) },
    } })).toBeNull();
    const preview = parseProductDeliveryEnvelope({ version: 2, operation: 'created', presentation: {
      kind: 'inline_preview', preferredHeight: 480,
      reference: { kind: 'chat_preview', id: crypto.randomUUID(), title: 'Login', revision: 'c'.repeat(64), capabilities: ['preview', 'fix'] },
      sourceHash: 'c'.repeat(64),
    } });
    expect(preview?.presentation).toMatchObject({ kind: 'inline_preview', sourceHash: 'c'.repeat(64) });
    expect(readRichUiDelivery({ delivery: preview })).toEqual(preview);
    expect(parseProductDeliveryEnvelope({ version: 2, operation: 'created', presentation: {
      kind: 'inline_preview', preferredHeight: 480,
      reference: { kind: 'chat_preview', id: crypto.randomUUID(), title: 'Login', revision: 'd'.repeat(64), capabilities: [] },
      sourceHash: 'c'.repeat(64),
    } })).toBeNull();
    const configChange = parseProductDeliveryEnvelope({
      version: 2,
      operation: 'updated',
      primary: { kind: 'settings', id: 'appearance', title: 'Appearance', capabilities: ['open', 'rollback'] },
      presentation: {
        kind: 'config_change',
        changeId: 'chg-1',
        tier: 1,
        target: 'user.avatar',
        title: 'User avatar',
        canRollback: true,
        changes: [{ field: 'avatar', before: 'none', after: 'image/png' }],
      },
    });
    expect(configChange?.presentation).toMatchObject({ kind: 'config_change', changeId: 'chg-1', tier: 1, canRollback: true });
    expect(parseProductDeliveryEnvelope({
      version: 2,
      operation: 'updated',
      presentation: {
        kind: 'config_change',
        changeId: 'chg-bad',
        tier: 3,
        target: 'providers',
        title: 'Bad',
        canRollback: false,
        changes: [],
      },
    })).toBeNull();
  });
  it('accepts session keys without changing canonical id links or other kinds', () => {
    const key = 'agent:coder:webchat:default:direct:chat_801605448ec548c9b90d1c4eb5024727';
    expect(parseProductReferenceDeepLink(`xopc://open?kind=session&key=${key}`))
      .toEqual({ kind: 'session', id: key });
    expect(parseProductReferenceDeepLink(`xopc://open?kind=session&id=canonical&key=${key}`))
      .toEqual({ kind: 'session', id: 'canonical' });
    expect(parseProductReferenceDeepLink('xopc://open?kind=session&key=%20')).toBeNull();
    expect(parseProductReferenceDeepLink('xopc://open?kind=note&key=note-1')).toBeNull();
  });

  it('validates and round-trips a delivery embedded in tool text', () => {
    const text = appendProductDeliveryText('Created note.', delivery);

    expect(parseProductDeliveryText(text)).toEqual(delivery);
    expect(text).toContain('[Open](xopc://open?kind=note&id=note%2Fwith+spaces)');
    expect(parseProductDeliveryEnvelope({ version: 1 })).toBeNull();
  });

  it('keeps task detail and task chat distinct in portable links', () => {
    const task = { kind: 'task' as const, id: 'a b', title: 'Review', capabilities: ['open' as const] };
    for (const [taskView, route] of [['detail', '/tasks/a%20b'], ['chat', '/chat/task/a%20b']] as const) {
      const link = productReferenceDeepLink({ ...task, taskView });
      expect(parseProductReferenceDeepLink(link)).toEqual({ kind: 'task', id: 'a b', taskView });
      expect(productReferenceRoute({ ...task, taskView })).toBe(route);
    }
  });

  it('builds encoded product routes and portable deep links', () => {
    expect(productReferenceRoute(delivery.primary!)).toBe('/notes/note%2Fwith%20spaces');
    expect(productReferenceDeepLink(delivery.primary!)).toBe(
      'xopc://open?kind=note&id=note%2Fwith+spaces',
    );
    expect(parseProductReferenceDeepLink(productReferenceDeepLink(delivery.primary!))).toEqual({
      kind: 'note',
      id: 'note/with spaces',
    });
    expect(parseProductReferenceDeepLink('https://example.com')).toBeNull();
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'capabilities/models',
      title: 'Models settings',
      capabilities: ['open'],
    })).toBe('/settings/capabilities/models');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'capabilities/channels',
      title: 'Channels',
      capabilities: ['open'],
    })).toBe('/capabilities/channels');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'agents',
      title: 'Agents',
      capabilities: ['open'],
    })).toBe('/capabilities/agents');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'capabilities/voice',
      title: 'Voice',
      capabilities: ['open'],
    })).toBe('/settings/capabilities/models?configure=speech');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'capabilities/web-search',
      title: 'Web search',
      capabilities: ['open'],
    })).toBe('/settings/capabilities/search');
    expect(productReferenceRoute({
      kind: 'local_app',
      id: 'app/with spaces',
      title: 'Local app',
      capabilities: ['open'],
    })).toBe('/apps/app%2Fwith%20spaces');
    expect(productReferenceOpenRoute({
      kind: 'local_app',
      id: 'app/with spaces',
      title: 'Local app',
      capabilities: ['open'],
    })).toBe('/open?kind=local_app&id=app%2Fwith+spaces');
    expect(productReferenceOpenRoute(delivery.primary!)).toBe('/notes/note%2Fwith%20spaces');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'capabilities/connectors:composio-gmail',
      title: 'Gmail',
      capabilities: ['open'],
    })).toBe('/capabilities/connectors?tab=discover&connector=composio-gmail');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'connectors:composio-github',
      title: 'GitHub',
      capabilities: ['open'],
    })).toBe('/capabilities/connectors?tab=discover&connector=composio-github');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'devices',
      title: 'Devices',
      capabilities: ['open'],
    })).toBe('/capabilities/devices');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'system:storage',
      title: 'Storage',
      capabilities: ['open'],
    })).toBe('/settings/system?open=storage');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'system:fullDisk',
      title: 'Full Disk Access',
      capabilities: ['open'],
    })).toBe('/settings/system?open=fullDisk');
    expect(productReferenceRoute({
      kind: 'settings',
      id: 'system:not-allowed',
      title: 'Invalid pane',
      capabilities: ['open'],
    })).toBe('/settings/system');
    expect(parseSystemSettingsRoutePane('/settings/system?open=storage')).toBe('storage');
    expect(parseSystemSettingsRoutePane('/settings/system?open=fullDisk')).toBe('fullDisk');
    expect(parseSystemSettingsRoutePane('/settings/system?open=unknown')).toBeNull();
    expect(parseSystemSettingsRoutePane('/capabilities/devices?open=storage')).toBeNull();
    expect(productReferenceRoute({
      kind: 'task',
      id: 'task/with spaces',
      title: 'Task',
      capabilities: ['open'],
    })).toBe('/tasks/task%2Fwith%20spaces');
  });
});
