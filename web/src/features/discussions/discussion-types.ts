import type { Note } from '@/features/notes/notes-api';

export type { DiscussionStatus, DiscussionSource, DiscussionProjectInferenceSource, DiscussionFailureStage, DiscussionFact, DiscussionChapter, DiscussionTemplate, DiscussionActionItem, DiscussionOrganization, DiscussionCapture, DiscussionTranscriptSegmentStatus, DiscussionTranscriptSegment, DiscussionTranscriptStats, DiscussionTranscript, DiscussionOrganizationRecord, DiscussionCaptureSettings, CreateDiscussionInput, ListDiscussionsQuery, DiscussionListResult, DiscussionMetrics } from '@xopcai/gateway-contract';
import type { DiscussionCapture, DiscussionTranscript, DiscussionOrganizationRecord } from '@xopcai/gateway-contract';
export interface DiscussionDetail { discussion: DiscussionCapture; note: Note; transcript: DiscussionTranscript; organization?: DiscussionOrganizationRecord; processing?: import('@xopcai/gateway-contract').DiscussionProcessingProgress; recordingJob?: import('@xopcai/gateway-contract').DiscussionRecordingJob }

export interface DiscussionDraft {
  id: string;
  gatewayUrl?: string;
  epochs?: { firstChunk: number; mimeType: string; startedAt: number; previousEndedAt?: number; savedThroughMs?: number }[];
  sealRequested?: boolean;
  projectId?: string;
  serverDiscussionId?: string;
  consentPolicyVersion?: number;
  fileName?: string;
  mimeType: string;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  durationMs: number;
  chunkCount: number;
  lastSequence: number;
  nextLiveSequence?: number;
  uploadedThroughChunk?: number;
  deferredGaps?: Array<{ startedAtMs: number; endedAtMs: number }>;
  state: 'recording' | 'stopped' | 'upload_failed';
  mediaCoverage?: import('./recording-media-coverage').RecordingMediaCoverage & { committedChunkCount: number };
  saveOutcome?: 'complete' | 'interrupted' | 'incomplete';
}

export interface DiscussionDraftChunk {
  draftId: string;
  index: number;
  blob: Blob;
  sha256?: string;
  createdAt: number;
}

export interface DiscussionLiveSegment {
  draftId: string;
  sequence: number;
  blob: Blob;
  startedAtMs: number;
  endedAtMs: number;
  sha256: string;
  createdAt: number;
}
