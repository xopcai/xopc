import { z } from 'zod';

export const NOTE_RECORDING_LIVE_WS_PATH = '/api/notes/recordings/live/v1/ws';
export const NOTE_RECORDING_LIVE_WS_PROTOCOL = 'xopc-note-recording-live-v1';

export const NoteRecordingStatusSchema = z.enum(['recording', 'ready', 'failed']);
export type NoteRecordingStatus = z.infer<typeof NoteRecordingStatusSchema>;

export const NoteRecordingSourceSchema = z.enum(['web', 'electron', 'mobile']);
export type NoteRecordingSource = z.infer<typeof NoteRecordingSourceSchema>;

export const NoteRecordingSegmentSchema = z.object({
  sequence: z.number().int().min(0),
  startedAtMs: z.number().int().min(0),
  endedAtMs: z.number().int().min(0),
  text: z.string(),
  speakerLabel: z.string().optional(),
});
export type NoteRecordingSegment = z.infer<typeof NoteRecordingSegmentSchema>;

export const NoteRecordingSchema = z.object({
  id: z.string().min(1),
  noteId: z.string().min(1),
  clipIndex: z.number().int().min(1),
  status: NoteRecordingStatusSchema,
  transcriptionStatus: z.enum(['transcribing', 'ready', 'failed']).optional(),
  transcriptionError: z.enum(['configuration', 'decoder', 'limit', 'timeout', 'provider', 'no_speech', 'missing_audio']).optional(),
  audioAttachmentId: z.string().optional(),
  audioUrl: z.string().optional(),
  mimeType: z.string().optional(),
  durationMs: z.number().int().min(0),
  transcriptText: z.string(),
  language: z.string().optional(),
  source: NoteRecordingSourceSchema,
  recordedAt: z.number().int(),
  finishedAt: z.number().int().optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  segments: z.array(NoteRecordingSegmentSchema),
});
export type NoteRecording = z.infer<typeof NoteRecordingSchema>;

export const NoteRecordingsListResponseSchema = z.object({
  noteId: z.string().min(1),
  recordings: z.array(NoteRecordingSchema),
});
export type NoteRecordingsListResponse = z.infer<typeof NoteRecordingsListResponseSchema>;

export const NoteRecordingCreateBodySchema = z.object({
  source: NoteRecordingSourceSchema.optional(),
  language: z.string().trim().min(1).max(32).optional(),
  recordedAt: z.number().int().optional(),
});
export type NoteRecordingCreateBody = z.infer<typeof NoteRecordingCreateBodySchema>;

export const NoteRecordingFinishJsonBodySchema = z.object({
  retryTranscription: z.boolean().optional(),
  durationMs: z.number().int().min(0).optional(),
  transcriptText: z.string().optional(),
  language: z.string().trim().min(1).max(32).optional(),
  segments: z.array(NoteRecordingSegmentSchema).optional(),
});
export type NoteRecordingFinishJsonBody = z.infer<typeof NoteRecordingFinishJsonBodySchema>;

export const NoteRecordingStreamTicketBodySchema = z.object({
  language: z.string().trim().min(1).max(32).optional(),
});
export type NoteRecordingStreamTicketBody = z.infer<typeof NoteRecordingStreamTicketBodySchema>;

export const NoteRecordingStreamTicketResponseSchema = z.object({
  ticket: z.string().min(1),
  wsPath: z.string().min(1),
  protocol: z.string().min(1),
  capabilities: z.object({
    streaming: z.boolean(),
    dualTrack: z.boolean(),
    sampleRate: z.number().int().positive(),
  }),
});
export type NoteRecordingStreamTicketResponse = z.infer<typeof NoteRecordingStreamTicketResponseSchema>;
