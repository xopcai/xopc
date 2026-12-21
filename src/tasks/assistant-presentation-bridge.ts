import type { TaskResultDelivery, TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import { recordAssistantPerformance } from '../assistant/performance.js';
import {
  isGenericReportFileName,
  resolveAssistantReportTitle,
  stripInlineMarkdown,
} from '../assistant/reply-report-title.js';
import {
  hasAvailableReportDeliverable,
  prepareAssistantReplyResult,
  releaseAssistantReplyResult,
  type AssistantReplyResult,
} from '../assistant/reply-result.js';
import { getAssistantByConversation } from '../assistant/repository.js';

export type { AssistantReplyResult };

/**
 * Narrow presentation boundary isolating Personal Assistant ("Ada") formatting
 * and telemetry from the core TaskResultDeliveryService execution loop.
 */
export interface TaskAssistantPresentationBridge {
  isAssistantConversation(conversationId: string): boolean;
  prepareReplyResult(input: {
    delivery: TaskResultDelivery;
    report: string;
    objective: string;
    taskVersion: number;
  }): Promise<AssistantReplyResult | undefined>;
  releaseReplyResult(result: AssistantReplyResult | undefined): Promise<void>;
  hasAvailableReportDeliverable(deliverables: readonly TurnOutcomeDeliverable[]): boolean;
  isGenericReportFileName(fileName: string): boolean;
  resolveReportTitle(input: {
    report: string;
    taskTitle: string;
    objective: string;
    zh: boolean;
  }): { fileName: string };
  stripInlineMarkdown(text: string): string;
  recordDeliveryPerformance(input: Parameters<typeof recordAssistantPerformance>[0]): void;
}

export const defaultTaskAssistantPresentationBridge: TaskAssistantPresentationBridge = {
  isAssistantConversation: (conversationId) => Boolean(getAssistantByConversation(conversationId)),
  prepareReplyResult: (input) => prepareAssistantReplyResult(input),
  releaseReplyResult: (result) => releaseAssistantReplyResult(result),
  hasAvailableReportDeliverable: (deliverables) => hasAvailableReportDeliverable(deliverables),
  isGenericReportFileName: (fileName) => isGenericReportFileName(fileName),
  resolveReportTitle: (input) => resolveAssistantReportTitle(input),
  stripInlineMarkdown: (text) => stripInlineMarkdown(text),
  recordDeliveryPerformance: (input) => recordAssistantPerformance(input),
};
