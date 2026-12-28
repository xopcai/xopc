import { AgentStreamUiSurfacePayloadSchema, InternalContextOutputFilter, readClarificationPresentation, sanitizeAssistantOutput, secretRequestViewSchema, type AsyncHandleTrigger } from '@xopcai/gateway-contract';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { isUserTurnDocument, parseTurnOutcome, resolveToolActivity, toDisplayMessageReplyTo } from '@xopcai/gateway-contract';

import type { EmbeddedStreamEvent } from '../../agent/embedded/types.js';
import { resolveCanonicalXopcCapability } from '../../mcp/capability-registry.js';
import { LeadingAssistantReasoningFilter } from '../../session/assistant-reasoning-text.js';
import { productDeliveries } from '../../session/compact-history.js';
import { stripRuntimeContextFromUserContent } from '../../session/user-message-display.js';
import { LiveStatusProjector, type LiveStatusLocale } from './live-status-projector.js';
import type { ChatStreamEvent, ChatStreamStatus } from './protocol.js';
import type { TaskUpdateTrigger } from '../../storage/sqlite/session-input-repository.js';
import type { ToolOutputHub } from '../../realtime/tool-output-hub.js';

export type RuntimeStreamEvent = EmbeddedStreamEvent | { type: string; [key: string]: unknown };

export interface ChatStreamMapperOptions {
  runId: string;
  conversationId: string;
  channel: string;
  startsNewBubble?: boolean;
  taskTrigger?: TaskUpdateTrigger;
  asyncHandleTrigger?: AsyncHandleTrigger;
  /** Public text is visible immediately, independently of tool-call classification. */
  textSurface?: 'conversation';
  /** Optional user turn text used to project human-readable live status copy. */
  userText?: string;
  /** Optional explicit locale override for live status copy. */
  locale?: LiveStatusLocale;
  /** Optional bypass hub for high-frequency streaming tool output. */
  toolOutputHub?: Pick<ToolOutputHub, 'append' | 'finish'>;
}

type ToolResultEnvelope = { content?: unknown[]; details?: unknown; text?: string };

const MAX_REALTIME_TOOL_RESULT_BYTES = 256 * 1024;
const MAX_REALTIME_TOOL_RESULT_TEXT_BYTES = 128 * 1024;
const TOOL_RESULT_TRUNCATION_MARKER = '\n\n[Tool result truncated for realtime delivery. The complete result remains in the session transcript.]';

let lastTaskPlanRevision = 0;

function nextTaskPlanRevision(): number {
  lastTaskPlanRevision = Math.max(Date.now(), lastTaskPlanRevision + 1);
  return lastTaskPlanRevision;
}

export class ChatStreamMapper {
  private assistantIndex = 0;
  private currentAssistantMessageId: string | undefined;
  private lastAssistantMessageId: string | undefined;
  private currentAssistantText = '';
  private reasoningFilter?: LeadingAssistantReasoningFilter;
  private outputSanitizer?: InternalContextOutputFilter;
  private lastAssistantText = '';
  private currentAssistantReviewEmitted = false;
  private toolCallToMessageId = new Map<string, string>();
  private turnDiffs: string[] = [];
  private turnDiffFiles = new Set<string>();
  private turnDiffAdded = 0;
  private turnDiffRemoved = 0;
  private started = false;
  private ended = false;
  private readonly statusProjector: LiveStatusProjector;

  constructor(private readonly opts: ChatStreamMapperOptions) {
    this.statusProjector = new LiveStatusProjector({
      userText: opts.userText,
      locale: opts.locale,
    });
  }

  map(input: RuntimeStreamEvent): ChatStreamEvent[] {
    const event = input as { type: string; [key: string]: unknown };
    switch (event.type) {
      case 'agent_start':
        return this.start();
      case 'agent_end':
        return [];
      case 'message_start':
        return this.mapMessageStart(event.message);
      case 'message_update':
        return this.mapMessageUpdate(event);
      case 'assistant_snapshot':
        return this.mapAssistantSnapshot(event.message);
      case 'message_end':
        return this.mapMessageEnd(event.message);
      case 'tool_execution_start':
        return this.mapToolStart(event);
      case 'tool_execution_update':
        return this.mapToolUpdate(event);
      case 'tool_execution_end':
        return this.mapToolEnd(event);
      case 'review_start':
        return [this.make('review_start', {
          messageId: this.ensureAssistantMessageId(),
          reviewId: String(event.reviewId ?? ''),
          target: String(event.target ?? 'working tree changes'),
          stage: event.stage === 'preparing' ? 'preparing' : 'reviewing',
        })];
      case 'review_delta':
        return [this.make('review_delta', {
          messageId: this.ensureAssistantMessageId(),
          reviewId: String(event.reviewId ?? ''),
          delta: String(event.delta ?? ''),
        })];
      case 'review_end':
        return [this.make('review_end', {
          messageId: this.ensureAssistantMessageId(),
          reviewId: String(event.reviewId ?? ''),
          status: event.status === 'error' ? 'error' : 'complete',
          ...(typeof event.message === 'string' && event.message ? { message: event.message } : {}),
        })];
      case 'user_message': {
        const stripped = typeof event.content === 'string'
          ? stripRuntimeContextFromUserContent(event.content)
          : undefined;
        this.statusProjector.observeUserMessage(typeof stripped === 'string' ? stripped : undefined, event.media);
        return [this.make('user_message', { message: userMessageFromEvent(event, this.opts.runId) })];
      }
      case 'user_transcript':
        return [this.make('user_transcript', { text: String(event.text ?? ''), media: event.media })];
      case 'progress': {
        const completed = typeof event.completed === 'number' ? event.completed : undefined;
        const total = typeof event.total === 'number' ? event.total : undefined;
        const stage = String(event.stage ?? '');
        const rawSummary = typeof event.publicSummary === 'string' ? event.publicSummary.replace(/\s+/g, ' ').trim() : '';
        const publicSummary = rawSummary ? rawSummary.slice(0, 160) : undefined;
        const liveStatus = this.statusProjector.onProgress(stage, publicSummary);
        return [
          this.make('progress', {
            stage,
            message: String(event.message ?? ''),
            ...(typeof event.detail === 'string' ? { detail: event.detail } : {}),
            ...(typeof event.toolName === 'string' ? { toolName: event.toolName } : {}),
            ...(completed !== undefined ? { completed } : {}),
            ...(total !== undefined ? { total } : {}),
            ...(publicSummary ? { publicSummary } : {}),
            ...(liveStatus ? { liveStatus } : {}),
          }),
        ];
      }
      case 'compaction':
        return [
          this.make('compaction', {
            status: event.status === 'completed' || event.status === 'skipped' ? event.status : 'started',
            tokensBefore: typeof event.tokensBefore === 'number' ? event.tokensBefore : undefined,
            tokensAfter: typeof event.tokensAfter === 'number' ? event.tokensAfter : undefined,
            summary: typeof event.summary === 'string' ? event.summary : undefined,
          }),
        ];
      case 'tts_audio':
        return [
          this.make('tts_audio', {
            uri: String(event.uri ?? ''),
            mimeType: String(event.mimeType ?? 'audio/mpeg'),
            name: String(event.name ?? 'voice.mp3'),
            attachTo: 'last_assistant',
            ...(this.lastAssistantMessageId ? { messageId: this.lastAssistantMessageId } : {}),
          }),
        ];
      case 'clarify_request':
        return [
          this.make('clarify_request', {
            ...readClarificationPresentation(event),
            requestId: String(event.requestId ?? ''),
            kind: event.kind === 'approval' ? 'approval' : 'input',
            question: String(event.question ?? ''),


            version: typeof event.version === 'number' ? event.version : 1,
            createdAt: typeof event.createdAt === 'number' ? event.createdAt : Date.now(),
            expiresAt: typeof event.expiresAt === 'number' ? event.expiresAt : undefined,
          }),
        ];
      case 'secret_request': {
        const parsed = secretRequestViewSchema.safeParse({
          requestId: event.requestId,
          conversationId: event.conversationId ?? this.opts.conversationId,
          runId: event.runId ?? this.opts.runId,
          toolCallId: event.toolCallId,
          label: event.label,
          reason: event.reason,
          ...(event.url !== undefined ? { url: event.url } : {}),
          ...(event.placeholder !== undefined ? { placeholder: event.placeholder } : {}),
          delivery: event.delivery,
          ...(event.fields !== undefined ? { fields: event.fields } : {}),
          status: event.status,
          supportsReference: Boolean(event.supportsReference),
          createdAt: event.createdAt,
          updatedAt: event.updatedAt,
          ...(event.expiresAt !== undefined ? { expiresAt: event.expiresAt } : {}),
        });
        if (!parsed.success) return [];
        return [
          this.make('secret_request', parsed.data),
        ];
      }
      case 'turn_outcome': {
        const outcome = parseTurnOutcome(event.outcome);
        return outcome ? [this.make('turn_outcome', outcome)] : [];
      }
      case 'ui_surface': {
        const payload = AgentStreamUiSurfacePayloadSchema.safeParse(event.payload);
        return payload.success ? [this.make('ui_surface', payload.data)] : [];
      }
      case 'session_config_updated':
        return [this.make('session_config_updated', {})];
      case 'error':
        return [this.make('error', {
          code: 'AGENT_RUN_ERROR',
          message: String(event.content ?? event.message ?? 'Unknown error'),
          ...(event.recoverable === true ? { recoverable: true } : {}),
        })];
      default:
        return [];
    }
  }

  start(): ChatStreamEvent[] {
    if (this.started) return [];
    this.started = true;
    const liveStatus = this.statusProjector.onRunStart();
    return [this.make('run_start', { channel: this.opts.channel,
      ...(this.opts.startsNewBubble ? { startsNewBubble: true } : {}),
      ...(this.opts.taskTrigger ? { taskTrigger: this.opts.taskTrigger } : {}),
      ...(this.opts.asyncHandleTrigger ? { asyncHandleTrigger: this.opts.asyncHandleTrigger } : {}),
      liveStatus })];
  }

  end(status: ChatStreamStatus, summary?: string): ChatStreamEvent[] {
    if (this.ended) return [];
    this.ended = true;
    return [this.make('run_end', {
      status,
      summary,
    })];
  }

  error(message: string, code = 'AGENT_RUN_ERROR'): ChatStreamEvent[] {
    return [this.make('error', { code, message })];
  }

  getLastAssistantText(): string {
    return this.currentAssistantText || this.lastAssistantText;
  }

  getLiveStatusSnapshot() {
    return this.statusProjector.getNarrationSnapshot();
  }

  emitNarratedLiveStatus(params: {
    text: string;
    ambientText?: string;
    phase?: import('@xopcai/gateway-contract').LiveExecutionPhase;
  }): ChatStreamEvent | null {
    if (this.ended) return null;
    const liveStatus = this.statusProjector.onNarratedStatus(params);
    if (!liveStatus) return null;
    return this.make('progress', {
      stage: 'narrating',
      message: '',
      liveStatus,
    });
  }

  private mapMessageStart(raw: unknown): ChatStreamEvent[] {
    const message = raw as AgentMessage | undefined;
    if (message?.role !== 'assistant') return [];
    const messageId = this.nextAssistantMessageId();
    this.currentAssistantMessageId = messageId;
    this.currentAssistantText = '';
    this.reasoningFilter = this.opts.textSurface === 'conversation' ? new LeadingAssistantReasoningFilter() : undefined;
    this.outputSanitizer = new InternalContextOutputFilter();
    this.currentAssistantReviewEmitted = false;
    return [this.make('assistant_message_start', { messageId })];
  }

  private mapMessageUpdate(event: { [key: string]: unknown }): ChatStreamEvent[] {
    const message = event.message as AgentMessage | undefined;
    if (message?.role !== 'assistant') return [];
    const messageId = this.ensureAssistantMessageId();
    const events: ChatStreamEvent[] = [];
    const review = extractReview(message);
    if (review && !this.currentAssistantReviewEmitted) {
      this.currentAssistantReviewEmitted = true;
      events.push(this.make('review', { messageId, review }));
    }
    const delta = event.assistantMessageEvent as { type?: unknown; delta?: unknown } | undefined;
    if (delta?.type === 'text_delta' && typeof delta.delta === 'string' && delta.delta) {
      const afterReasoning = this.reasoningFilter?.append(delta.delta) ?? delta.delta;
      const visible = this.outputSanitizer
        ? this.outputSanitizer.append(afterReasoning)
        : afterReasoning;
      events.push(...this.appendAssistantText(messageId, visible));
    }
    if (delta?.type === 'thinking_delta' && typeof delta.delta === 'string' && delta.delta) {
      events.push(this.make('thinking_delta', { messageId, delta: delta.delta }));
      const thinkingStatus = this.statusProjector.onThinkingDelta(delta.delta);
      if (thinkingStatus) {
        events.push(this.make('progress', {
          stage: 'thinking',
          message: '',
          liveStatus: thinkingStatus,
        }));
      }
    }
    if (!delta) {
      events.push(...this.mapAssistantTextSnapshot(messageId, message));
    }
    return events;
  }

  private mapAssistantSnapshot(raw: unknown): ChatStreamEvent[] {
    const message = raw as AgentMessage | undefined;
    if (message?.role !== 'assistant') return [];
    const messageId = this.ensureAssistantMessageId();
    const review = extractReview(message);
    if (review && !this.currentAssistantReviewEmitted) {
      this.currentAssistantReviewEmitted = true;
      return [this.make('review', { messageId, review })];
    }
    return this.mapAssistantTextSnapshot(messageId, message);
  }

  private appendAssistantText(messageId: string, delta: string): ChatStreamEvent[] {
    if (!delta) return [];
    const responding = delta.trim()
      ? this.statusProjector.onResponseStart()
      : undefined;
    const offset = this.currentAssistantText.length;
    this.currentAssistantText += delta;
    return [this.make('assistant_delta', {
      messageId,
      delta,
      offset,
      ...(responding ? { liveStatus: responding } : {}),
    })];
  }

  private mapAssistantTextSnapshot(messageId: string, message: AgentMessage, complete = false): ChatStreamEvent[] {
    let text = extractTextFromMessage(message);
    if (this.reasoningFilter) {
      if (text !== undefined) {
        this.reasoningFilter = new LeadingAssistantReasoningFilter();
        text = this.reasoningFilter.append(text, complete);
      } else if (complete) {
        const flushedReasoning = this.reasoningFilter.append('', true);
        const flushed = this.outputSanitizer
          ? this.outputSanitizer.append(flushedReasoning, true)
          : flushedReasoning;
        return this.appendAssistantText(messageId, flushed);
      }
    }
    if (text !== undefined) {
      this.outputSanitizer = new InternalContextOutputFilter();
      text = complete ? sanitizeAssistantOutput(text) : this.outputSanitizer.append(text, false);
    } else if (complete && this.outputSanitizer) {
      return this.appendAssistantText(messageId, this.outputSanitizer.append('', true));
    }
    const events = this.appendAssistantText(messageId, appendSuffix(this.currentAssistantText, text));
    if (text && (complete || events.length)) this.currentAssistantText = text;
    return events;
  }

  private mapMessageEnd(raw: unknown): ChatStreamEvent[] {
    const message = raw as AgentMessage | undefined;
    if (message?.role !== 'assistant') return [];
    const messageId = this.ensureAssistantMessageId();
    const events: ChatStreamEvent[] = [];
    const review = extractReview(message);
    if (review && !this.currentAssistantReviewEmitted) {
      this.currentAssistantReviewEmitted = true;
      events.push(this.make('review', { messageId, review }));
    }
    events.push(...this.mapAssistantTextSnapshot(messageId, message, true));
    events.push(this.make('thinking_end', { messageId }));
    this.statusProjector.resetThinkingBuffer();
    if (this.turnDiffs.length > 0) {
      events.push(
        this.make('turn_diff', {
          messageId,
          files: [...this.turnDiffFiles],
          diff: this.turnDiffs.join('\n'),
          added: this.turnDiffAdded,
          removed: this.turnDiffRemoved,
        }),
      );
      this.turnDiffs = [];
      this.turnDiffFiles.clear();
      this.turnDiffAdded = 0;
      this.turnDiffRemoved = 0;
    }
    const transcriptEntryId = typeof (raw as { transcriptEntryId?: unknown } | undefined)?.transcriptEntryId === 'string'
      ? String((raw as { transcriptEntryId: string }).transcriptEntryId)
      : undefined;
    events.push(this.make('assistant_message_end', {
      messageId,
      ...(transcriptEntryId ? { transcriptEntryId } : {}),
      presentation: hasToolCall(message) ? 'narration' : 'answer',
      usage: extractUsage(message),
    }));
    if (this.currentAssistantText) this.lastAssistantText = this.currentAssistantText;
    this.lastAssistantMessageId = messageId;
    this.currentAssistantMessageId = undefined;
    this.currentAssistantText = '';
    this.reasoningFilter = undefined;
    this.outputSanitizer = undefined;
    this.currentAssistantReviewEmitted = false;
    return events;
  }

  private mapToolStart(event: { [key: string]: unknown }): ChatStreamEvent[] {
    const toolCallId = String(event.toolCallId ?? '');
    if (!toolCallId) return [];
    const messageId = this.ensureAssistantMessageId();
    const toolName = String(event.toolName ?? 'unknown');
    this.toolCallToMessageId.set(toolCallId, messageId);
    const liveStatus = this.statusProjector.onToolStart(toolCallId, toolName, event.args);
    const activity = this.statusProjector.projectToolActivity(toolCallId, toolName, event.args, 'running');
    const events: ChatStreamEvent[] = [
      this.make('tool_start', {
        ...toolExecutionMetadata(event),
        messageId,
        toolCallId,
        toolName,
        args: event.args,
        activity,
        ...(liveStatus ? { liveStatus } : {}),
      }),
    ];
    if (toolName === 'exec_command') {
      const args = asRecord(event.args);
      events.push(
        this.make('command_started', {
          messageId,
          toolCallId,
          command: String(args?.cmd ?? args?.command ?? ''),
          cwd: typeof args?.cwd === 'string' ? args.cwd : undefined,
        }),
      );
    }
    return events;
  }

  private mapToolUpdate(event: { [key: string]: unknown }): ChatStreamEvent[] {
    const toolCallId = String(event.toolCallId ?? '');
    if (!toolCallId) return [];
    const messageId = this.toolCallToMessageId.get(toolCallId) ?? this.ensureAssistantMessageId();
    const partial = event.partialResult;
    const toolName = String(event.toolName ?? 'unknown');
    const liveStatusEvent = event.args !== undefined
      ? (() => {
          const prevActivity = this.statusProjector.getActiveToolActivity(toolCallId);
          const liveStatus = this.statusProjector.onToolUpdate(toolCallId, toolName, event.args);
          const nextActivity = this.statusProjector.getActiveToolActivity(toolCallId);
          const activityChanged = Boolean(
            nextActivity && (
              nextActivity.label !== prevActivity?.label
              || nextActivity.ambientLabel !== prevActivity?.ambientLabel
              || nextActivity.target !== prevActivity?.target
            ),
          );
          return liveStatus || activityChanged
            ? this.make('progress', {
                stage: 'tool_update',
                message: '',
                toolCallId,
                toolName,
                ...(nextActivity ? { activity: nextActivity } : {}),
                ...(liveStatus ? { liveStatus } : {}),
              })
            : undefined;
        })()
      : undefined;
    if (partial === undefined && event.args !== undefined) {
      return liveStatusEvent ? [liveStatusEvent] : [];
    }
    const partialRec = asRecord(partial);
    const details = extractDetails(partial);
    const textDelta = extractText(partial)
      ?? (partialRec
        ? extractText(partialRec.content) ?? (typeof partialRec.text === 'string' ? partialRec.text : undefined)
        : undefined);
    if (this.opts.toolOutputHub) {
      const rec = asRecord(details);
      const chunk = toolName === 'exec_command' && rec?.kind === 'command_output_delta'
        ? (typeof rec.delta === 'string' ? rec.delta : '')
        : (textDelta ?? (typeof rec?.delta === 'string' ? rec.delta : typeof rec?.text === 'string' ? rec.text : ''));
      if (chunk) {
        this.opts.toolOutputHub.append({ runId: this.opts.runId, toolCallId, chunk });
      }
      return liveStatusEvent ? [liveStatusEvent] : [];
    }
    const events: ChatStreamEvent[] = [
      this.make('tool_update', {
        ...toolExecutionMetadata(event),
        messageId,
        toolCallId,
        toolName,
        details,
        textDelta,
      }),
    ];
    if (toolName === 'exec_command') {
      const rec = asRecord(details);
      if (rec?.kind === 'command_output_delta') {
        const stream = rec.stream === 'stderr' ? 'stderr' : 'stdout';
        const delta = typeof rec.delta === 'string' ? rec.delta : '';
        if (delta) {
          events.push(this.make('command_output_delta', { messageId, toolCallId, stream, delta }));
        }
      }
    }
    if (liveStatusEvent) {
      events.push(liveStatusEvent);
    }
    return events;
  }

  private mapToolEnd(event: { [key: string]: unknown }): ChatStreamEvent[] {
    const toolCallId = String(event.toolCallId ?? '');
    if (!toolCallId) return [];
    const messageId = this.toolCallToMessageId.get(toolCallId) ?? this.ensureAssistantMessageId();
    const fullResult = normalizeToolResult(event.result);
    const result = boundRealtimeToolResult(fullResult);
    const toolName = String(event.toolName ?? 'unknown');
    if (this.opts.toolOutputHub) {
      const resultDetails = asRecord(fullResult?.details);
      const finalOutput = fullResult?.text
        ?? (typeof resultDetails?.aggregatedOutput === 'string' ? resultDetails.aggregatedOutput : undefined)
        ?? extractText(fullResult?.content);
      this.opts.toolOutputHub.finish({
        runId: this.opts.runId,
        toolCallId,
        finalOutput,
        truncated: resultDetails?.truncated === true,
        isError: Boolean(event.isError),
      });
    }
    const details = asRecord(fullResult?.details);
    const meta = toolExecutionMetadata(event);
    const activity = this.statusProjector.projectToolActivity(
      toolCallId,
      toolName,
      undefined,
      event.isError ? 'failed' : 'completed',
      {
        result: fullResult,
        durationMs: meta.durationMs ?? (typeof details?.durationMs === 'number' ? details.durationMs : undefined),
      },
    );
    const postToolStatus = this.statusProjector.onToolEnd(toolCallId, Boolean(event.isError));
    let planLiveStatus = undefined;
    if (toolName === 'update_plan' && details && !event.isError) {
      const plan = extractTurnPlan(details);
      if (plan) {
        planLiveStatus = this.statusProjector.onPlanUpdated(
          plan.plan.map((item) => ({ title: item.step, status: item.status })),
        );
      }
    } else if (toolName === 'todo' && details && !event.isError) {
      const items = extractTodoItems(details);
      if (items) {
        planLiveStatus = this.statusProjector.onPlanUpdated(
          items.map((item) => ({ title: item.title, status: item.status })),
        );
      }
    }
    const liveStatus = planLiveStatus ?? postToolStatus;
    const events: ChatStreamEvent[] = [
      this.make('tool_end', {
        ...meta,
        messageId,
        toolCallId,
        toolName,
        status: event.isError ? 'error' : 'success',
        activity,
        ...(liveStatus ? { liveStatus } : {}),
        result,
        deliveries: event.isError ? undefined : productDeliveries(fullResult),
        errorMessage: event.isError ? result?.text ?? extractText(result?.content) : undefined,
      }),
    ];
    // Derived semantic events still use the complete in-process result. Only the
    // realtime `tool_end` copy above is bounded.
    if ((toolName === 'text_to_speech' || resolveCanonicalXopcCapability(toolName, undefined, details) === 'xopc.media.tts') && !event.isError && details) {
      const media = Array.isArray(details.media) ? details.media : [];
      const audio = media
        .map(asRecord)
        .find((item) => item?.type === 'voice' || String(item?.mimeType ?? '').startsWith('audio/'));
      const uri = typeof audio?.uri === 'string' ? audio.uri.trim() : '';
      if (uri) {
        events.push(this.make('tts_audio', {
          uri,
          mimeType: typeof audio?.mimeType === 'string' ? audio.mimeType : 'audio/mpeg',
          name: typeof audio?.name === 'string' ? audio.name : 'voice.mp3',
          attachTo: 'last_assistant',
          messageId,
        }));
      }
    }
    if (toolName === 'exec_command' && details) {
      events.push(
        this.make('command_completed', {
          messageId,
          toolCallId,
          command: typeof details.command === 'string' ? details.command : '',
          cwd: typeof details.cwd === 'string' ? details.cwd : undefined,
          exitCode: typeof details.exitCode === 'number' ? details.exitCode : null,
          durationMs: typeof details.durationMs === 'number' ? details.durationMs : undefined,
          timedOut: details.timedOut === true,
          truncated: details.truncated === true,
        }),
      );
    }
    if (toolName === 'apply_patch' && details) {
      const changes = Array.isArray(details.changes) ? details.changes : [];
      const diff = typeof details.diff === 'string' ? details.diff : '';
      const added = typeof details.added === 'number' ? details.added : 0;
      const removed = typeof details.removed === 'number' ? details.removed : 0;
      if (diff || changes.length > 0) {
        this.recordPatchDiff(details);
        events.push(this.make('patch_applied', { messageId, toolCallId, changes, diff, added, removed }));
      }
    }
    if (toolName === 'update_plan' && details && !event.isError) {
      const plan = extractTurnPlan(details);
      if (plan) {
        events.push(this.make('turn_plan', { messageId, ...plan }));
        events.push(this.make('task_plan_updated', {
          messageId,
          planId: `${messageId}:update_plan`,
          revision: nextTaskPlanRevision(),
          source: 'update_plan',
          scope: 'turn',
          explanation: plan.explanation,
          items: plan.plan.map((item, index) => ({
            id: item.id ?? `step-${index + 1}`,
            title: item.step,
            status: item.status,
          })),
        }));
      }
    }
    if (toolName === 'todo' && details && !event.isError) {
      const items = extractTodoItems(details);
      if (items) {
        events.push(this.make('task_plan_updated', {
          messageId,
          planId: `${this.opts.conversationId}:todo`,
          revision: nextTaskPlanRevision(),
          source: 'todo',
          scope: 'session',
          items,
        }));
      }
    }
    return events;
  }

  private ensureAssistantMessageId(): string {
    if (!this.currentAssistantMessageId) {
      this.currentAssistantMessageId = this.nextAssistantMessageId();
      this.reasoningFilter = this.opts.textSurface === 'conversation' ? new LeadingAssistantReasoningFilter() : undefined;
      this.outputSanitizer = new InternalContextOutputFilter();
    }
    return this.currentAssistantMessageId;
  }

  private nextAssistantMessageId(): string {
    this.assistantIndex += 1;
    return `msg_${this.opts.runId.replace(/[^a-zA-Z0-9_-]/g, '_')}_${this.assistantIndex}`;
  }

  private make<T extends ChatStreamEvent['type']>(
    type: T,
    payload: Extract<ChatStreamEvent, { type: T }>['payload'],
  ): Extract<ChatStreamEvent, { type: T }> {
    return {
      type,
      runId: this.opts.runId,
      conversationId: this.opts.conversationId,
      timestamp: Date.now(),
      payload: this.opts.textSurface && (type === 'run_start' || type === 'assistant_message_start' || type === 'assistant_delta')
        ? { ...payload, textSurface: this.opts.textSurface }
        : payload,
    } as Extract<ChatStreamEvent, { type: T }>;
  }

  private recordPatchDiff(details: Record<string, unknown>): void {
    const diff = typeof details.diff === 'string' ? details.diff : '';
    if (diff) this.turnDiffs.push(diff);
    if (typeof details.added === 'number') this.turnDiffAdded += details.added;
    if (typeof details.removed === 'number') this.turnDiffRemoved += details.removed;
    const changes = Array.isArray(details.changes) ? details.changes : [];
    for (const change of changes) {
      const rec = asRecord(change);
      const path = typeof rec?.moveTo === 'string'
        ? rec.moveTo
        : typeof rec?.path === 'string'
          ? rec.path
          : undefined;
      if (path) this.turnDiffFiles.add(path);
    }
  }
}

function userMessageFromEvent(event: { [key: string]: unknown }, turnId: string): unknown {
  const content = event.content;
  return {
    role: 'user',
    turnId,
    content: typeof content === 'string' || Array.isArray(content) ? stripRuntimeContextFromUserContent(content) : [],
    attachments: event.media,
    metadata: userMessageDisplayMetadata(event.metadata),
    timestamp: typeof event.timestamp === 'number' ? event.timestamp : Date.now(),
  };
}

function userMessageDisplayMetadata(value: unknown): unknown {
  const metadata = asRecord(value);
  const rows = metadata?.sourceContexts;
  const userTurnDocument = isUserTurnDocument(metadata?.userTurnDocument)
    ? metadata.userTurnDocument
    : undefined;
  const replyTo = toDisplayMessageReplyTo(metadata?.replyTo);
  const clientMessageId = typeof metadata?.clientMessageId === 'string' && metadata.clientMessageId.trim()
    ? metadata.clientMessageId
    : undefined;
  const steer = metadata?.steered === true && clientMessageId
    ? { steered: true, clientMessageId }
    : clientMessageId
      ? { clientMessageId }
      : undefined;
  const sourceContexts = (Array.isArray(rows) ? rows : []).flatMap((value) => {
    const row = asRecord(value);
    if (
      (row?.kind !== 'note' && row?.kind !== 'task' && row?.kind !== 'file'
        && row?.kind !== 'session' && row?.kind !== 'browser_tab' && row?.kind !== 'mcp_resource')
      || typeof row.sourceId !== 'string'
      || typeof row.version !== 'string'
      || typeof row.title !== 'string'
    ) return [];
    return [{
      ...(typeof row.refId === 'string' ? { refId: row.refId } : {}),
      kind: row.kind,
      sourceId: row.sourceId,
      version: row.version,
      title: row.title,
      ...(typeof row.tokenEstimate === 'number' ? { tokenEstimate: row.tokenEstimate } : {}),
      ...(row.truncated === true ? { truncated: true } : {}),
      ...(row.kind === 'file' && (row.fileKind === 'file' || row.fileKind === 'directory')
        ? { fileKind: row.fileKind }
        : {}),
    }];
  });
  return sourceContexts.length > 0 || userTurnDocument || steer || replyTo
    ? {
        ...steer,
        ...(sourceContexts.length > 0 ? { sourceContexts } : {}),
        ...(userTurnDocument ? { userTurnDocument } : {}),
        ...(replyTo ? { replyTo } : {}),
      }
    : undefined;
}

function extractTextFromMessage(message: AgentMessage): string | undefined {
  return extractText((message as { content?: unknown }).content);
}

function hasToolCall(message: AgentMessage): boolean {
  const raw = message as { content?: unknown; toolCalls?: unknown; tool_calls?: unknown };
  if (Array.isArray(raw.toolCalls) && raw.toolCalls.length > 0) return true;
  if (Array.isArray(raw.tool_calls) && raw.tool_calls.length > 0) return true;
  if (!Array.isArray(raw.content)) return false;
  return raw.content.some((block) => {
    if (!block || typeof block !== 'object') return false;
    const type = (block as { type?: unknown }).type;
    return type === 'toolCall' || type === 'tool_call' || type === 'tool_use';
  });
}

function extractReview(message: AgentMessage): unknown {
  const metadata = (message as { metadata?: unknown }).metadata;
  const metadataReview = asRecord(metadata)?.review;
  if (isReviewBlock(metadataReview)) return metadataReview;
  const content = (message as { content?: unknown }).content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isReviewBlock(block)) return block;
    }
  }
  return undefined;
}

function isReviewBlock(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && (value as { type?: unknown }).type === 'review';
}

function extractText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const text = value
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const rec = block as { type?: unknown; text?: unknown };
      return rec.type === 'text' && typeof rec.text === 'string' ? rec.text : '';
    })
    .join('');
  return text || undefined;
}

function appendSuffix(base: string, next: string | undefined): string {
  if (!next) return '';
  if (!base) return next;
  if (next === base || base.endsWith(next)) return '';
  if (next.startsWith(base)) return next.slice(base.length);
  const max = Math.min(base.length, next.length, 512);
  for (let overlap = max; overlap > 0; overlap--) {
    if (base.slice(-overlap) === next.slice(0, overlap)) return next.slice(overlap);
  }
  return next;
}

function extractUsage(message: AgentMessage): AssistantMessageEndEventPayload['usage'] {
  const usage = (message as { usage?: unknown }).usage;
  if (!usage || typeof usage !== 'object') return undefined;
  const rec = usage as Record<string, unknown>;
  const cost = asRecord(rec.cost);
  return {
    inputTokens: typeof rec.input === 'number'
      ? rec.input
      : typeof rec.inputTokens === 'number' ? rec.inputTokens : undefined,
    outputTokens: typeof rec.output === 'number'
      ? rec.output
      : typeof rec.outputTokens === 'number' ? rec.outputTokens : undefined,
    cacheReadTokens: typeof rec.cacheRead === 'number'
      ? rec.cacheRead
      : typeof rec.cacheReadTokens === 'number' ? rec.cacheReadTokens : undefined,
    cacheWriteTokens: typeof rec.cacheWrite === 'number'
      ? rec.cacheWrite
      : typeof rec.cacheWriteTokens === 'number' ? rec.cacheWriteTokens : undefined,
    totalTokens: typeof rec.totalTokens === 'number' ? rec.totalTokens : undefined,
    cost: typeof rec.cost === 'number'
      ? rec.cost
      : typeof cost?.total === 'number' ? cost.total : undefined,
  };
}

type AssistantMessageEndEventPayload = Extract<ChatStreamEvent, { type: 'assistant_message_end' }>['payload'];

function extractDetails(value: unknown): unknown {
  if (!value || typeof value !== 'object') return undefined;
  return (value as Record<string, unknown>).details;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toolExecutionMetadata(event: Record<string, unknown>) {
  return {
    ...(typeof event.parentToolCallId === 'string' ? { parentToolCallId: event.parentToolCallId } : {}),
    ...(typeof event.durationMs === 'number' ? { durationMs: event.durationMs } : {}),
  };
}

function normalizeToolResult(value: unknown): ToolResultEnvelope | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') return { text: value };
  if (typeof value !== 'object') return { text: String(value) };
  const rec = value as Record<string, unknown>;
  return {
    content: Array.isArray(rec.content) ? rec.content : undefined,
    details: rec.details,
    text: extractText(rec.content) ?? (typeof rec.text === 'string' ? rec.text : undefined),
  };
}

function boundRealtimeToolResult(result: ToolResultEnvelope | undefined): ToolResultEnvelope | undefined {
  if (!result) return result;
  let serialized: string;
  try {
    serialized = JSON.stringify(result);
  } catch {
    return result;
  }
  const originalBytes = Buffer.byteLength(serialized);
  if (originalBytes <= MAX_REALTIME_TOOL_RESULT_BYTES) return result;

  const sourceText = result.text ?? extractText(result.content) ?? '';
  const text = `${truncateUtf8(sourceText, MAX_REALTIME_TOOL_RESULT_TEXT_BYTES)}${TOOL_RESULT_TRUNCATION_MARKER}`;
  return {
    content: [{ type: 'text', text }],
    details: {
      truncated: true,
      reason: 'realtime_payload_limit',
      originalBytes,
    },
  };
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value) <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(value.slice(0, middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  let end = low;
  const code = value.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return value.slice(0, Math.max(0, end));
}

function extractTurnPlan(details: Record<string, unknown>): { explanation?: string; plan: { id?: string; step: string; status: 'pending' | 'in_progress' | 'completed' }[] } | undefined {
  const rawPlan = Array.isArray(details.plan) ? details.plan : [];
  const plan = rawPlan
    .map((item) => {
      const rec = asRecord(item);
      const id = typeof rec?.id === 'string' && rec.id.trim() ? rec.id.trim() : undefined;
      const step = typeof rec?.step === 'string' ? rec.step.trim() : '';
      const status = rec?.status;
      if (!step || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) {
        return undefined;
      }
      return { ...(id ? { id } : {}), step, status };
    })
    .filter((item): item is { id?: string; step: string; status: 'pending' | 'in_progress' | 'completed' } => Boolean(item));
  if (plan.length === 0) return undefined;
  const explanation = typeof details.explanation === 'string' && details.explanation.trim()
    ? details.explanation.trim()
    : undefined;
  return { explanation, plan };
}

function extractTodoItems(details: Record<string, unknown>): Array<{
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
}> | undefined {
  if (!Array.isArray(details.items)) return undefined;
  const items: Array<{
    id: string;
    title: string;
    status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
  }> = [];
  for (const item of details.items) {
    const rec = asRecord(item);
    const id = typeof rec?.id === 'string' ? rec.id.trim() : '';
    const title = typeof rec?.content === 'string' ? rec.content.trim() : '';
    const status = rec?.status;
    if (
      !id
      || !title
      || (status !== 'pending'
        && status !== 'in_progress'
        && status !== 'completed'
        && status !== 'cancelled')
    ) {
      continue;
    }
    items.push({ id, title, status });
  }
  return items;
}
