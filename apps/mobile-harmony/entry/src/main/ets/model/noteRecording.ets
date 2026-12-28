export const NOTE_RECORDING_LIVE_WS_PATH: string = '/api/notes/recordings/live/v1/ws';
export const NOTE_RECORDING_LIVE_WS_PROTOCOL: string = 'xopc-note-recording-live-v1';

export type XopcNoteRecordingStatus = 'recording' | 'ready' | 'failed';
export type XopcNoteRecordingSource = 'web' | 'electron' | 'mobile';
export type XopcNoteRecordingCapturePhase = 'idle' | 'starting' | 'recording' | 'paused' | 'finishing' | 'error';

export interface XopcNoteRecordingSegment {
  sequence: number;
  startedAtMs: number;
  endedAtMs: number;
  text: string;
  speakerLabel?: string;
}

export interface XopcNoteRecording {
  id: string;
  noteId: string;
  clipIndex: number;
  status: XopcNoteRecordingStatus;
  audioAttachmentId?: string;
  audioUrl?: string;
  mimeType?: string;
  durationMs: number;
  transcriptText: string;
  language?: string;
  source: XopcNoteRecordingSource;
  recordedAt: number;
  finishedAt?: number;
  createdAt: number;
  updatedAt: number;
  segments: XopcNoteRecordingSegment[];
}

export interface XopcNoteRecordingsListResponse {
  noteId: string;
  recordings: XopcNoteRecording[];
}

export interface XopcNoteRecordingStreamCapabilities {
  streaming: boolean;
  dualTrack: boolean;
  sampleRate: number;
}

export interface XopcNoteRecordingStreamTicket {
  ticket: string;
  wsPath: string;
  protocol: string;
  capabilities: XopcNoteRecordingStreamCapabilities;
}

export interface XopcNoteRecordingFinishInput {
  durationMs: number;
  transcriptText?: string;
  language?: string;
  segments?: XopcNoteRecordingSegment[];
  wav?: Uint8Array;
  filePath?: string;
  fileName?: string;
  mimeType?: string;
  liveInterrupted?: boolean;
}

export interface XopcNoteRecordingDeleteResponse {
  deleted: boolean;
}
