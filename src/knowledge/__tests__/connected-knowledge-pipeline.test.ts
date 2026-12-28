import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  closeXopcDatabase,
  listKnowledgeSourceItems,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  upsertKnowledgeSourceItems,
} from '../../storage/sqlite/index.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { createContextEvidence } from '../../storage/sqlite/context-evidence-repository.js';
import { grantUnderstandingConsent } from '../../user-context/sources/consent-repository.js';
import { upsertUnderstandingSourceGrant } from '../../user-context/sources/repository.js';
import { startConnectedKnowledgeCoordinator } from '../coordinator.js';
import { ConnectedKnowledgePipeline } from '../connected-knowledge-pipeline.js';

function listChunks(sourceItemId: string): Array<{ text: string; source_version: string }> {
  return getSqliteDatabase()
    .prepare('SELECT text, source_version FROM knowledge_source_chunks WHERE source_item_id = ? ORDER BY ordinal ASC')
    .all(sourceItemId) as Array<{ text: string; source_version: string }>;
}

describe('ConnectedKnowledgePipeline', () => {
  let stateDir: string;
  let pipeline: ConnectedKnowledgePipeline;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-connected-knowledge-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    pipeline = new ConnectedKnowledgePipeline({
      agentId: 'main', workspaceId: '/workspace', workerId: 'test-worker',
    });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('turns bounded source content into traceable knowledge_source_chunks without writing knowledge_items', async () => {
    const [source] = upsertKnowledgeSourceItems([{
      sourceInstanceId: 'composio:gmail:work', collectionScope: 'messages', externalId: 'message-1',
      itemType: 'gmail:message', occurredAt: '2026-07-20T08:30:00.000Z', contentHash: 'hash-1',
      normalizedText: 'Quarterly planning review is on Tuesday at 10:00.',
      metadata: { connectorId: 'gmail', agentId: 'main', workspaceId: '/workspace' },
      sensitivity: 'personal', synthesisPipeline: 'connected_knowledge',
    }]).items;

    const result = await pipeline.processPending('composio:gmail:work');
    expect(result).toMatchObject({ claimed: 1, completed: 1, ignored: 0, failed: 0, recordIds: [source!.id] });
    expect(listChunks(source!.id)).toEqual([
      { text: 'Quarterly planning review is on Tuesday at 10:00.', source_version: 'hash-1' },
    ]);
  });

  it('updates source chunks when content changes and removes them when the source is deleted', async () => {
    const base = {
      sourceInstanceId: 'composio:notion:personal', collectionScope: 'pages', externalId: 'page-1',
      itemType: 'notion:page', occurredAt: '2026-07-19T12:00:00.000Z',
      metadata: { connectorId: 'notion' }, synthesisPipeline: 'connected_knowledge' as const,
    };
    const [firstItem] = upsertKnowledgeSourceItems([{ ...base, contentHash: 'hash-1', normalizedText: 'Checklist is ready.' }]).items;
    const first = await pipeline.processPending(base.sourceInstanceId);
    expect(first.recordIds).toEqual([firstItem!.id]);
    expect(listChunks(firstItem!.id)[0]?.text).toBe('Checklist is ready.');

    upsertKnowledgeSourceItems([{ ...base, contentHash: 'hash-2', normalizedText: 'Checklist is approved.' }]);
    await pipeline.processPending(base.sourceInstanceId);
    expect(listChunks(firstItem!.id)).toEqual([
      { text: 'Checklist is approved.', source_version: 'hash-2' },
    ]);

    upsertKnowledgeSourceItems([{
      ...base, contentHash: 'hash-2', normalizedText: 'Checklist is approved.',
      deletedAt: '2026-07-20T09:00:00.000Z',
    }]);
    await pipeline.processPending(base.sourceInstanceId);
    expect(listChunks(firstItem!.id)).toEqual([]);
  });

  it('purges expired raw source items and chunks without suppressing future ingestion', async () => {
    const sourceInstanceId = 'composio:gmail:retention';
    const [expiredItem] = upsertKnowledgeSourceItems([{
      sourceInstanceId, collectionScope: 'messages', externalId: 'old-message', itemType: 'gmail:message',
      occurredAt: new Date(Date.now() - 8 * 86_400_000).toISOString(), contentHash: 'old-hash',
      normalizedText: 'Old bounded content.', metadata: { connectorId: 'gmail' },
      synthesisPipeline: 'connected_knowledge',
    }]).items;
    const processed = await pipeline.processPending(sourceInstanceId);
    expect(processed.completed).toBe(1);
    expect(listChunks(expiredItem!.id)).toHaveLength(1);
    const db = getSqliteDatabase();
    createContextEvidence({
      sourceType: 'connector',
      sourceInstanceId,
      sourceItemId: expiredItem!.id,
      sourceRef: 'knowledge-source://old',
      redactedExcerpt: 'Old raw quote.',
      trustLevel: 'untrusted',
      observedAt: Date.now(),
    });
    const grant = upsertUnderstandingSourceGrant({
      sourceKey: 'gmail:retention', adapterId: 'connector:gmail', category: 'mail', platform: 'all',
      displayName: 'Mail', accessMode: 'continuous', retentionPolicy: 'bounded_raw',
      processingPolicy: 'local_only', config: { sourceInstanceId },
    });
    grantUnderstandingConsent({
      grantId: grant.id, purposes: ['work_assistance'], allowedDomains: ['goals'], deniedDomains: [],
      allowedFields: ['content'], accessMode: 'continuous', lookbackDays: 30, rawRetentionDays: 7,
      processingPolicy: 'local_only', disclosureVersion: 'test',
    });
    upsertKnowledgeSourceItems([{
      sourceInstanceId: 'other', collectionScope: 'messages', externalId: 'other', itemType: 'gmail:message',
      occurredAt: '2026-06-01T08:00:00.000Z', contentHash: 'hash', normalizedText: 'Other account.',
      metadata: { connectorId: 'gmail' }, synthesisPipeline: 'connected_knowledge',
    }]);
    const coordinator = startConnectedKnowledgeCoordinator({
      resolvePipelineOptions: () => ({ agentId: 'main', workspaceId: '/workspace' }),
    });
    try {
      await coordinator.runNow();
    } finally {
      coordinator.stop();
    }
    expect(listKnowledgeSourceItems({ sourceInstanceId: 'other' })).toHaveLength(1);
    expect(listKnowledgeSourceItems({ sourceInstanceId })).toEqual([]);
    expect(listChunks(expiredItem!.id)).toEqual([]);
    expect(db.prepare(`SELECT 1 FROM context_evidence
      WHERE source_instance_id = ? AND redacted_excerpt IS NOT NULL`).get(sourceInstanceId)).toBeUndefined();
    expect(db.prepare('SELECT 1 FROM memory_suppressions').get()).toBeUndefined();
  });
});
