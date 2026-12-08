import {
  imageContentBlocksToAttachments,
} from '@/features/chat/messages/assistant-message-images';
import { getActivityTiming } from '@/features/chat/messages/activity-timing';
import { filterVisibleSteps } from '@/features/chat/messages/assistant-steps-summary';
import type {
  ImageContent,
  Message,
  MessageAttachment,
  MessageContent,
  ReasoningLevel,
  TextContent,
  ThinkingContent,
  ToolUseContent,
} from '@/features/chat/messages/messages.types';
import {
  collectTurnActivityBlocks,
} from '@/features/chat/messages/turn-activity';
import {
  extractSearchSources,
  type SearchSource,
} from '@/features/chat/tool-results/search-source-utils';
import { extractProductDelivery } from '@/features/chat/product-delivery/product-delivery';
import { isProductDeliveryVisibleResult } from '@/features/chat/product-delivery/product-delivery-model';
import type { ProductDeliveryEnvelope } from '@xopcai/gateway-contract';
import { browserActivityForTurn } from './browser-activity-card';
import { assistantAnswerContent } from './assistant-turn-content';
import {
  extractCloudEndpointTurnState,
  type CloudEndpointTurnState,
} from './cloud-endpoint-turn-cards';

export type AssistantTurnLifecycleState =
  | 'starting'
  | 'reasoning'
  | 'using_tool'
  | 'answering'
  | 'completed'
  | 'partial';

export interface AssistantTurnViewModel {
  answerContent: MessageContent[];
  workLog: AssistantTurnWorkLogPresentation;
  answer: {
    started: boolean;
    showStreamingCursor: boolean;
  };
  lifecycle: {
    state: AssistantTurnLifecycleState;
    activeTool?: ToolUseContent;
  };
  outcome: Message['outcome'];
  resultRevision?: number;
  deliveries: Array<{ key: string; delivery: ProductDeliveryEnvelope }>;
  browserActivity?: ReturnType<typeof browserActivityForTurn>;
  cloudEndpointState?: CloudEndpointTurnState;
  attachments?: MessageAttachment[];
  sources: SearchSource[];
}

export type AssistantWorkLogItem = TextContent | ThinkingContent | ToolUseContent;

export interface AssistantTurnWorkLogPresentation {
  items: AssistantWorkLogItem[];
  active: boolean;
  status: 'running' | 'completed' | 'partial' | 'failed';
  expandedByDefault: boolean;
  compact: boolean;
  startedAt?: number;
  durationMs?: number;
}

function isTurnResultDelivery(delivery: ProductDeliveryEnvelope): boolean {
  if (!isProductDeliveryVisibleResult(delivery)) return false;
  if (delivery.presentation || delivery.projectComparison || delivery.related?.length) return true;
  if (!delivery.primary) return false;
  return delivery.primary.kind !== 'note'
    || delivery.operation === 'created'
    || delivery.operation === 'updated';
}

export function buildAssistantTurnViewModel({
  message,
  isStreaming,
  reasoningLevel,
}: {
  message: Message;
  isStreaming: boolean;
  reasoningLevel: ReasoningLevel;
  personal?: boolean;
}): AssistantTurnViewModel {
  const answerContent = message.beforeSteer
    ? message.content.filter(block => block.type === 'text' || block.type === 'review')
    : assistantAnswerContent(message.content ?? [], {
      // Pending text is an answer candidate, never private reasoning or tool output.
      includePending: true,
    });
  const answerBlocks = new Set(answerContent);
  const allActivityBlocks = filterVisibleSteps(collectTurnActivityBlocks(message.content ?? []));
  const workLogItems = (message.content ?? []).filter(
    (block): block is AssistantWorkLogItem => {
      if (block.type === 'tool_use') return true;
      if (block.type === 'thinking') return reasoningLevel !== 'off'
        && (Boolean(block.text?.trim()) || Boolean(block.streaming));
      return block.type === 'text'
        && !answerBlocks.has(block)
        && Boolean(block.text?.trim());
    },
  );
  const answerStarted = answerContent.some((block) => block.type === 'review'
    || (block.type === 'text' && Boolean(block.text?.trim())));
  const toolBlocks = allActivityBlocks.filter(
    (block): block is ToolUseContent => block.type === 'tool_use',
  );
  const runningTool = [...toolBlocks].reverse().find(
    (tool) => tool.status === 'running' || tool.activity?.status === 'running',
  );
  const deliveryByCall = new Map<string, ProductDeliveryEnvelope>();
  for (const block of toolBlocks) {
    const candidate = extractProductDelivery(block);
    if (candidate && isTurnResultDelivery(candidate)) {
      deliveryByCall.set(block.id, candidate);
    }
  }
  const deliveries = [...deliveryByCall].map(([key, delivery]) => ({ key, delivery }));
  const allRawTools = (message.content ?? []).filter(
    (block): block is ToolUseContent => block.type === 'tool_use',
  );
  const cloudEndpointState = extractCloudEndpointTurnState(allRawTools);
  const activityEndedAt = !isStreaming
    ? message.completedAt ?? message.timestamp
    : undefined;
  const timing = getActivityTiming(allActivityBlocks, activityEndedAt);
  const startedAtCandidates = [message.startedAt ?? message.timestamp, timing.startedAt]
    .filter((value): value is number => Number.isFinite(value));
  const workLogStartedAt = startedAtCandidates.length > 0
    ? Math.min(...startedAtCandidates)
    : undefined;
  const workLogDurationMs = workLogStartedAt != null && timing.completedAt != null
    ? Math.max(0, timing.completedAt - workLogStartedAt)
    : undefined;
  const workLogStatus = isStreaming
    ? 'running'
    : message.outcome?.status === 'failed'
      ? 'failed'
      : message.outcome?.status === 'partial'
        ? 'partial'
        : 'completed';
  const imageBlocks = (message.content ?? []).filter(
    (block): block is ImageContent =>
      block.type === 'image' && Boolean(block.source?.data),
  );
  const outcome = message.outcome ?? message.taskResultDelivery?.outcome;
  const outcomeArtifactIds = new Set(outcome?.deliverables.map((item) => item.artifactId));
  const outcomeArtifactUris = new Set(
    outcome?.deliverables.flatMap((item) => item.uri ? [item.uri] : []),
  );
  const standaloneAttachments = [
    ...imageContentBlocksToAttachments(imageBlocks),
    ...(message.attachments ?? []),
  ].filter((attachment) => !(
    (attachment.id && outcomeArtifactIds.has(attachment.id))
    || (attachment.uri && outcomeArtifactUris.has(attachment.uri))
  ));

  let state: AssistantTurnLifecycleState;
  if (!isStreaming) {
    state = message.outcome?.status === 'partial' || message.outcome?.status === 'failed'
      ? 'partial'
      : 'completed';
  } else if (runningTool) {
    state = 'using_tool';
  } else if (
    allActivityBlocks.some(
      (block) => block.type === 'thinking' && Boolean(block.streaming),
    )
  ) {
    state = 'reasoning';
  } else if (answerStarted) {
    state = 'answering';
  } else {
    state = 'starting';
  }

  return {
    answerContent,
    workLog: {
      items: workLogItems,
      active: isStreaming && (workLogItems.length > 0 || !answerStarted),
      status: workLogStatus,
      compact: reasoningLevel === 'off',
      expandedByDefault:
        reasoningLevel !== 'off' && isStreaming && !answerStarted,
      startedAt: workLogStartedAt,
      durationMs: workLogDurationMs,
    },
    answer: {
      started: answerStarted,
      showStreamingCursor:
        isStreaming && answerStarted &&
        (workLogItems.length === 0 || state === 'answering'),
    },
    lifecycle: {
      state,
      activeTool: state === 'using_tool' ? runningTool : undefined,
    },
    outcome,
    resultRevision: message.taskResultDelivery?.resultRevision,
    deliveries,
    browserActivity: browserActivityForTurn(message.content ?? []),
    cloudEndpointState,
    attachments: standaloneAttachments,
    sources: extractSearchSources(toolBlocks),
  };
}
