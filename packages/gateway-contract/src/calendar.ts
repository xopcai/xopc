import { z } from 'zod';

export const CalendarEventStatusSchema = z.enum(['confirmed', 'tentative', 'cancelled']);
export type CalendarEventStatus = z.infer<typeof CalendarEventStatusSchema>;

export const CalendarEventCategorySchema = z.enum([
  'work',
  'meeting',
  'focus',
  'personal',
  'deadline',
  'other',
]);
export type CalendarEventCategory = z.infer<typeof CalendarEventCategorySchema>;

export const CalendarRecurrenceFreqSchema = z.enum(['daily', 'weekdays', 'weekly', 'monthly']);
export type CalendarRecurrenceFreq = z.infer<typeof CalendarRecurrenceFreqSchema>;

export const CalendarCreatedBySchema = z.enum(['user', 'agent']);
export type CalendarCreatedBy = z.infer<typeof CalendarCreatedBySchema>;

export const CalendarRecurrenceSchema = z.object({
  freq: CalendarRecurrenceFreqSchema,
  interval: z.number().int().min(1).max(365).default(1),
  until: z.string().trim().min(1).max(64).nullable().optional(),
  count: z.number().int().min(1).max(1000).nullable().optional(),
  exceptions: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(500).default([]),
});
export type CalendarRecurrence = z.infer<typeof CalendarRecurrenceSchema>;

export const CalendarRecurrenceInputSchema = z.object({
  freq: CalendarRecurrenceFreqSchema,
  interval: z.number().int().min(1).max(365).optional(),
  until: z.string().trim().min(1).max(64).nullable().optional(),
  count: z.number().int().min(1).max(1000).nullable().optional(),
  exceptions: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(500).optional(),
});
export type CalendarRecurrenceInput = z.infer<typeof CalendarRecurrenceInputSchema>;

export const CalendarEventSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(300),
  startAt: z.string().min(1),
  endAt: z.string().min(1),
  startAtMs: z.number().int(),
  endAtMs: z.number().int(),
  allDay: z.boolean(),
  timezone: z.string().min(1).max(100),
  status: CalendarEventStatusSchema,
  category: CalendarEventCategorySchema,
  location: z.string().max(500).nullable().optional(),
  meetingUrl: z.string().max(2000).nullable().optional(),
  notes: z.string().max(20_000).nullable().optional(),
  source: z.string().min(1).max(120),
  sourceUrl: z.string().max(2000).nullable().optional(),
  externalKey: z.string().max(300).nullable().optional(),
  recurrence: CalendarRecurrenceSchema.nullable().optional(),
  createdBy: CalendarCreatedBySchema,
  conversationId: z.string().max(200).nullable().optional(),
  revision: z.number().int().positive(),
  createdAtMs: z.number().int(),
  updatedAtMs: z.number().int(),
});
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;

export const CalendarOccurrenceSchema = CalendarEventSchema.extend({
  occurrenceId: z.string().min(1),
  eventId: z.string().min(1),
  occurrenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  isRecurringInstance: z.boolean(),
});
export type CalendarOccurrence = z.infer<typeof CalendarOccurrenceSchema>;

export const CalendarEventCreateInputSchema = z.object({
  title: z.string().trim().min(1).max(300),
  startAt: z.string().trim().min(1).max(64),
  endAt: z.string().trim().min(1).max(64),
  allDay: z.boolean().optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
  status: CalendarEventStatusSchema.optional(),
  category: CalendarEventCategorySchema.optional(),
  location: z.string().trim().max(500).nullable().optional(),
  meetingUrl: z.string().trim().max(2000).nullable().optional(),
  notes: z.string().max(20_000).nullable().optional(),
  source: z.string().trim().min(1).max(120).optional(),
  sourceUrl: z.string().trim().max(2000).nullable().optional(),
  externalKey: z.string().trim().max(300).nullable().optional(),
  recurrence: CalendarRecurrenceInputSchema.nullable().optional(),
});
export type CalendarEventCreateInput = z.infer<typeof CalendarEventCreateInputSchema>;

export const CalendarEventUpdateInputSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  startAt: z.string().trim().min(1).max(64).optional(),
  endAt: z.string().trim().min(1).max(64).optional(),
  allDay: z.boolean().optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
  status: CalendarEventStatusSchema.optional(),
  category: CalendarEventCategorySchema.optional(),
  location: z.string().trim().max(500).nullable().optional(),
  meetingUrl: z.string().trim().max(2000).nullable().optional(),
  notes: z.string().max(20_000).nullable().optional(),
  source: z.string().trim().min(1).max(120).optional(),
  sourceUrl: z.string().trim().max(2000).nullable().optional(),
  externalKey: z.string().trim().max(300).nullable().optional(),
  recurrence: CalendarRecurrenceInputSchema.nullable().optional(),
  expectedRevision: z.number().int().positive().optional(),
  scope: z.enum(['series', 'occurrence']).optional(),
  occurrenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type CalendarEventUpdateInput = z.infer<typeof CalendarEventUpdateInputSchema>;

export const CalendarFreeSlotSchema = z.object({
  startAt: z.string().min(1),
  endAt: z.string().min(1),
  startAtMs: z.number().int(),
  endAtMs: z.number().int(),
  durationMinutes: z.number().int().nonnegative(),
});
export type CalendarFreeSlot = z.infer<typeof CalendarFreeSlotSchema>;

export const CalendarUpdatedRealtimeEventSchema = z.object({
  action: z.enum(['created', 'updated', 'deleted', 'batch_upserted']),
  eventId: z.string().optional(),
  eventIds: z.array(z.string()).optional(),
  updatedAtMs: z.number().int(),
});
export type CalendarUpdatedRealtimeEvent = z.infer<typeof CalendarUpdatedRealtimeEventSchema>;
