import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedComposioCatalog } from '../../__tests__/composio-catalog-fixture.js';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import type { Config } from '../../../config/schema.js';
import {
  closeXopcDatabase,
  getKnowledgeSourceCursor,
  getSqliteDatabase,
  listKnowledgeSourceItems,
  listKnowledgeSyncRuns,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  upsertConnectorConnection,
  upsertConnectorInstallation,
} from '../../../storage/sqlite/index.js';
import type { ComposioSessionsAdapter } from '../../composio-sessions.js';
import { decodeConnectedSourceCursor } from '../connected-source-cursor.js';
import { ingestComposioConnectedSource, ingestLocalFolderSource } from '../connected-source-ingestion.js';
import { installConnector } from '../../install.js';
import { buildConnectorLearningArguments, getConnectorLearningPlan } from '../learning-recipes.js';

describe('connected source ingestion', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-connector-memory-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedComposioCatalog();
    seedTestAgentCatalog();
    upsertConnectorInstallation({
      id: 'composio-gmail-local-owner',
      connectorId: 'composio-gmail',
      principalId: 'local-owner',
      enabled: true,
      allowedAgentIds: ['main'],
      maxScope: 'read',
      confirmationPolicy: 'writes',
      selectedAccountIds: null,
    });
    upsertConnectorConnection({
      id: 'gmail-work',
      installationId: 'composio-gmail-local-owner',
      connectorId: 'composio-gmail',
      provider: 'composio',
      principalId: 'local-owner',
      providerConnectionId: 'ca_work',
      identity: { email: 'work@example.com' },
      status: 'active',
      isDefault: true,
      metadata: { toolkit: 'gmail' },
    });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('stores read-only external results as normalized, active, cited knowledge', async () => {
    const executeWithPolicy = vi.fn(async () => ({
      decision: 'allowed' as const,
      result: {
        messages: [{
          id: 'mail-1',
          subject: 'Quarterly plan',
          sender: { email: 'lead@example.com' },
          attendees: [{ displayName: 'Planning Team', email: 'planning@example.com' }],
          apiKey: 'sk-this-must-never-enter-memory',
        }],
      },
    }));
    const result = await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-gmail',
      collectionScope: 'messages',
      streamKind: 'activity',
      actionId: 'GMAIL_FETCH_EMAILS',
      arguments: { query: 'quarterly plan' },
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });
    expect(executeWithPolicy).toHaveBeenCalledOnce();
    const [recordId] = result.recordIds;
    const [sourceItem] = listKnowledgeSourceItems();
    expect(sourceItem).toMatchObject({
      id: recordId,
      sourceInstanceId: 'composio:composio-gmail:account:gmail-work',
      itemType: 'email',
      synthesisStatus: 'completed',
      metadata: {
        connectorId: 'composio-gmail',
        connectionId: 'gmail-work',
        toolkit: 'gmail',
        people: ['lead@example.com'],
      },
    });
    const chunk = getSqliteDatabase()
      .prepare('SELECT text FROM knowledge_source_chunks WHERE source_item_id = ? LIMIT 1')
      .get(recordId!) as { text?: string } | undefined;
    expect(chunk?.text).toBeTruthy();
    expect(chunk?.text).not.toContain('sk-this-must-never-enter-memory');
    expect(listKnowledgeSyncRuns()[0]).toMatchObject({
      sourceInstanceId: 'composio:composio-gmail:account:gmail-work',
      status: 'succeeded',
      itemsSeen: 1,
      itemsCreated: 1,
    });

    executeWithPolicy.mockResolvedValueOnce({
      decision: 'allowed' as const,
      result: { messages: [{ id: 'mail-1', subject: 'Quarterly plan approved' }] },
    });
    const updated = await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-gmail',
      collectionScope: 'messages',
      streamKind: 'activity',
      actionId: 'GMAIL_FETCH_EMAILS',
      arguments: { query: 'quarterly plan' },
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });
    expect(updated.recordIds).toEqual([recordId]);
    expect(listKnowledgeSourceItems()).toHaveLength(1);
    expect(listKnowledgeSyncRuns()[0]).toMatchObject({ itemsCreated: 0, itemsUpdated: 1 });
    const updatedChunk = getSqliteDatabase()
      .prepare('SELECT text FROM knowledge_source_chunks WHERE source_item_id = ? LIMIT 1')
      .get(recordId!) as { text?: string } | undefined;
    expect(updatedChunk?.text).toContain('Quarterly plan approved');
  });

  it('follows opaque provider pages before committing the source cursor', async () => {
    const executeWithPolicy = vi.fn()
      .mockResolvedValueOnce({
        decision: 'allowed' as const,
        result: { data: { messages: [{ id: 'mail-page-1', subject: 'Atlas one' }], nextPageToken: 'page-2' } },
      })
      .mockResolvedValueOnce({
        decision: 'allowed' as const,
        result: { data: { messages: [{ id: 'mail-page-2', subject: 'Atlas two' }] } },
      });
    const plan = getConnectorLearningPlan('gmail')!;
    const stream = plan.streams[0]!;
    const result = await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-gmail',
      collectionScope: stream.scope,
      streamKind: stream.kind,
      actionId: stream.actionId,
      arguments: stream.arguments,
      buildArguments: (pull) => buildConnectorLearningArguments(plan, stream, pull, { email: 'work@example.com' }),
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });

    expect(result.itemsSeen).toBe(2);
    expect(executeWithPolicy).toHaveBeenCalledTimes(2);
    expect(executeWithPolicy.mock.calls[1]?.[0]).toMatchObject({ args: { page_token: 'page-2' } });
    const cursor = decodeConnectedSourceCursor(getKnowledgeSourceCursor(result.sourceInstanceId, stream.scope));
    expect(cursor?.checkpoint).toBeTruthy();
    expect(cursor?.pageToken).toBeUndefined();
  });

  it('reduces the page size after a Composio payload-too-large response', async () => {
    const executeWithPolicy = vi.fn()
      .mockRejectedValueOnce(new Error('413 {"error":{"code":4345,"slug":"ToolRouterV2_PayloadTooLarge"}}'))
      .mockResolvedValueOnce({
        decision: 'allowed' as const,
        result: { data: { messages: [{ id: 'mail-page-1' }], nextPageToken: 'page-2' } },
      })
      .mockResolvedValueOnce({
        decision: 'allowed' as const,
        result: { data: { messages: [{ id: 'mail-page-2' }] } },
      });
    const plan = getConnectorLearningPlan('gmail')!;
    const stream = plan.streams[0]!;

    const result = await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-gmail',
      collectionScope: stream.scope,
      streamKind: stream.kind,
      actionId: stream.actionId,
      arguments: stream.arguments,
      buildArguments: (pull) => buildConnectorLearningArguments(plan, stream, pull, { email: 'work@example.com' }),
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });

    expect(result.itemsSeen).toBe(2);
    expect(executeWithPolicy).toHaveBeenCalledTimes(3);
    expect(executeWithPolicy.mock.calls[0]?.[0]).toMatchObject({ args: { max_results: 50 } });
    expect(executeWithPolicy.mock.calls[1]?.[0]).toMatchObject({ args: { max_results: 25 } });
    expect(executeWithPolicy.mock.calls[2]?.[0]).toMatchObject({
      args: { max_results: 25, page_token: 'page-2' },
    });
    expect(listKnowledgeSyncRuns()[0]).toMatchObject({ status: 'succeeded', itemsSeen: 2 });
  });

  it('ignores an empty nested connector result', async () => {
    const executeWithPolicy = vi.fn(async () => ({
      decision: 'allowed' as const,
      result: { data: { messages: [] }, error: null },
    }));
    const result = await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-gmail',
      collectionScope: 'messages',
      streamKind: 'activity',
      actionId: 'GMAIL_FETCH_EMAILS',
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });

    expect(result.recordIds).toEqual([]);
    expect(listKnowledgeSourceItems()).toEqual([]);
    expect(listKnowledgeSyncRuns()[0]).toMatchObject({
      status: 'succeeded',
      itemsSeen: 0,
      itemsCreated: 0,
    });
  });

  it('rejects write actions from the memory ingestion path', async () => {
    await expect(ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-gmail',
      collectionScope: 'messages',
      streamKind: 'activity',
      actionId: 'GMAIL_SEND_EMAIL',
      agentId: 'main',
      adapter: {} as ComposioSessionsAdapter,
    })).rejects.toThrow(/read action/);
  });

  it('syncs curated GitHub activity through the shared knowledge source adapter', async () => {
    upsertConnectorInstallation({
      id: 'composio-github-local-owner',
      connectorId: 'composio-github',
      principalId: 'local-owner',
      enabled: true,
      allowedAgentIds: ['main'],
      maxScope: 'read',
      confirmationPolicy: 'writes',
      selectedAccountIds: null,
    });
    upsertConnectorConnection({
      id: 'github-work',
      installationId: 'composio-github-local-owner',
      connectorId: 'composio-github',
      provider: 'composio',
      principalId: 'local-owner',
      providerConnectionId: 'ca_github',
      identity: { username: 'octocat' },
      status: 'active',
      isDefault: true,
      metadata: { toolkit: 'github' },
    });
    const executeWithPolicy = vi.fn(async () => ({
      decision: 'allowed' as const,
      result: { items: [{ id: 'commit-1', message: 'Ship connected source learning' }] },
    }));

    await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-github',
      collectionScope: 'commits',
      streamKind: 'activity',
      actionId: 'GITHUB_LIST_COMMITS',
      arguments: { owner: 'xopc-ai', repo: 'xopc' },
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });

    expect(listKnowledgeSourceItems()).toContainEqual(expect.objectContaining({
      sourceInstanceId: 'composio:composio-github:account:github-work',
      externalId: 'GITHUB_LIST_COMMITS:commit-1',
      itemType: 'development_activity',
      metadata: expect.objectContaining({ connectorId: 'composio-github' }),
    }));
  });

  it('indexes GitHub repository inventory without turning it into memory', async () => {
    upsertConnectorInstallation({
      id: 'composio-github-local-owner',
      connectorId: 'composio-github',
      principalId: 'local-owner',
      enabled: true,
      allowedAgentIds: ['main'],
      maxScope: 'read',
      confirmationPolicy: 'writes',
      selectedAccountIds: null,
    });
    upsertConnectorConnection({
      id: 'github-work',
      installationId: 'composio-github-local-owner',
      connectorId: 'composio-github',
      provider: 'composio',
      principalId: 'local-owner',
      providerConnectionId: 'ca_github',
      identity: { username: 'octocat' },
      status: 'active',
      isDefault: true,
      metadata: { toolkit: 'github' },
    });
    const executeWithPolicy = vi.fn(async () => ({
      decision: 'allowed' as const,
      result: { data: { repositories: [{ id: 42, full_name: 'xopcai/xopc', updated_at: '2026-08-05T09:42:08Z' }] } },
    }));

    const result = await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-github',
      collectionScope: 'repositories',
      streamKind: 'inventory',
      actionId: 'GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER',
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });

    expect(result.recordIds).toEqual([]);
    expect(listKnowledgeSourceItems()).toContainEqual(expect.objectContaining({
      externalId: '42',
      itemType: 'repository',
      synthesisStatus: 'ignored',
      metadata: expect.objectContaining({ observationKind: 'inventory', actorAttributed: false }),
    }));
  });

  it('normalizes calendar events from the provider data envelope', async () => {
    upsertConnectorInstallation({
      id: 'composio-googlecalendar-local-owner',
      connectorId: 'composio-googlecalendar',
      principalId: 'local-owner',
      enabled: true,
      allowedAgentIds: ['main'],
      maxScope: 'read',
      confirmationPolicy: 'writes',
      selectedAccountIds: null,
    });
    upsertConnectorConnection({
      id: 'calendar-work',
      installationId: 'composio-googlecalendar-local-owner',
      connectorId: 'composio-googlecalendar',
      provider: 'composio',
      principalId: 'local-owner',
      providerConnectionId: 'ca_calendar',
      identity: { email: 'work@example.com' },
      status: 'active',
      isDefault: true,
      metadata: { toolkit: 'googlecalendar' },
    });
    const executeWithPolicy = vi.fn(async () => ({
      decision: 'allowed' as const,
      result: { data: {
        items: [{
          id: 'event-1',
          summary: 'Weekly planning',
          start: { dateTime: '2026-08-05T09:00:00+08:00' },
          attendees: [{ email: 'lead@example.com' }],
        }],
        nextSyncToken: 'calendar-sync-2',
      } },
    }));

    const result = await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-googlecalendar',
      collectionScope: 'events',
      streamKind: 'activity',
      actionId: 'GOOGLECALENDAR_SYNC_EVENTS',
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });

    expect(listKnowledgeSourceItems()).toContainEqual(expect.objectContaining({
      externalId: 'event-1',
      itemType: 'calendar_event',
      occurredAt: '2026-08-05T01:00:00.000Z',
      metadata: expect.objectContaining({
        logicalEventKey: 'googlecalendar:event:event-1',
        people: ['lead@example.com'],
      }),
    }));
    expect(decodeConnectedSourceCursor(getKnowledgeSourceCursor(result.sourceInstanceId, 'events')))
      .toMatchObject({ syncToken: 'calendar-sync-2' });
  });

  it('attributes Google Calendar events via self markers, filters declined events, backfills identity, and keeps 250+ events per page', async () => {
    upsertConnectorInstallation({
      id: 'composio-googlecalendar-local-owner',
      connectorId: 'composio-googlecalendar',
      principalId: 'local-owner',
      enabled: true,
      allowedAgentIds: ['main'],
      maxScope: 'read',
      confirmationPolicy: 'writes',
      selectedAccountIds: null,
    });
    upsertConnectorConnection({
      id: 'calendar-self',
      installationId: 'composio-googlecalendar-local-owner',
      connectorId: 'composio-googlecalendar',
      provider: 'composio',
      principalId: 'local-owner',
      providerConnectionId: 'ca_calendar_self',
      identity: {},
      status: 'active',
      isDefault: true,
      metadata: { toolkit: 'googlecalendar' },
    });
    const bulkEvents = Array.from({ length: 250 }, (_, idx) => ({
      id: `evt-${idx + 1}`,
      summary: `Recurring sync ${idx + 1}`,
      start: { dateTime: '2026-08-05T09:00:00+08:00' },
      organizer: idx === 0
        ? { email: 'self@example.com', self: true }
        : { email: 'self@example.com' },
    }));
    bulkEvents.push({
      id: 'evt-declined',
      summary: 'Declined invite',
      start: { dateTime: '2026-08-06T09:00:00+08:00' },
      organizer: { email: 'other@example.com' },
      attendees: [{ email: 'self@example.com', self: true, responseStatus: 'declined' }],
    } as unknown as (typeof bulkEvents)[number]);
    const executeWithPolicy = vi.fn(async () => ({
      decision: 'allowed' as const,
      result: { data: { items: bulkEvents, nextSyncToken: 'cal-sync-bulk' } },
    }));

    const result = await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-googlecalendar',
      collectionScope: 'events',
      streamKind: 'activity',
      actionId: 'GOOGLECALENDAR_SYNC_EVENTS',
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });

    expect(result.itemsSeen).toBe(251);
    const items = listKnowledgeSourceItems({ sourceInstanceId: result.sourceInstanceId, limit: 300 });
    expect(items).toHaveLength(251);
    const owned = items.find((item) => item.externalId === 'evt-2');
    const declined = items.find((item) => item.externalId === 'evt-declined');
    expect(owned?.metadata.actorAttributed).toBe(true);
    expect(declined?.metadata.actorAttributed).toBe(false);
    expect(declined?.metadata.declined).toBe(true);
  });

  it('normalizes Linear issues as work context', async () => {
    upsertConnectorInstallation({
      id: 'composio-linear-local-owner',
      connectorId: 'composio-linear',
      principalId: 'local-owner',
      enabled: true,
      allowedAgentIds: ['main'],
      maxScope: 'read',
      confirmationPolicy: 'writes',
      selectedAccountIds: null,
    });
    upsertConnectorConnection({
      id: 'linear-work',
      installationId: 'composio-linear-local-owner',
      connectorId: 'composio-linear',
      provider: 'composio',
      principalId: 'local-owner',
      providerConnectionId: 'ca_linear',
      identity: { workspace: 'xopc' },
      status: 'active',
      isDefault: true,
      metadata: { toolkit: 'linear' },
    });
    const executeWithPolicy = vi.fn(async () => ({
      decision: 'allowed' as const,
      result: { items: [{ id: 'XOPC-42', title: 'Build the connector knowledge pipeline', assignee: { email: 'owner@example.com' } }] },
    }));

    await ingestComposioConnectedSource({
      config: {} as Config,
      connectorId: 'composio-linear',
      collectionScope: 'issues',
      streamKind: 'activity',
      actionId: 'LINEAR_LIST_ISSUES',
      agentId: 'main',
      adapter: { executeWithPolicy } as unknown as ComposioSessionsAdapter,
    });

    expect(listKnowledgeSourceItems()).toContainEqual(expect.objectContaining({
      sourceInstanceId: 'composio:composio-linear:account:linear-work',
      externalId: 'XOPC-42',
      itemType: 'external_task',
      metadata: expect.objectContaining({ people: ['owner@example.com'] }),
    }));
  });

  it('ingests an installed local knowledge folder end to end', async () => {
    const notesPath = join(stateDir, 'notes');
    mkdirSync(notesPath);
    writeFileSync(join(notesPath, 'profile.md'), '# Preferences\nThe user prefers concise status updates.');
    const config = {} as Config;
    await installConnector(config, 'local-files', { config: { rootPath: notesPath } });

    const result = await ingestLocalFolderSource({ config, connectorId: 'local-files', agentId: 'main' });

    expect(result.recordIds).toHaveLength(1);
    expect(listKnowledgeSourceItems()).toContainEqual(expect.objectContaining({
      id: result.recordIds[0],
      sourceInstanceId: 'local-folder:local-files',
      externalId: 'profile.md',
      itemType: 'local_file',
      synthesisStatus: 'completed',
    }));
    const chunksFor = (itemId: string) => getSqliteDatabase()
      .prepare('SELECT text FROM knowledge_source_chunks WHERE source_item_id = ?')
      .all(itemId) as Array<{ text: string }>;
    expect(chunksFor(result.recordIds[0]!).length).toBeGreaterThan(0);

    unlinkSync(join(notesPath, 'profile.md'));
    await ingestLocalFolderSource({ config, connectorId: 'local-files', agentId: 'main' });

    expect(listKnowledgeSourceItems({ includeDeleted: true })).toContainEqual(expect.objectContaining({
      externalId: 'profile.md',
      synthesisStatus: 'ignored',
      deletedAt: expect.any(String),
    }));
    expect(chunksFor(result.recordIds[0]!)).toEqual([]);

    const restoredPath = join(notesPath, 'profile.md');
    writeFileSync(restoredPath, '# Preferences\nThe user prefers concise status updates and weekly summaries.');
    const future = new Date(Date.now() + 1_000);
    utimesSync(restoredPath, future, future);
    await ingestLocalFolderSource({ config, connectorId: 'local-files', agentId: 'main' });

    expect(listKnowledgeSourceItems()).toContainEqual(expect.objectContaining({
      externalId: 'profile.md',
      synthesisStatus: 'completed',
    }));
    expect(listKnowledgeSourceItems()[0]?.deletedAt).toBeUndefined();
    expect(chunksFor(result.recordIds[0]!)[0]?.text).toContain('weekly summaries');
  });
});
