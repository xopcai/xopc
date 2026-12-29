import crypto from 'node:crypto';

import {
  REALTIME_PROTOCOL_VERSION,
  realtimeEventNameSchema,
  realtimeTopicSchema,
  type ServerRealtimeMessage,
} from '@xopcai/realtime-protocol';

import type { GatewayScope } from '../gateway/security/gateway-scopes.js';
import type { ToolOutputHub } from './tool-output-hub.js';

export type RealtimeAudience = { principalId: string; scope: GatewayScope };

export type RealtimeEvent = Extract<ServerRealtimeMessage, { kind: 'realtime.event' }>;
export type RealtimeGap = Extract<ServerRealtimeMessage, { kind: 'realtime.gap' }>;
export type RealtimeDelivery = RealtimeEvent | RealtimeGap;

export interface RealtimeTopicPolicy {
  replayCapacity: number;
}

export type RealtimeTopicPolicyResolver = (topic: string) => RealtimeTopicPolicy;

type TopicState = {
  nextSeq: number;
  events: RealtimeEvent[];
  listeners: Set<(event: RealtimeEvent) => void>;
};

export interface RealtimeSubscriptionHandle {
  initial: RealtimeDelivery[];
  cursor: number;
  unsubscribe: () => void;
}

const DEFAULT_TOPIC_POLICY: RealtimeTopicPolicy = { replayCapacity: 0 };

export function defaultRealtimeTopicPolicy(topic: string): RealtimeTopicPolicy {
  if (topic.startsWith('run:') || topic.startsWith('voice-run:')) return { replayCapacity: 8_000 };
  if (topic.startsWith('session:')) return { replayCapacity: 200 };
  if (topic === 'logs') return { replayCapacity: 500 };
  if (topic === 'gateway' || topic === 'sessions') return { replayCapacity: 1_000 };
  return DEFAULT_TOPIC_POLICY;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractContentText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const parts: string[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (rec?.type === 'text' && typeof rec.text === 'string') {
      parts.push(rec.text);
    }
  }
  return parts.length > 0 ? parts.join('') : undefined;
}

export class RealtimeBroker {
  private readonly audiences = new WeakMap<RealtimeEvent, RealtimeAudience>();
  private readonly topics = new Map<string, TopicState>();
  private readonly topicActivityWatchers = new Map<string, Set<(active: boolean) => void>>();

  constructor(
    private readonly resolvePolicy: RealtimeTopicPolicyResolver = defaultRealtimeTopicPolicy,
    private readonly onListenerError: (error: unknown, topic: string) => void = () => {},
    private readonly toolOutputHub?: ToolOutputHub,
  ) {}

  publish(topic: string, event: string, data: unknown, now = Date.now(), audience?: RealtimeAudience): RealtimeEvent {
    realtimeTopicSchema.parse(topic);
    realtimeEventNameSchema.parse(event);

    if (this.toolOutputHub && (topic.startsWith('run:') || topic.startsWith('voice-run:'))) {
      const rec = asRecord(data);
      const runId = typeof rec?.runId === 'string' && rec.runId ? rec.runId : undefined;
      const payload = asRecord(rec?.payload);
      const toolCallId = typeof payload?.toolCallId === 'string' && payload.toolCallId ? payload.toolCallId : undefined;

      if (runId && toolCallId) {
        if (event === 'command_output_delta') {
          const delta = typeof payload?.delta === 'string' ? payload.delta : '';
          if (delta.length > 0) {
            this.toolOutputHub.append({ runId, toolCallId, chunk: delta });
          }
          return {
            protocolVersion: REALTIME_PROTOCOL_VERSION,
            messageId: crypto.randomUUID(),
            kind: 'realtime.event',
            sentAt: now,
            payload: { topic, seq: this.topics.get(topic)?.nextSeq ?? 1, event, data },
          };
        }
        if (event === 'tool_update') {
          const detailsRec = asRecord(payload?.details);
          if (!(payload?.toolName === 'exec_command' && detailsRec?.kind === 'command_output_delta')) {
            const chunk = typeof payload?.textDelta === 'string' && payload.textDelta.length > 0
              ? payload.textDelta
              : typeof detailsRec?.delta === 'string' && detailsRec.delta.length > 0
                ? detailsRec.delta
                : typeof detailsRec?.text === 'string' && detailsRec.text.length > 0
                  ? detailsRec.text
                  : '';
            if (chunk.length > 0) {
              this.toolOutputHub.append({ runId, toolCallId, chunk });
            }
          }
          return {
            protocolVersion: REALTIME_PROTOCOL_VERSION,
            messageId: crypto.randomUUID(),
            kind: 'realtime.event',
            sentAt: now,
            payload: { topic, seq: this.topics.get(topic)?.nextSeq ?? 1, event, data },
          };
        }
        if (event === 'tool_end') {
          const resultRec = asRecord(payload?.result);
          const detailsRec = asRecord(resultRec?.details);
          const finalOutput = typeof resultRec?.text === 'string'
            ? resultRec.text
            : typeof detailsRec?.aggregatedOutput === 'string'
              ? detailsRec.aggregatedOutput
              : extractContentText(resultRec?.content);
          this.toolOutputHub.finish({
            runId,
            toolCallId,
            finalOutput,
            truncated: detailsRec?.truncated === true,
            isError: payload?.status === 'error',
          });
        }
      }
      if (runId && event === 'run_end') {
        this.toolOutputHub.finishRun(runId);
      }
    }

    const state = this.ensureTopic(topic);
    const message: RealtimeEvent = {
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.event',
      sentAt: now,
      payload: { topic, seq: state.nextSeq++, event, data },
    };
    if (audience) this.audiences.set(message, audience);
    const capacity = this.resolvePolicy(topic).replayCapacity;
    if (capacity > 0) {
      state.events.push(message);
      if (state.events.length > capacity) state.events.splice(0, state.events.length - capacity);
    }
    for (const listener of state.listeners) {
      try {
        listener(message);
      } catch (error) {
        this.onListenerError(error, topic);
      }
    }
    return message;
  }

  getAudience(event: RealtimeEvent): RealtimeAudience | undefined {
    return this.audiences.get(event);
  }

  subscribe(
    topic: string,
    afterSeq: number | undefined,
    listener: (event: RealtimeEvent) => void,
  ): RealtimeSubscriptionHandle {
    realtimeTopicSchema.parse(topic);
    const state = this.ensureTopic(topic);
    const wasEmpty = state.listeners.size === 0;
    state.listeners.add(listener);
    if (wasEmpty) {
      this.notifyTopicActivity(topic, true);
    }
    const initial = afterSeq === undefined ? [] : this.replayFrom(topic, state, afterSeq);
    const gap = initial[0]?.kind === 'realtime.gap' ? initial[0] : undefined;
    const currentSeq = state.nextSeq - 1;
    return {
      initial,
      cursor: gap ? gap.payload.earliestSeq - 1 : afterSeq === undefined ? currentSeq : Math.min(afterSeq, currentSeq),
      unsubscribe: () => {
        const deleted = state.listeners.delete(listener);
        if (deleted && state.listeners.size === 0) {
          this.notifyTopicActivity(topic, false);
        }
      },
    };
  }

  /**
   * Observe when a topic transitions between having 0 listeners and >= 1 listeners.
   * Useful for on-demand producers (such as live log streaming) so idle topics incur zero work.
   */
  watchTopicActive(topic: string, listener: (active: boolean) => void): () => void {
    realtimeTopicSchema.parse(topic);
    let watchers = this.topicActivityWatchers.get(topic);
    if (!watchers) {
      watchers = new Set();
      this.topicActivityWatchers.set(topic, watchers);
    }
    watchers.add(listener);
    const currentState = this.topics.get(topic);
    if (currentState && currentState.listeners.size > 0) {
      try {
        listener(true);
      } catch (error) {
        this.onListenerError(error, topic);
      }
    }
    return () => {
      const current = this.topicActivityWatchers.get(topic);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.topicActivityWatchers.delete(topic);
      }
    };
  }

  removeTopic(topic: string): void {
    const existing = this.topics.get(topic);
    this.topics.delete(topic);
    if (existing && existing.listeners.size > 0) {
      this.notifyTopicActivity(topic, false);
    }
  }

  private notifyTopicActivity(topic: string, active: boolean): void {
    const watchers = this.topicActivityWatchers.get(topic);
    if (!watchers || watchers.size === 0) return;
    for (const watcher of [...watchers]) {
      try {
        watcher(active);
      } catch (error) {
        this.onListenerError(error, topic);
      }
    }
  }

  currentSequence(topic: string): number {
    return (this.topics.get(topic)?.nextSeq ?? 1) - 1;
  }

  hasTopic(topic: string): boolean {
    return this.topics.has(topic);
  }

  private replayFrom(topic: string, state: TopicState, afterSeq: number): RealtimeDelivery[] {
    const currentSeq = state.nextSeq - 1;
    if (afterSeq > currentSeq) {
      return [{
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.gap',
        sentAt: Date.now(),
        payload: {
          topic,
          requestedSeq: afterSeq,
          earliestSeq: state.events[0]?.payload.seq ?? 1,
          recoverable: false,
        },
      }];
    }
    if (currentSeq <= afterSeq) return [];
    const earliestSeq = state.events[0]?.payload.seq;
    if (earliestSeq === undefined || afterSeq + 1 < earliestSeq) {
      const gap: RealtimeGap = {
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.gap',
        sentAt: Date.now(),
        payload: {
          topic,
          requestedSeq: afterSeq,
          earliestSeq: earliestSeq ?? currentSeq + 1,
          recoverable: earliestSeq !== undefined,
        },
      };
      return [gap, ...state.events];
    }
    return state.events.filter((event) => event.payload.seq > afterSeq);
  }

  private ensureTopic(topic: string): TopicState {
    let state = this.topics.get(topic);
    if (!state) {
      state = { nextSeq: 1, events: [], listeners: new Set() };
      this.topics.set(topic, state);
    }
    return state;
  }
}
