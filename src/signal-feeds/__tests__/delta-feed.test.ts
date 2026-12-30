import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { encodeConnectedSourceCursor } from '../../connectors/understanding/connected-source-cursor.js';
import { normalizeConnectedSourceResult } from '../../connectors/understanding/connected-source-normalizers.js';
import { buildConnectorLearningArguments, getConnectorLearningPlan } from '../../connectors/understanding/learning-recipes.js';
import type { KnowledgeSourceItem } from '../../knowledge/types.js';
import { admitSignalAtGate1 } from '../../proactive-hub/repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import {
  getSignalEntityWatermark,
  recordSignalEntityWatermark,
  relayConnectorDeltaBatch,
} from '../index.js';

function makeSourceItem(overrides: Partial<KnowledgeSourceItem> & { id: string; externalId: string }): KnowledgeSourceItem {
  const nowIso = new Date().toISOString();
  return {
    sourceInstanceId: 'composio:composio-github:acct-1',
    collectionScope: 'authored-work',
    itemType: 'development_activity',
    authorRole: 'third_party',
    occurredAt: nowIso,
    sourceUpdatedAt: nowIso,
    contentHash: `hash-${overrides.id}`,
    normalizedText: JSON.stringify({
      repository: 'acme/app-core',
      number: 412,
      isPullRequest: true,
      title: 'Update auth scopes',
      body: 'Updated PR description',
      author: { login: 'alice' },
    }),
    metadata: { toolkit: 'github' },
    sensitivity: 'personal',
    retentionClass: 'bounded',
    synthesisPipeline: 'connected_knowledge',
    synthesisStatus: 'pending',
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
  };
}

describe('SignalFeeds Phase 2: Pull ConnectorDeltaFeed & Push-Pull Dedup', () => {
  let tempDir: string;
  const ownerId = 'owner-1';

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-delta-feed-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('enforces bootstrap 24h lookback floodgate, max 5 cap, inventory skip, and sent-mail skip', () => {
    const now = Date.parse('2026-12-29T12:00:00Z');
    const items = new Map<string, KnowledgeSourceItem>();
    const ids: string[] = [];

    // 7 recent items within 24h + 3 historical items older than 24h.
    for (let i = 0; i < 10; i += 1) {
      const id = `item-${i}`;
      const ageHours = i < 7 ? i + 1 : 48 + i;
      const iso = new Date(now - ageHours * 3_600_000).toISOString();
      items.set(id, makeSourceItem({
        id,
        externalId: `pr-${100 + i}`,
        occurredAt: iso,
        sourceUpdatedAt: iso,
        normalizedText: JSON.stringify({
          repository: 'org/repo',
          number: 100 + i,
          isPullRequest: true,
          title: `PR #${100 + i}`,
        }),
      }));
      ids.push(id);
    }

    const emitted: Array<Record<string, unknown>> = [];
    const summary = relayConnectorDeltaBatch({
      ownerId,
      jobMode: 'bootstrap',
      connectorId: 'composio-github',
      connectionId: 'conn-1',
      accountId: 'acct-1',
      sourceInstanceId: 'composio:composio-github:acct-1',
      toolkit: 'github',
      collectionScope: 'authored-work',
      streamKind: 'activity',
      changedSourceItemIds: ids,
      ingestEvent: (evt) => emitted.push(evt as unknown as Record<string, unknown>),
      loadSourceItem: (id) => items.get(id),
      now,
    });

    expect(summary.evaluated).toBe(10);
    expect(summary.emitted).toBe(5);
    expect(summary.suppressedBootstrap).toBe(5);
    expect(emitted).toHaveLength(5);
    // Newest 5 items (item-0 .. item-4) emitted first.
    expect((emitted[0]!.payload as Record<string, unknown>).prNumber).toBe(100);

    // Inventory streams & Gmail sent-messages emit nothing.
    const invSummary = relayConnectorDeltaBatch({
      ownerId,
      jobMode: 'incremental',
      connectorId: 'composio-github',
      connectionId: 'conn-1',
      accountId: 'acct-1',
      sourceInstanceId: 'composio:composio-github:acct-1',
      toolkit: 'github',
      collectionScope: 'repositories',
      streamKind: 'inventory',
      changedSourceItemIds: ids,
      ingestEvent: vi.fn(),
      loadSourceItem: (id) => items.get(id),
      now,
    });
    expect(invSummary.emitted).toBe(0);

    const sentSummary = relayConnectorDeltaBatch({
      ownerId,
      jobMode: 'incremental',
      connectorId: 'composio-gmail',
      connectionId: 'conn-2',
      accountId: 'acct-2',
      sourceInstanceId: 'composio:composio-gmail:acct-2',
      toolkit: 'gmail',
      collectionScope: 'sent-messages',
      streamKind: 'activity',
      changedSourceItemIds: ids,
      ingestEvent: vi.fn(),
      loadSourceItem: (id) => items.get(id),
      now,
    });
    expect(sentSummary.emitted).toBe(0);
  });

  it('deduplicates Pull deltas against fresher Push watermarks and falls back when Pull sees newer updates', () => {
    const tPush = Date.parse('2026-12-29T10:15:00Z');
    const tPullOlder = Date.parse('2026-12-29T10:15:00Z');
    const tPullNewer = Date.parse('2026-12-29T10:45:00Z');
    const entityKey = 'github:pr:acme/app-core#412';

    // 1) Push already delivered PR #412 at 10:15.
    recordSignalEntityWatermark({
      ownerId,
      entityKey,
      channel: 'push',
      contentHash: 'push-hash-1',
      eventAt: tPush,
      now: tPush,
    });

    const olderItem = makeSourceItem({
      id: 'src-old',
      externalId: 'pr-412',
      sourceUpdatedAt: new Date(tPullOlder).toISOString(),
      contentHash: 'pull-hash-same-time',
    });

    // 2) Pull sees the same PR at 10:15 -> suppressed by Push watermark.
    const emitted: Array<Record<string, unknown>> = [];
    const firstPull = relayConnectorDeltaBatch({
      ownerId,
      jobMode: 'incremental',
      connectorId: 'composio-github',
      connectionId: 'conn-1',
      accountId: 'acct-1',
      sourceInstanceId: 'composio:composio-github:acct-1',
      toolkit: 'github',
      collectionScope: 'authored-work',
      streamKind: 'activity',
      changedSourceItemIds: ['src-old'],
      ingestEvent: (evt) => emitted.push(evt as unknown as Record<string, unknown>),
      loadSourceItem: () => olderItem,
      now: tPush + 60_000,
    });
    expect(firstPull.emitted).toBe(0);
    expect(firstPull.suppressedWatermark).toBe(1);
    expect(emitted).toHaveLength(0);

    // 3) Push missed a 10:45 update; Pull catches it with newer sourceUpdatedAt -> emitted!
    const newerItem = makeSourceItem({
      id: 'src-new',
      externalId: 'pr-412',
      sourceUpdatedAt: new Date(tPullNewer).toISOString(),
      contentHash: 'pull-hash-newer',
    });
    const secondPull = relayConnectorDeltaBatch({
      ownerId,
      jobMode: 'incremental',
      connectorId: 'composio-github',
      connectionId: 'conn-1',
      accountId: 'acct-1',
      sourceInstanceId: 'composio:composio-github:acct-1',
      toolkit: 'github',
      collectionScope: 'review-requested',
      streamKind: 'activity',
      changedSourceItemIds: ['src-new'],
      ingestEvent: (evt) => emitted.push(evt as unknown as Record<string, unknown>),
      loadSourceItem: () => newerItem,
      now: tPullNewer + 30_000,
    });
    expect(secondPull.emitted).toBe(1);
    expect(emitted).toHaveLength(1);
    expect((emitted[0]!.payload as Record<string, unknown>).entityKey).toBe(entityKey);
    expect((emitted[0]!.payload as Record<string, unknown>).urgent).toBe(true);
    expect(getSignalEntityWatermark(ownerId, entityKey)?.lastChannel).toBe('pull');
  });

  it('filters automated, declined, deleted, secret, and stale items at 0-token cost', () => {
    const now = Date.parse('2026-12-29T12:00:00Z');
    const map = new Map<string, KnowledgeSourceItem>([
      ['auto', makeSourceItem({ id: 'auto', externalId: '1', metadata: { automated: true }, occurredAt: new Date(now).toISOString(), sourceUpdatedAt: new Date(now).toISOString() })],
      ['declined', makeSourceItem({ id: 'declined', externalId: '2', metadata: { declined: true }, occurredAt: new Date(now).toISOString(), sourceUpdatedAt: new Date(now).toISOString() })],
      ['deleted', makeSourceItem({ id: 'deleted', externalId: '3', deletedAt: new Date(now).toISOString(), occurredAt: new Date(now).toISOString(), sourceUpdatedAt: new Date(now).toISOString() })],
      ['secret', makeSourceItem({ id: 'secret', externalId: '4', sensitivity: 'secret', occurredAt: new Date(now).toISOString(), sourceUpdatedAt: new Date(now).toISOString() })],
      ['stale', makeSourceItem({ id: 'stale', externalId: '5', occurredAt: new Date(now - 90 * 3_600_000).toISOString(), sourceUpdatedAt: new Date(now - 90 * 3_600_000).toISOString() })],
    ]);

    const summary = relayConnectorDeltaBatch({
      ownerId,
      jobMode: 'incremental',
      connectorId: 'composio-github',
      connectionId: 'conn-1',
      accountId: 'acct-1',
      sourceInstanceId: 'composio:composio-github:acct-1',
      toolkit: 'github',
      collectionScope: 'authored-work',
      streamKind: 'activity',
      changedSourceItemIds: [...map.keys()],
      ingestEvent: vi.fn(),
      loadSourceItem: (id) => map.get(id),
      now,
    });
    expect(summary.emitted).toBe(0);
    expect(summary.suppressedNoise).toBe(5);
  });

  it('adds GitHub review-requested stream with 10m-overlap incremental watermark without breaking Linear schema args', () => {
    const ghPlan = getConnectorLearningPlan('github')!;
    const reviewStream = ghPlan.streams.find(s => s.scope === 'review-requested');
    expect(reviewStream).toBeDefined();

    const checkpoint = '2026-12-29T12:00:00.000Z';
    const cursor = encodeConnectedSourceCursor({ checkpoint });

    const ghArgs = buildConnectorLearningArguments(ghPlan, reviewStream!, { cursor }, { username: 'dev-user' });
    expect(String(ghArgs.q)).toContain('review-requested:dev-user');
    expect(String(ghArgs.q)).toContain('updated:>=2026-12-29T11:50:00Z');

    const linearPlan = getConnectorLearningPlan('linear')!;
    const linearArgs = buildConnectorLearningArguments(linearPlan, linearPlan.streams[0]!, { cursor }, {});
    expect(linearArgs).toEqual({});
  });

  it('preserves PR number & Linear identifier through normalizers so Pull events fold into SignalFold cleanly', () => {
    const now = Date.parse('2026-12-29T12:30:00Z');
    const ghNormalized = normalizeConnectedSourceResult({
      toolkit: 'github',
      actionId: 'GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS',
      result: {
        items: [{
          id: 999,
          number: 412,
          title: 'Update auth scopes',
          body: 'Please verify reset scope',
          html_url: 'https://github.com/acme/app-core/pull/412',
          repository_url: 'https://api.github.com/repos/acme/app-core',
          pull_request: { url: 'https://api.github.com/repos/acme/app-core/pulls/412' },
          user: { login: 'alice' },
          updated_at: new Date(now).toISOString(),
        }],
      },
    });
    expect(ghNormalized).toHaveLength(1);
    expect(ghNormalized[0]!.value.number).toBe(412);

    const item = makeSourceItem({
      id: 'gh-norm-1',
      externalId: ghNormalized[0]!.externalId,
      normalizedText: JSON.stringify(ghNormalized[0]!.value),
      occurredAt: new Date(now).toISOString(),
      sourceUpdatedAt: new Date(now).toISOString(),
    });

    const admittedOutcomes: string[] = [];
    relayConnectorDeltaBatch({
      ownerId,
      jobMode: 'incremental',
      connectorId: 'composio-github',
      connectionId: 'conn-1',
      accountId: 'acct-1',
      sourceInstanceId: 'composio:composio-github:acct-1',
      toolkit: 'github',
      collectionScope: 'authored-work',
      streamKind: 'activity',
      changedSourceItemIds: ['gh-norm-1'],
      ingestEvent: (evt) => {
        const res = admitSignalAtGate1(ownerId, {
          ...evt,
          schemaVersion: 1,
          ingestedAtMs: now,
          rootEventId: evt.id,
          chainDepth: 0,
        }, now);
        admittedOutcomes.push(`${res.outcome}:${res.coalesceKey}`);
      },
      loadSourceItem: () => item,
      now,
    });
    expect(admittedOutcomes).toEqual(['buffered:entity:github:pr:acme/app-core#412']);
  });
});
