import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listIndexedMemoryEntries, resetMemoryFileStoreForTest } from '../../memory-store/index.js';
import {
  closeXopcDatabase, openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import {
  extractExplicitRelationshipFollowUp,
  recordExplicitRelationshipFollowUp,
} from '../relationship-continuity.js';

describe('relationship continuity', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-relationship-continuity-'));
    vi.stubEnv('XOPC_STATE_DIR', stateDir);
    resetMemoryFileStoreForTest();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
  });

  afterEach(() => {
    resetMemoryFileStoreForTest();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    vi.unstubAllEnvs();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('only extracts explicit follow-up requests', () => {
    expect(extractExplicitRelationshipFollowUp('我明天要去面试')).toBeNull();
    expect(extractExplicitRelationshipFollowUp('明天问问我面试怎么样', 0)).toEqual({
      subject: '面试怎么样', validFrom: 86_400_000,
    });
    expect(extractExplicitRelationshipFollowUp('跟进的线索。')).toBeNull();
  });

  it('stores explicit follow-up in memory-store with chat source reference', async () => {
    const record = await recordExplicitRelationshipFollowUp({
      conversationId: 'session-1', message: '明天问问我面试怎么样', nowMs: 0,
    });
    expect(record).toMatchObject({
      subject: '面试怎么样',
      validFrom: 86_400_000,
      sourceRef: 'xopc://chat/session-1',
      receipt: {
        status: 'saved',
        relPath: 'topics/follow-ups.md',
        section: 'Follow-ups',
      },
    });
    const entries = listIndexedMemoryEntries({ kinds: ['topic'], limit: 10 });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      relPath: 'topics/follow-ups.md',
      sectionTitle: 'Follow-ups',
      sourceRef: 'xopc://chat/session-1',
    });
    expect(entries[0]?.cleanText).toContain('面试怎么样');
  });
});
