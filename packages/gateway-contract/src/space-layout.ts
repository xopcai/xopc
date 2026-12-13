import { z } from 'zod';

import { SpaceCollectionNameSchema } from './space-records.js';

export const ReplaceableMobileTabSchema = z.enum(['conversations', 'workbench', 'notes', 'library']);

export const SpaceSurfacingConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pending_inbox_gte'),
    minCount: z.number().int().min(1).max(100).default(1),
  }),
  z.strictObject({
    kind: z.literal('pending_decisions_gte'),
    minCount: z.number().int().min(1).max(50).default(1),
  }),
  z.strictObject({
    kind: z.literal('date_within_days'),
    collection: SpaceCollectionNameSchema,
    dateField: z.string().min(1).max(64),
    withinDays: z.number().int().min(0).max(90),
    excludeDoneField: z.string().min(1).max(64).optional(),
  }),
  z.strictObject({
    kind: z.literal('field_threshold'),
    collection: SpaceCollectionNameSchema,
    field: z.string().min(1).max(64),
    operator: z.enum(['gt', 'gte', 'lt', 'lte', 'eq']),
    value: z.union([z.number(), z.string(), z.boolean()]),
  }),
]);

export const SpaceVisibilityScheduleSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  enabled: z.boolean().default(true),
  /** 0 = Sunday .. 6 = Saturday */
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  /** Minutes since midnight in local/configured timezone [0..1439] */
  startMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(1).max(1440),
  timezone: z.string().trim().min(1).max(80).optional(),
  priorityOnAttention: z.boolean().default(true),
  conditions: z.array(SpaceSurfacingConditionSchema).max(6).optional(),
}).refine((value) => value.endMinute > value.startMinute, {
  message: 'endMinute must be greater than startMinute',
  path: ['endMinute'],
});

export const SpaceMobilePinEntrySchema = z.strictObject({
  slot: z.union([z.literal(0), z.literal(1)]),
  extensionId: z.string().min(1),
  mode: z.enum(['fixed', 'scheduled']).default('fixed'),
});

export const SpaceWidgetProjectionSchema = z.strictObject({
  collection: z.string().min(1).max(64),
  variant: z.enum(['checklist', 'kpi', 'countdown', 'inbox_summary']).default('checklist').optional(),
  titleField: z.string().min(1).max(64),
  doneField: z.string().min(1).max(64).optional(),
  metricField: z.string().min(1).max(64).optional(),
  dateField: z.string().min(1).max(64).optional(),
  metricLabel: z.string().max(40).optional(),
  maxItems: z.number().int().min(1).max(5).default(3),
  showOnHome: z.boolean().default(true).optional(),
  quickAction: z.strictObject({
    label: z.string().min(1).max(24),
    kind: z.enum(['open_space', 'quick_add', 'run_recipe']),
    recipeId: z.string().min(1).max(64).optional(),
  }).optional(),
});

export const SpaceGlancePreviewItemSchema = z.strictObject({
  recordId: z.string().min(1),
  title: z.string().min(1).max(160),
  subtitle: z.string().max(120).optional(),
  done: z.boolean().optional(),
});

export const SpaceGlanceCardSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  title: z.string().min(1).max(80),
  icon: z.string().max(16).optional(),
  href: z.string().min(1),
  priorityScore: z.number().int().nonnegative(),
  reasonBadge: z.string().max(60).optional(),
  metricText: z.string().max(80).optional(),
  pendingInboxCount: z.number().int().nonnegative().default(0),
  pendingDecisionCount: z.number().int().nonnegative().default(0),
  previewItems: z.array(SpaceGlancePreviewItemSchema).max(5).default([]),
  updatedAtMs: z.number().int().nonnegative(),
});

export const SpacesGlancesResponseSchema = z.strictObject({
  glances: z.array(SpaceGlanceCardSchema).max(12),
  recommendedMobileDynamicAppId: z.string().min(1).nullable().default(null),
  evaluatedAtMs: z.number().int().nonnegative(),
});

export const MobileTabOrderEntrySchema = z.string().trim().min(1).max(160);

export const SpacesLayoutSchema = z.strictObject({
  desktopPins: z.array(z.string().min(1)).max(50),
  mobilePins: z.array(SpaceMobilePinEntrySchema).max(2),
  replacedMobileTabs: z.array(ReplaceableMobileTabSchema).max(4),
  mobileTabOrder: z.array(MobileTabOrderEntrySchema).max(4).default([]),
  dynamicSlotIndex: z.union([z.literal(0), z.literal(1)]).nullable().default(null),
  schedules: z.record(z.string(), z.array(SpaceVisibilityScheduleSchema).max(10)),
  updatedAtMs: z.number().int().nonnegative(),
});

export const SpacesLayoutPatchSchema = z.strictObject({
  desktopPins: z.array(z.string().min(1)).max(50).optional(),
  mobilePins: z.array(SpaceMobilePinEntrySchema).max(2).optional(),
  replacedMobileTabs: z.array(ReplaceableMobileTabSchema).max(4).optional(),
  mobileTabOrder: z.array(MobileTabOrderEntrySchema).max(4).optional(),
  dynamicSlotIndex: z.union([z.literal(0), z.literal(1)]).nullable().optional(),
  schedules: z.record(z.string(), z.array(SpaceVisibilityScheduleSchema).max(10)).optional(),
});

export type ReplaceableMobileTab = z.infer<typeof ReplaceableMobileTabSchema>;
export type SpaceSurfacingCondition = z.infer<typeof SpaceSurfacingConditionSchema>;
export type SpaceVisibilitySchedule = z.infer<typeof SpaceVisibilityScheduleSchema>;
export type SpaceMobilePinEntry = z.infer<typeof SpaceMobilePinEntrySchema>;
export type SpaceWidgetProjection = z.infer<typeof SpaceWidgetProjectionSchema>;
export type SpaceGlancePreviewItem = z.infer<typeof SpaceGlancePreviewItemSchema>;
export type SpaceGlanceCard = z.infer<typeof SpaceGlanceCardSchema>;
export type SpacesGlancesResponse = z.infer<typeof SpacesGlancesResponseSchema>;
export type SpacesLayout = z.infer<typeof SpacesLayoutSchema>;
export type SpacesLayoutPatch = z.infer<typeof SpacesLayoutPatchSchema>;
