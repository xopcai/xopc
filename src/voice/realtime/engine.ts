import type { VoiceServerEvent, VoiceServerEventV4 } from '@xopcai/realtime-protocol/voice';

export type AnyVoiceServerEvent = VoiceServerEvent | VoiceServerEventV4;

export type VoiceEventSink = <T extends AnyVoiceServerEvent['type']>(
  type: T,
  payload: Extract<AnyVoiceServerEvent, { type: T }>['payload'],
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
  /** Client-confirmed hardware-AEC barge-in with exact heard duration for truncation. */
  localBargeIn?(responseId: string, playedDurationMs: number): boolean;
  cancelTask(taskId: string): Promise<boolean>;
  acknowledge(responseId: string, playedDurationMs: number): void;
  /** Re-binds event & audio sinks when a detached v4 session resumes on a new WebSocket. */
  reattach?(sinks: { send: VoiceEventSink; sendAudio: (responseId: string, bytes: Uint8Array) => void }): void;
  /** Injects an image or screen snapshot into the active multimodal voice session. */
  submitMultimodalAttachment?(input: {
    attachmentId: string;
    mimeType: string;
    kind: 'image' | 'screen';
    urlOrBase64Ref: string;
    caption?: string;
  }): boolean;
  activeResponseId?(): string | undefined;
  isConversationIdle?(): boolean;
  offerReply?(input: { deliveryId: string; text: string; taskRunId?: string }): Promise<boolean>;
  close(): void | Promise<void>;
}
