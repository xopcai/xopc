import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CapabilityError } from '../../capabilities/runtime/errors.js';
import { openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { businessHandoff } from '../business-handoff.js';
import { SpaceRecordsStore } from '../records-store.js';
import type { LocalAppService } from '../service.js';
import type { LocalApp } from '../types.js';

describe('businessHandoff', () => {
  let tempDir: string;
  let records: SpaceRecordsStore;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-business-handoff-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
    records = new SpaceRecordsStore();
  });

  afterEach(() => {
    resetXopcDatabaseSingletonForTest();
    rmSync(tempDir, { recursive: true, force: true });
  });

  function makeApp(slug: string, collectionName: string): LocalApp {
    const workspaceRoot = join(tempDir, slug);
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(
      join(workspaceRoot, 'xopc.extension.json'),
      JSON.stringify({
        id: `ext-${slug}`,
        name: slug,
        version: '1.0.0',
        ui: {
          main: 'ui/index.html',
          permissions: ['storage'],
          collections: [
            {
              name: collectionName,
              title: collectionName,
              fields: [
                { key: 'title', type: 'string', required: true },
                { key: 'sourceRef', type: 'string' },
              ],
            },
          ],
        },
      }),
      'utf8',
    );
    return {
      id: `app-${slug}`,
      extensionId: `ext-${slug}`,
      name: slug,
      workspaceRoot,
      sourceKind: 'store',
      storePackageName: slug,
      customized: false,
      enabled: true,
      status: 'installed',
      installationState: 'installed',
      activeReleaseId: `rel-${slug}`,
    } as LocalApp;
  }

  function createService(apps: LocalApp[]): LocalAppService {
    return {
      findByExtensionId: (extId: string) => apps.find((a) => a.extensionId === extId) ?? null,
      list: () => apps,
      getUiGrant: (extId: string) => ({
        granted: true,
        extensionId: extId,
        manifestDigest: `digest-${extId}`,
        grantRevision: `grant-${extId}`,
        permissions: ['storage'],
      }),
      assertUiPermission: vi.fn(),
      records,
    } as unknown as LocalAppService;
  }

  it('previews, creates, and deduplicates timesheet -> deliverables handoff without leading separator when date is missing', () => {
    const timesheet = makeApp('timesheet', 'time_entries');
    const delivery = makeApp('delivery-review', 'deliverables');
    const service = createService([timesheet, delivery]);

    const { record: source } = records.upsert(
      timesheet.extensionId,
      'time_entries',
      {
        data: {
          title: 'Homepage design',
          project: 'Website',
          client: 'Acme',
          minutes: 90,
          rate: 100,
          billed: '未结算',
        },
      },
      'user',
    );

    const preview = businessHandoff(service, timesheet.extensionId, {
      recordId: source.recordId,
      version: source.version,
      target: 'deliverables',
    });
    expect(preview.preview).toBeDefined();
    expect(preview.preview?.existing).toBe(false);
    expect(preview.preview?.summary).not.toContain('·  ·');

    const created = businessHandoff(service, timesheet.extensionId, {
      recordId: source.recordId,
      version: source.version,
      target: 'deliverables',
      confirmation: preview.preview!.confirmation,
    });
    expect(created.record?.data).toMatchObject({
      title: 'Homepage design',
      amount: 150,
      status: '准备中',
      note: '90 分钟 · 100 元/小时',
      sourceRef: `time_entries:${source.recordId}`,
    });
    expect(created.deduplicated).toBe(false);

    const secondPreview = businessHandoff(service, timesheet.extensionId, {
      recordId: source.recordId,
      version: source.version,
      target: 'deliverables',
    });
    expect(secondPreview.preview?.existing).toBe(true);

    const deduped = businessHandoff(service, timesheet.extensionId, {
      recordId: source.recordId,
      version: source.version,
      target: 'deliverables',
      confirmation: secondPreview.preview!.confirmation,
    });
    expect(deduped.deduplicated).toBe(true);
    expect(deduped.record?.recordId).toBe(created.record?.recordId);
  });

  it('rejects handoff with REVISION_CONFLICT when a legacy sourceRef target record was deleted or is pending', () => {
    const timesheet = makeApp('timesheet', 'time_entries');
    const delivery = makeApp('delivery-review', 'deliverables');
    const service = createService([timesheet, delivery]);

    const { record: source } = records.upsert(
      timesheet.extensionId,
      'time_entries',
      {
        data: {
          title: 'Legacy item',
          project: 'Website',
          client: 'Acme',
          date: '2026-12-01',
          minutes: 60,
          rate: 200,
          billed: '未结算',
        },
      },
      'user',
    );

    const { record: legacy } = records.upsert(
      delivery.extensionId,
      'deliverables',
      {
        data: { title: 'Legacy item', sourceRef: `time_entries:${source.recordId}` },
        reviewState: 'pending',
      },
      'user',
    );

    expect(() =>
      businessHandoff(service, timesheet.extensionId, {
        recordId: source.recordId,
        version: source.version,
        target: 'deliverables',
      }),
    ).toThrow(CapabilityError);

    records.review(delivery.extensionId, 'deliverables', legacy.recordId, { decision: 'accept' });
    records.delete(delivery.extensionId, 'deliverables', legacy.recordId, 'user');

    expect(() =>
      businessHandoff(service, timesheet.extensionId, {
        recordId: source.recordId,
        version: source.version,
        target: 'deliverables',
      }),
    ).toThrow(/目标记录已删除或未确认/);
  });

  it('rejects disallowed routes and stale confirmation tokens', () => {
    const delivery = makeApp('delivery-review', 'deliverables');
    const invoice = makeApp('invoice-tracker', 'payments');
    const service = createService([delivery, invoice]);

    const { record: source } = records.upsert(
      delivery.extensionId,
      'deliverables',
      {
        data: { title: 'Final build', project: 'Website', client: 'Acme', status: '已验收', amount: 300 },
      },
      'user',
    );

    expect(() =>
      businessHandoff(service, delivery.extensionId, {
        recordId: source.recordId,
        version: source.version,
        target: 'time_entries',
      }),
    ).toThrow(/只允许官方商务应用之间的指定交接/);

    expect(() =>
      businessHandoff(service, delivery.extensionId, {
        recordId: source.recordId,
        version: source.version,
        target: 'payments',
        confirmation: '0'.repeat(64),
      }),
    ).toThrow(/交接内容已变化/);
  });
});
