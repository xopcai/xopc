import {
  PRODUCT_DELIVERY_VERSION,
  type PersonalOneShotFollowUpDto,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';
import { Type, type Static } from '@sinclair/typebox';

import type { Config } from '../../../config/schema.js';
import type { MatterInvestigatorService } from '../../../proactive-hub/matter-investigator.js';

export const NEGATED_FOLLOW_UP_RE =
  /^(?:请)?(?:不要|别|不用|无需|不必).*(?:跟进|关注|盯|监控|提醒)|^(?:please\s+)?(?:don't|do\s+not|never)\s+(?:follow|watch|monitor|track|remind)/iu;

const EVENT_SOURCES = [
  'gmail', 'calendar', 'github', 'linear', 'local_folder', 'local_git', 'browser', 'desktop',
] as const;

const EventSourceSchema = Type.Object({
  source: Type.Unsafe<(typeof EVENT_SOURCES)[number]>(Type.String({ enum: [...EVENT_SOURCES] })),
  keyword: Type.Optional(Type.String({ maxLength: 200 })),
  sender: Type.Optional(Type.String({ maxLength: 200 })),
}, { additionalProperties: false });

export const PERSONAL_ATTENTION_COMMANDS = [
  'follow',
  'update',
  'check',
  'stop',
  'list',
  'settings',
] as const;

export const PersonalAttentionSchema = Type.Object({
  command: Type.Unsafe<(typeof PERSONAL_ATTENTION_COMMANDS)[number]>(Type.String({
    enum: [...PERSONAL_ATTENTION_COMMANDS],
  })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
  includeInterests: Type.Optional(Type.Boolean({ description: 'For list, return silent interest candidates.' })),
  id: Type.Optional(Type.String()),
  title: Type.Optional(Type.String({ maxLength: 140, description: 'Concise title of the follow-up matter.' })),
  goal: Type.Optional(Type.String({ maxLength: 800, description: 'What the user wants tracked or followed up on.' })),
  notifyWhen: Type.Optional(Type.String({ maxLength: 400, description: 'What change or deadline deserves contacting the user.' })),
  doneCriteria: Type.Optional(Type.String({ maxLength: 400, description: 'Condition that marks the matter resolved.' })),
  deadlineLocal: Type.Optional(Type.String({ description: 'Optional deadline YYYY-MM-DDTHH:mm in user timezone.' })),
  deliveryPreference: Type.Optional(Type.Unsafe<'auto' | 'chat' | 'inbox'>(Type.String({ enum: ['auto', 'chat', 'inbox'] }))),
  checkIntervalMinutes: Type.Optional(Type.Integer({ minimum: 15, maximum: 10080, description: 'Check interval in minutes (min 15).' })),
  urls: Type.Optional(Type.Array(Type.String({ maxLength: 2000 }), { maxItems: 4, description: 'Public http/https URLs to monitor.' })),
  eventSources: Type.Optional(Type.Array(EventSourceSchema, { maxItems: 4, description: 'External/local event sources to bind.' })),
  searchQueries: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 3, description: 'Read-only web search queries for periodic checks.' })),
  matterStatus: Type.Optional(Type.Unsafe<'active' | 'paused' | 'resolved'>(Type.String({ enum: ['active', 'paused', 'resolved'] }))),
  userNote: Type.Optional(Type.String({ maxLength: 600, description: 'Note or context update for the matter timeline.' })),
  subject: Type.Optional(Type.String({ maxLength: 160 })),
  summary: Type.Optional(Type.String({ maxLength: 1600 })),
  nextCheckAt: Type.Optional(Type.Number()),
  nextCheckLocal: Type.Optional(Type.String({ description: 'Preferred check time YYYY-MM-DDTHH:mm in user timezone.' })),
  validUntil: Type.Optional(Type.Number()),
  validUntilLocal: Type.Optional(Type.String({ description: 'End deadline YYYY-MM-DDTHH:mm for one-shot follow-up.' })),
  oneShot: Type.Optional(Type.Boolean({ description: 'True for a one-shot reminder tied to a Task pending item.' })),
  taskId: Type.Optional(Type.String()),
  waitId: Type.Optional(Type.String({ description: 'TaskWait ID when following up on a pending item.' })),
  destination: Type.Optional(Type.Unsafe<'personal' | 'workbench'>(Type.String({ enum: ['personal', 'workbench'] }))),
  confirmReplace: Type.Optional(Type.Boolean({ description: 'True after explicit confirmation to replace active follow-up.' })),
  projectId: Type.Optional(Type.String()),
  mode: Type.Optional(Type.Unsafe<'off' | 'follow_up' | 'balanced'>(Type.String({ enum: ['off', 'follow_up', 'balanced'] }))),
  feedback: Type.Optional(Type.Unsafe<'stop' | 'defer' | 'adjust'>(Type.String({ enum: ['stop', 'defer', 'adjust'] }))),
  preparation: Type.Optional(Type.Unsafe<'brief' | 'thorough'>(Type.String({ enum: ['brief', 'thorough'] }))),
  versionId: Type.Optional(Type.String({ description: 'Latest strategy version ID when undoing a thread strategy adjustment.' })),
}, { additionalProperties: false });

export type PersonalAttentionInput = Static<typeof PersonalAttentionSchema>;

export interface PersonalAttentionToolDeps {
  getConversationId: () => string | undefined;
  getConfig: () => Config | undefined;
  canReadTask?: (taskId: string) => boolean;
  onFollowUpUpdated?: (info: { followUpId: string; taskId: string; conversationId: string }) => void;
  getMatterInvestigator?: () => MatterInvestigatorService | undefined;
  onMatterMutated?: (info: { matterId: string; kind: 'created' | 'updated' | 'resolved' }) => void;
}

export function followUpDeliveryEnvelope(
  followUp: PersonalOneShotFollowUpDto,
  operation: 'created' | 'updated',
): ProductDeliveryEnvelope {
  return {
    version: PRODUCT_DELIVERY_VERSION,
    operation,
    primary: {
      kind: 'personal_follow_up',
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
