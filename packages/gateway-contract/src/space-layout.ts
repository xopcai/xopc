import { z } from 'zod';

export const ReplaceableMobileTabSchema = z.enum(['conversations', 'workbench', 'notes', 'library']);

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
  titleField: z.string().min(1).max(64),
  doneField: z.string().min(1).max(64).optional(),
  metricLabel: z.string().max(40).optional(),
  maxItems: z.number().int().min(1).max(5).default(3),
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
export type SpaceVisibilitySchedule = z.infer<typeof SpaceVisibilityScheduleSchema>;
export type SpaceMobilePinEntry = z.infer<typeof SpaceMobilePinEntrySchema>;
export type SpaceWidgetProjection = z.infer<typeof SpaceWidgetProjectionSchema>;
export type SpacesLayout = z.infer<typeof SpacesLayoutSchema>;
export type SpacesLayoutPatch = z.infer<typeof SpacesLayoutPatchSchema>;
