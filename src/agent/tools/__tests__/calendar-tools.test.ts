import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseProductDeliveryText } from '@xopcai/gateway-contract';

import { CalendarService } from '../../../calendar/index.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { createPersonalCalendarTool } from '../personal-calendar-tool.js';
import { createXopcUseTool } from '../xopc-use-tool.js';

describe('calendar agent tools (personal_calendar & xopc_use)', () => {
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

  it('supports batch_upsert, agenda, and free-slot queries via personal_calendar', async () => {
    const tool = createPersonalCalendarTool({
      getCalendarService: () => calendar,
      getCurrentConversationId: () => 'conv-1',
    });

    const imported = await tool.execute('call-1', {
      command: 'batch_upsert',
      items: [
        {
          title: 'Q4 Launch Readiness',
          startAt: '2026-12-03T14:00:00+08:00',
          endAt: '2026-12-03T15:00:00+08:00',
          timezone: 'Asia/Shanghai',
          source: 'feishu',
          sourceUrl: 'https://feishu.cn/event/1',
          externalKey: 'feishu-1',
          category: 'meeting',
        },
        {
          title: 'Client Demo',
          startAt: '2026-12-03T16:00:00+08:00',
          endAt: '2026-12-03T17:00:00+08:00',
          timezone: 'Asia/Shanghai',
          source: 'dingtalk',
          externalKey: 'dt-2',
          category: 'meeting',
        },
      ],
    });

    const text = imported.content[0]?.type === 'text' ? imported.content[0].text : '';
    const delivery = parseProductDeliveryText(text);
    expect(delivery?.operation).toBe('created');
    expect(delivery?.presentation?.kind).toBe('table');
    if (delivery?.presentation?.kind === 'table') {
      expect(delivery.presentation.items).toHaveLength(2);
      expect(delivery.presentation.items[0]?.kind).toBe('calendar_event');
    }

    const freeRes = await tool.execute('call-2', {
      command: 'find_free_slots',
      start: '2026-12-03',
      end: '2026-12-03',
      timezone: 'Asia/Shanghai',
      workHoursStart: '13:00',
      workHoursEnd: '18:00',
      minDurationMinutes: 30,
    });
    const freeJson = JSON.parse(
      freeRes.content[0]?.type === 'text' ? freeRes.content[0].text : '{}',
    );
    expect(freeJson.ok).toBe(true);
    expect(freeJson.slots).toHaveLength(3); // 13-14, 15-16, 17-18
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
