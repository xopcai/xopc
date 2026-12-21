import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getKnowledgeItem, listKnowledgeItems } from '../../knowledge-memory/index.js';
import {
  closeXopcDatabase,
  listKnowledgeSourceItems,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  upsertKnowledgeSourceItems,
} from '../../storage/sqlite/index.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { grantUnderstandingConsent } from '../../user-context/sources/consent-repository.js';
import { upsertUnderstandingSourceGrant } from '../../user-context/sources/repository.js';
import { startConnectedKnowledgeCoordinator } from '../coordinator.js';
import { ConnectedKnowledgePipeline } from '../connected-knowledge-pipeline.js';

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

  it('turns bounded source content into a scoped, traceable source index', async () => {
    const [source] = upsertKnowledgeSourceItems([{
      sourceInstanceId: 'composio:gmail:work', collectionScope: 'messages', externalId: 'message-1',
      itemType: 'gmail:message', occurredAt: '2026-07-20T08:30:00.000Z', contentHash: 'hash-1',
      normalizedText: 'Quarterly planning review is on Tuesday at 10:00.',
      metadata: { connectorId: 'gmail', agentId: 'main', workspaceId: '/workspace' },
      sensitivity: 'personal', synthesisPipeline: 'connected_knowledge',
    }]).items;

    const result = await pipeline.processPending('composio:gmail:work');
    expect(result).toMatchObject({ claimed: 1, completed: 1, ignored: 0, failed: 0 });
    expect(getKnowledgeItem(result.recordIds[0]!)).toMatchObject({
      kind: 'workspace_fact', status: 'active', scope: { type: 'workspace', id: '/workspace' },
      recordClass: 'source_index', originClass: 'untrusted',
      source: { provider: 'gmail', sourceItemId: source!.id },
    });
    expect(listKnowledgeItems().some((item) => item.canonicalKey.startsWith('source-day:'))).toBe(false);
  });

  it('updates stable knowledge and archives it when the source is deleted', async () => {
    const base = {
      sourceInstanceId: 'composio:notion:personal', collectionScope: 'pages', externalId: 'page-1',
      itemType: 'notion:page', occurredAt: '2026-07-19T12:00:00.000Z',
      metadata: { connectorId: 'notion' }, synthesisPipeline: 'connected_knowledge' as const,
    };
    upsertKnowledgeSourceItems([{ ...base, contentHash: 'hash-1', normalizedText: 'Checklist is ready.' }]);
    const first = await pipeline.processPending(base.sourceInstanceId);
    const knowledgeId = first.recordIds[0]!;
    upsertKnowledgeSourceItems([{ ...base, contentHash: 'hash-2', normalizedText: 'Checklist is approved.' }]);
    await pipeline.processPending(base.sourceInstanceId);
    expect(getKnowledgeItem(knowledgeId)?.content).toBe('Checklist is approved.');

    upsertKnowledgeSourceItems([{
      ...base, contentHash: 'hash-2', normalizedText: 'Checklist is approved.',
      deletedAt: '2026-07-20T09:00:00.000Z',
    }]);
    await pipeline.processPending(base.sourceInstanceId);
    expect(getKnowledgeItem(knowledgeId)?.status).toBe('archived');
  });

  it('purges expired raw source indexes and revisions without suppressing future ingestion', async () => {
    const sourceInstanceId = 'composio:gmail:retention';
    upsertKnowledgeSourceItems([{
      sourceInstanceId, collectionScope: 'messages', externalId: 'old-message', itemType: 'gmail:message',
      occurredAt: new Date(Date.now() - 8 * 86_400_000).toISOString(), contentHash: 'old-hash',
      normalizedText: 'Old bounded content.', metadata: { connectorId: 'gmail' },
      synthesisPipeline: 'connected_knowledge',
    }]);
    const processed = await pipeline.processPending(sourceInstanceId);
    const db = getSqliteDatabase();
    db.prepare(`INSERT INTO knowledge_revisions(revision_id, knowledge_id, content, source_json, created_at)
      VALUES ('retention-revision', ?, 'Old raw revision.', '{}', ?)`).run(processed.recordIds[0]!, Date.now());
    db.prepare(`UPDATE context_evidence SET redacted_excerpt = 'Old raw quote.'
      WHERE source_instance_id = ?`).run(sourceInstanceId);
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
    expect(getKnowledgeItem(processed.recordIds[0]!)).toBeUndefined();
    expect(getSqliteDatabase().prepare('SELECT 1 FROM knowledge_revisions WHERE knowledge_id = ?')
      .get(processed.recordIds[0]!)).toBeUndefined();
    expect(db.prepare(`SELECT 1 FROM context_evidence
      WHERE source_instance_id = ? AND redacted_excerpt IS NOT NULL`).get(sourceInstanceId)).toBeUndefined();
    expect(db.prepare('SELECT 1 FROM memory_suppressions').get()).toBeUndefined();
  });
});
