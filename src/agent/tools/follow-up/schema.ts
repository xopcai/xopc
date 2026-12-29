import {
  PRODUCT_DELIVERY_VERSION,
  type OneShotFollowUpDto,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';
import { Type, type Static } from '@sinclair/typebox';

import type { Config } from '../../../config/schema.js';

export const NEGATED_FOLLOW_UP_RE =
  /^(?:请)?(?:不要|别|不用|无需|不必).*(?:跟进|关注|盯|监控|提醒)|^(?:please\s+)?(?:don't|do\s+not|never)\s+(?:follow|watch|monitor|track|remind)/iu;

const EVENT_SOURCES = [
  'gmail', 'calendar', 'github', 'linear', 'browser', 'desktop',
] as const;

const EventSourceSchema = Type.Object({
  source: Type.Unsafe<(typeof EVENT_SOURCES)[number]>(Type.String({ enum: [...EVENT_SOURCES] })),
  keyword: Type.Optional(Type.String({ maxLength: 200 })),
  sender: Type.Optional(Type.String({ maxLength: 200 })),
}, { additionalProperties: false });

export const FOLLOW_UP_COMMANDS = [
  'matter_create',
  'matter_list',
  'matter_end',
  'matter_reopen',
  'matter_takeover',
  'follow',
  'update',
  'check',
  'stop',
  'list',
  'settings',
] as const;

export const FollowUpSchema = Type.Object({
  command: Type.Unsafe<(typeof FOLLOW_UP_COMMANDS)[number]>(Type.String({ enum: [...FOLLOW_UP_COMMANDS] })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
  includeInterests: Type.Optional(Type.Boolean()),
  id: Type.Optional(Type.String()),
  title: Type.Optional(Type.String({ maxLength: 140 })),
  goal: Type.Optional(Type.String({ maxLength: 800 })),
  notifyWhen: Type.Optional(Type.String({ maxLength: 400 })),
  doneCriteria: Type.Optional(Type.String({ maxLength: 400 })),
  deadlineLocal: Type.Optional(Type.String()),
  deliveryPreference: Type.Optional(Type.Unsafe<'auto' | 'chat' | 'inbox'>(Type.String({ enum: ['auto', 'chat', 'inbox'] }))),
  checkIntervalMinutes: Type.Optional(Type.Integer({ minimum: 15, maximum: 10080 })),
  urls: Type.Optional(Type.Array(Type.String({ maxLength: 2000 }), { maxItems: 4 })),
  eventSources: Type.Optional(Type.Array(EventSourceSchema, { maxItems: 4 })),
  searchQueries: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 3 })),
  matterStatus: Type.Optional(Type.Unsafe<'active' | 'paused' | 'resolved' | 'ended' | 'all'>(Type.String({ enum: ['active', 'paused', 'resolved', 'ended', 'all'] }))),
  endedReason: Type.Optional(Type.Unsafe<'goal_achieved' | 'user_stopped' | 'agreed_expiry'>(Type.String({ enum: ['goal_achieved', 'user_stopped', 'agreed_expiry'] }))),
  eventCondition: Type.Optional(Type.String({ maxLength: 500 })),
  expectedVersion: Type.Optional(Type.Integer({ minimum: 1 })),
  userNote: Type.Optional(Type.String({ maxLength: 600 })),
  subject: Type.Optional(Type.String({ maxLength: 160 })),
  summary: Type.Optional(Type.String({ maxLength: 1600 })),
  nextCheckAt: Type.Optional(Type.Number()),
  nextCheckLocal: Type.Optional(Type.String()),
  validUntil: Type.Optional(Type.Number()),
  validUntilLocal: Type.Optional(Type.String()),
  oneShot: Type.Optional(Type.Boolean({ description: 'One-shot Task reminder only.' })),
  taskId: Type.Optional(Type.String()),
  waitId: Type.Optional(Type.String()),
  destination: Type.Optional(Type.Unsafe<'assistant'>(Type.String({ enum: ['assistant'] }))),
  confirmReplace: Type.Optional(Type.Boolean()),
  projectId: Type.Optional(Type.String()),
  mode: Type.Optional(Type.Unsafe<'off' | 'follow_up' | 'balanced'>(Type.String({ enum: ['off', 'follow_up', 'balanced'] }))),
  feedback: Type.Optional(Type.Unsafe<'stop' | 'defer' | 'adjust'>(Type.String({ enum: ['stop', 'defer', 'adjust'] }))),
  preparation: Type.Optional(Type.Unsafe<'brief' | 'thorough'>(Type.String({ enum: ['brief', 'thorough'] }))),
  versionId: Type.Optional(Type.String()),
}, { additionalProperties: false });

export type FollowUpInput = Static<typeof FollowUpSchema>;

export interface FollowUpToolDeps {
  getConversationId: () => string | undefined;
  getConfig: () => Config | undefined;
  canReadTask?: (taskId: string) => boolean;
  onFollowUpUpdated?: (info: { followUpId: string; taskId: string; conversationId: string }) => void;
}

export function followUpDeliveryEnvelope(
  followUp: OneShotFollowUpDto,
  operation: 'created' | 'updated',
): ProductDeliveryEnvelope {
  return {
    version: PRODUCT_DELIVERY_VERSION,
    operation,
    primary: {
      kind: 'follow_up',
      id: followUp.followUpId,
      title: followUp.taskTitle ?? followUp.subject,
      summary: followUp.waitSummary ?? followUp.summary,
      status: followUp.displayState,
      revision: String(followUp.revision),
      ...(followUp.projectId ? { projectId: followUp.projectId } : {}),
      capabilities: ['open'],
    },
  };
}
