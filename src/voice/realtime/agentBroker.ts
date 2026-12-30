import type { SubmitSessionInput } from '../../gateway/service/session-input-coordinator.js';

export interface VoiceAgentEvent {
  type: string;
  payload?: Record<string, unknown>;
}

export interface VoiceAgentTask {
  taskId: string;
  runId: string;
  title?: string;
  events: AsyncIterable<VoiceAgentEvent>;
}

export interface VoiceAgentBroker {
  restore?: (input: {
    conversationId: string;
    expectedTranscriptId: string;
    signal: AbortSignal;
  }) => VoiceAgentTask[];
  delegate(input: {
    conversationId: string;
    expectedTranscriptId: string;
    turnId: string;
    text: string;
    signal: AbortSignal;
    clientMessageId?: string;
    origin?: SubmitSessionInput['origin'];
  }): Promise<VoiceAgentTask>;
  cancel(taskId: string): Promise<boolean>;
}
