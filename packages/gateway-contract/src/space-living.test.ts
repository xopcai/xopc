import { describe, expect, it } from 'vitest';

import {
  HostEffectSpecSchema,
  SpaceCaptureRequestSchema,
  SpaceDecisionPackReviewRequestSchema,
  SpaceFeedDeclarationSchema,
  SpaceMemorySliceKeySchema,
  SpacePromoteRequestSchema,
  SpaceRecipeDeclarationSchema,
  SpaceRecipeRunRequestSchema,
  SpaceRecordReviewInputSchema,
  SpaceRecordSchema,
  SpaceSurfacingConditionSchema,
  SpaceVisibilityScheduleSchema,
  SpaceWidgetProjectionSchema,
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

  it('validates feed declarations, promote requests, and quick captures', () => {
    const feed = SpaceFeedDeclarationSchema.parse({
      id: 'flight-price-watch',
      title: '机票价格追踪',
      sourceKind: 'web_watch',
      targetCollection: 'watches',
      defaultIntervalMinutes: 360,
    });
    expect(feed.defaultMode).toBe('inbox');
    expect(feed.maxItemsPerDay).toBe(30);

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

  it('validates surfacing conditions, enhanced widget projections, and promote_to_space host effect', () => {
    const cond = SpaceSurfacingConditionSchema.parse({
      kind: 'date_within_days',
      collection: 'itinerary',
      dateField: 'date',
      withinDays: 7,
    });
    const schedule = SpaceVisibilityScheduleSchema.parse({
      id: 'trip-window',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      startMinute: 0,
      endMinute: 1440,
      conditions: [cond],
    });
    expect(schedule.conditions).toHaveLength(1);

    const proj = SpaceWidgetProjectionSchema.parse({
      collection: 'priorities',
      variant: 'checklist',
      titleField: 'title',
      doneField: 'done',
      showOnHome: true,
      quickAction: { label: '快速添加', kind: 'quick_add' },
    });
    expect(proj.maxItems).toBe(3);

    const effect = HostEffectSpecSchema.parse({
      kind: 'promote_to_space',
      surfaceId: 'surf-1',
      suggestedTitle: '京都预算看板',
    });
    expect(effect.kind).toBe('promote_to_space');

    const recipe = SpaceRecipeDeclarationSchema.parse({
      id: 'draft-price-match',
      title: '起草降价保价申诉',
      kind: 'decision_pack_draft',
      targetCollection: 'watches',
      allowedWriteActions: ['cli:gmail.send_draft'],
    });
    expect(recipe.maxCostMicroUsd).toBe(200_000);

    const runReq = SpaceRecipeRunRequestSchema.parse({ input: { recordId: 'rec-1' } });
    expect(runReq.triggerKind).toBe('manual');

    const reviewReq = SpaceDecisionPackReviewRequestSchema.parse({
      decision: 'approve',
      digest: 'abc123',
    });
    expect(reviewReq.decision).toBe('approve');

    expect(SpaceMemorySliceKeySchema.parse('finance.currency')).toBe('finance.currency');
  });
});
