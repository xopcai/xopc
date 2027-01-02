import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  HostEffectSpecSchema,
  SpaceBlueprintExportSchema,
  SpaceCaptureRequestSchema,
  SpaceMemorySliceKeySchema,
  SpacePromoteRequestSchema,
  SpaceRecordReviewInputSchema,
  SpaceRecordSchema,
  SpaceVisibilityScheduleSchema,
} from './index.js';

describe('Living Spaces gateway contracts', () => {
  it('accepts record provenance, review state, and dedupe keys while staying backward compatible', () => {
    const legacy = SpaceRecordSchema.parse({
      extensionId: 'local-app-1',
      collection: 'expenses',
      recordId: 'rec-1',
      data: { amount: 42 },
      version: 1,
      updatedAtMs: 1_700_000_000_000,
      updatedBy: 'user',
    });
    expect(legacy.reviewState).toBeUndefined();

    const enriched = SpaceRecordSchema.parse({
      extensionId: 'local-app-1',
      collection: 'expenses',
      recordId: 'rec-2',
      data: { merchant: 'ANA', amount: 3200 },
      version: 1,
      updatedAtMs: 1_700_000_000_000,
      updatedBy: 'automation',
      reviewState: 'pending',
      feedDedupeKey: 'gmail-receipts:abc123',
      sourceOrigin: {
        sourceKind: 'connector_ingestion',
        feedId: 'gmail-receipts',
        title: 'ANA Booking Confirmation',
        excerpt: 'Flight NH962 confirmed',
        confidence: 0.94,
        capturedAtMs: 1_700_000_000_000,
      },
    });
    expect(enriched.reviewState).toBe('pending');
    expect(enriched.sourceOrigin?.sourceKind).toBe('connector_ingestion');

    const review = SpaceRecordReviewInputSchema.parse({
      decision: 'accept',
      patchData: { category: '交通' },
    });
    expect(review.decision).toBe('accept');
  });

  it('validates v1 blueprints strictly and rejects unknown keys', () => {
    expect(z.toJSONSchema(SpaceBlueprintExportSchema).type).toBe('object');
    const blueprint = SpaceBlueprintExportSchema.parse({
      schemaVersion: 1,
      format: 'xopc-space-blueprint',
      slug: 'expenses',
      name: 'Expenses',
      uiFiles: [{ path: 'ui/index.html', content: '<main>Expenses</main>' }],
      exportedAtMs: 1_700_000_000_000,
    });
    expect(blueprint.uiFiles[0]?.content).toContain('Expenses');
    expect(() =>
      SpaceBlueprintExportSchema.parse({
        schemaVersion: 1,
        format: 'xopc-space-blueprint',
        slug: 'expenses',
        name: 'Expenses',
        feeds: [],
        uiFiles: [{ path: 'ui/index.html', content: '<main>Expenses</main>' }],
        exportedAtMs: 1_700_000_000_000,
      }),
    ).toThrow();
  });

  it('validates promote requests and quick captures', () => {
    const promote = SpacePromoteRequestSchema.parse({
      sourceKind: 'browser_tabs',
      title: '东京 5 日自由行',
      payload: {
        kind: 'browser_tabs',
        tabs: [
          { url: 'https://example.com/tokyo-1', title: '东京浅草寺攻略', excerpt: '交通与开放时间' },
        ],
      },
    });
    expect(promote.autoPinDesktop).toBe(true);

    const capture = SpaceCaptureRequestSchema.parse({
      appId: 'app-1',
      channel: 'chrome_extension',
      title: 'Local-first software',
      url: 'https://inkandswitch.com/local-first/',
    });
    expect(capture.reviewState).toBe('pending');
  });

  it('validates visibility schedules, scoped memory and promote_to_space host effect', () => {
    const schedule = SpaceVisibilityScheduleSchema.parse({
      id: 'trip-window',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      startMinute: 0,
      endMinute: 1440,
    });
    expect(schedule.enabled).toBe(true);

    const effect = HostEffectSpecSchema.parse({
      kind: 'promote_to_space',
      surfaceId: 'surf-1',
      suggestedTitle: '京都预算看板',
    });
    expect(effect.kind).toBe('promote_to_space');

    expect(SpaceMemorySliceKeySchema.parse('finance.currency')).toBe('finance.currency');
  });
});
