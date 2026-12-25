import type { VoiceServerEvent } from '@xopcai/realtime-protocol/voice';

export type VoiceEventSink = <T extends VoiceServerEvent['type']>(
  type: T,
  payload: Extract<VoiceServerEvent, { type: T }>['payload'],
) => void;

export interface VoiceEngine {
  restoreTasks?(): void;
  ownedTaskRunIds?(): ReadonlySet<string>;
  updateContext?(instructions: string, chat: string): boolean;
  start(): Promise<void>;
  appendAudio(bytes: Uint8Array): void;
  setInputMuted(muted: boolean): void | Promise<void>;
  commit(): Promise<void>;
  cancel(responseId: string, reason: 'client_cancelled' | 'barge_in'): boolean;
  cancelTask(taskId: string): Promise<boolean>;
  acknowledge(responseId: string, playedDurationMs: number): void;
  isConversationIdle?(): boolean;
  offerReply?(input: { deliveryId: string; text: string }): Promise<boolean>;
  close(): void | Promise<void>;
}
