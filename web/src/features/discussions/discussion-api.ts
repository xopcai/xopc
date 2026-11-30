import type { DiscussionRecordingJob, DiscussionRecordingManifest, DiscussionRecordingPreflight } from '@xopcai/gateway-contract';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

import type {
  DiscussionCaptureSettings,
  DiscussionDetail,
  DiscussionTranscript,
} from './discussion-types';

const CONTROL_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 25_000;

function withTimeoutSignal(ms: number, parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

export function getDiscussionCaptureSettings(): Promise<DiscussionCaptureSettings> {
  return fetchJson(apiUrl('/api/discussion-capture/settings'), { signal: withTimeoutSignal(CONTROL_TIMEOUT_MS) });
}

export function getDiscussionRecordingPreflight(): Promise<DiscussionRecordingPreflight> {
  return fetchJson(apiUrl('/api/discussion-capture/preflight'), { cache: 'no-store', signal: withTimeoutSignal(10_000) });
}

export function acknowledgeDiscussionConsent(consentPolicyVersion: number): Promise<DiscussionCaptureSettings> {
  return fetchJson(apiUrl('/api/discussion-capture/settings'), {
    method: 'PUT',
    body: JSON.stringify({ consentPolicyVersion }),
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function updateDiscussionCapturePreferences(patch: {
  hotwords?: string[] | string;
  diarizationEnabled?: boolean;
}): Promise<DiscussionCaptureSettings> {
  return fetchJson(apiUrl('/api/discussion-capture/settings'), {
    method: 'PATCH',
    body: JSON.stringify(patch),
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function diarizeDiscussion(id: string): Promise<DiscussionTranscript> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/diarize`), {
    method: 'POST',
    signal: withTimeoutSignal(60_000),
  });
}

export async function createDiscussion(input: {
  clientRequestId: string;
  contextProjectId?: string;
  consentPolicyVersion: number;
  source: 'web' | 'electron';
  recordedAt?: number;
}): Promise<DiscussionDetail> {
  return fetchJson<DiscussionDetail>(apiUrl('/api/discussions'), {
    method: 'POST',
    body: JSON.stringify(input),
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function getDiscussion(id: string): Promise<DiscussionDetail> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}`), {
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export async function getDiscussionForNote(noteId: string): Promise<DiscussionDetail | null> {
  try {
    return await fetchJson(apiUrl(`/api/discussions/by-note/${encodeURIComponent(noteId)}`), {
      signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
    });
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

export function getDiscussionTranscript(id: string): Promise<DiscussionTranscript> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/transcript`), {
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function uploadDiscussionSegment(
  discussionId: string,
  sequence: number,
  input: { blob: Blob; startedAtMs: number; endedAtMs: number; sha256: string },
  signal?: AbortSignal,
): Promise<DiscussionTranscript> {
  const form = new FormData();
  form.set('file', input.blob, `segment-${sequence}.wav`);
  form.set('startedAtMs', String(input.startedAtMs));
  form.set('endedAtMs', String(input.endedAtMs));
  form.set('sha256', input.sha256);
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(discussionId)}/segments/${sequence}`), {
    method: 'PUT',
    body: form,
    signal: withTimeoutSignal(UPLOAD_TIMEOUT_MS, signal),
  });
}

export function retryDiscussion(id: string, mode: 'resume' | 'from_audio' = 'resume'): Promise<DiscussionDetail> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/retry`), {
    method: 'POST',
    body: JSON.stringify({ mode }),
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function retryDiscussionSegment(id: string, sequence: number): Promise<DiscussionTranscript> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/segments/${sequence}/retry`), {
    method: 'POST',
    signal: withTimeoutSignal(120_000),
  });
}

export function skipFailedDiscussionSeal(id: string): Promise<DiscussionDetail> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/seal/skip-failed`), {
    method: 'POST',
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function cancelDiscussion(id: string): Promise<DiscussionDetail> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/cancel`), {
    method: 'POST',
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function deleteDiscussionAudio(id: string): Promise<DiscussionDetail> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/audio`), {
    method: 'DELETE',
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function unlinkDiscussionProject(id: string): Promise<DiscussionDetail> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/project`), {
    method: 'DELETE',
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function getRecordingChunks(id: string): Promise<Array<{ sequence: number; sha256: string; bytes: number }>> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/recording/chunks`), {
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function uploadRecordingChunk(
  id: string,
  sequence: number,
  blob: Blob,
  sha256: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const normalizedSha = sha256.trim().toLowerCase();
  const query = normalizedSha ? `?sha256=${encodeURIComponent(normalizedSha)}` : '';
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/recording/chunks/${sequence}${query}`), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream', 'x-audio-sha256': normalizedSha },
    body: blob,
    signal: withTimeoutSignal(UPLOAD_TIMEOUT_MS, signal),
  });
}

export function sealRecording(id: string, input: DiscussionRecordingManifest): Promise<DiscussionRecordingJob> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/capture/seal`), {
    method: 'POST',
    body: JSON.stringify(input),
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export function getRecordingJob(id: string): Promise<DiscussionRecordingJob> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/recording/job`), {
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export interface DiscussionLiveStreamTicketResponse {
  ticket: string;
  wsPath: string;
  capabilities: { streaming: boolean; dualTrack: boolean; sampleRate: number };
}

export function issueDiscussionLiveStreamTicket(
  id: string,
  language?: string,
): Promise<DiscussionLiveStreamTicketResponse> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/live-stream/ticket`), {
    method: 'POST',
    body: JSON.stringify(language ? { language } : {}),
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export interface DiscussionWaveformResponse {
  durationMs: number;
  peaks: number[];
  silenceRanges: Array<[number, number]>;
}

export function getDiscussionWaveform(id: string): Promise<DiscussionWaveformResponse> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/waveform`), {
    signal: withTimeoutSignal(30_000),
  });
}

export interface DiscussionRollingChapter {
  chapterIndex: number;
  startedAtMs: number;
  endedAtMs: number;
  title: string;
  summary: string;
  keyPoints: string[];
  candidateActions: Array<{ title: string; owner?: string }>;
  createdAt: number;
}

export function getDiscussionRollingChapters(id: string): Promise<{ chapters: DiscussionRollingChapter[] }> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/rolling-chapters`), {
    signal: withTimeoutSignal(CONTROL_TIMEOUT_MS),
  });
}

export interface DiscussionLiveAskResponse {
  answer: string;
  evidenceSegmentIds: number[];
  modelRef: string;
}

export function askDiscussionLiveCopilot(id: string, question: string): Promise<DiscussionLiveAskResponse> {
  return fetchJson(apiUrl(`/api/discussions/${encodeURIComponent(id)}/live-ask`), {
    method: 'POST',
    body: JSON.stringify({ question }),
    signal: withTimeoutSignal(45_000),
  });
}
