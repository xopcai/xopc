import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CalendarService } from '../../../calendar/index.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { createXopcUseTool } from '../xopc-use-tool.js';

describe('calendar agent tools (xopc_use)', () => {
  let tempDir: string;
  let calendar: CalendarService;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-cal-tools-'));
    openXopcDatabase(join(tempDir, 'xopc.db'));
    getSqliteDatabase().exec('DELETE FROM calendar_events');
    calendar = new CalendarService();
  });

  afterEach(() => {
    closeXopcDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('supports xopc_use(mode="calendar") including dryRun and upsert', async () => {
    const tool = createXopcUseTool({
      getCalendarService: () => calendar,
      getCurrentConversationId: () => 'conv-2',
    });

    const dry = await tool.execute('call-dry', {
      mode: 'calendar',
      command: 'upsert',
      dryRun: true,
      args: {
        title: 'Board Sync',
        startAt: '2026-12-05T10:00:00+08:00',
        endAt: '2026-12-05T11:00:00+08:00',
        timezone: 'Asia/Shanghai',
        source: 'web',
        externalKey: 'board-1',
      },
    });
    expect(dry.details.dryRun).toBe(true);
    expect(calendar.listEvents()).toHaveLength(0);

    const created = await tool.execute('call-live', {
      mode: 'calendar',
      command: 'upsert',
      args: {
        title: 'Board Sync',
        startAt: '2026-12-05T10:00:00+08:00',
        endAt: '2026-12-05T11:00:00+08:00',
        timezone: 'Asia/Shanghai',
        source: 'web',
        externalKey: 'board-1',
      },
    });
    expect(created.details.delivery?.primary?.kind).toBe('calendar_event');
    expect(calendar.listEvents()).toHaveLength(1);
  });
});
