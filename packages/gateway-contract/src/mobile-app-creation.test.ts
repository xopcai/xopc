import { describe, expect, it } from 'vitest';

import {
  LocalAppRecordSchema,
  MobileAppBlueprintConfirmRequestSchema,
  MobileAppBuildJobSchema,
  MobileAppCreateRequestSchema,
  SpaceMobileRefineRequestSchema,
  SpaceQuickSettingsPatchSchema,
} from './index.js';

describe('mobile-app-creation contracts', () => {
  it('parses a mobile create request with recipe and defaults autoPublish to true', () => {
    const parsed = MobileAppCreateRequestSchema.parse({
      idea: '每天喝咖啡记杯数和咖啡因总量',
      recipe: {
        id: 'hydration',
        title: '饮水与运动打卡',
        selections: {
          goalMl: '2000',
          tracks: ['water', 'workout'],
          reminder: true,
        },
      },
    });
    expect(parsed.autoPublish).toBe(true);
    expect(parsed.recipe?.selections.reminder).toBe(true);
  });

  it('validates build jobs, blueprint confirmations, and quick settings patches', () => {
    const job = MobileAppBuildJobSchema.parse({
      jobId: 'job-1',
      appId: 'app-1',
      extensionId: 'local-coffee-1234abcd',
      mode: 'create',
      stage: 'ready',
      progress: 1,
      label: '已就绪',
      previewMeta: {
        name: '咖啡因追踪器',
        icon: '☕️',
        collections: ['coffee_logs'],
      },
      releaseId: 'rel-1',
      seedRecordCount: 3,
      suggestedRefinements: ['加7天趋势图', '加每日上限', '换暖色调'],
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_010_000,
    });
    expect(job.stage).toBe('ready');

    const confirm = MobileAppBlueprintConfirmRequestSchema.parse({
      name: '咖啡因追踪器',
      icon: '☕️',
      enabledFeatureIds: ['quick_log', 'daily_ring'],
    });
    expect(confirm.enabledFeatureIds).toHaveLength(2);

    const quick = SpaceQuickSettingsPatchSchema.parse({
      name: '咖啡日志',
      icon: '☕️',
      accentPreset: 'clay',
    });
    expect(quick.accentPreset).toBe('clay');
  });

  it('allows annotated image on SpaceMobileRefineRequestSchema and appearance fields on LocalAppRecordSchema', () => {
    const refine = SpaceMobileRefineRequestSchema.parse({
      instruction: '把圈出来的卡片改成两列',
      annotatedImage: {
        mimeType: 'image/jpeg',
        base64: 'aGVsbG8td29ybGQtYmFzZTY0LWltYWdl',
      },
      autoPublishIfSamePermissions: true,
    });
    expect(refine.viewport).toBe('mobile');
    expect(refine.annotatedImage?.mimeType).toBe('image/jpeg');

    const record = LocalAppRecordSchema.parse({
      id: 'app-1',
      extensionId: 'local-coffee-1234abcd',
      projectId: 'proj-1',
      name: '咖啡因追踪器',
      idea: '记录每日咖啡',
      status: 'installed',
      workspaceRoot: '/tmp/app',
      draftVersion: 1,
      activeVersion: 1,
      activeReleaseId: 'rel-1',
      installationState: 'installed',
      enabled: true,
      createdAt: 1,
      updatedAt: 2,
      icon: '☕️',
      accentPreset: 'emerald',
      seedRecordCount: 3,
      suggestedRefinements: ['加周趋势图'],
    });
    expect(record.icon).toBe('☕️');
    expect(record.seedRecordCount).toBe(3);
  });
});
