export type MusicMode = 'song' | 'instrumental';
export const TENCENT_MPS_MUSIC_PROVIDER = 'tencent-mps';

export type MusicJobState = 'queued' | 'submitting' | 'submitted' | 'running' | 'saving' | 'completed' | 'failed' | 'submission_unknown';
export type MusicJobErrorCode =
  | 'provider_rate_limited'
  | 'provider_rejected'
  | 'provider_failed'
  | 'credentials_missing'
  | 'status_retrying'
  | 'audio_retrying'
  | 'expired';

export interface MusicGenerationJob {
  id: string;
  workId: string;
  parentId: string | null;
  versionNumber: number;
  modelRef: string;
  title: string;
  mode: MusicMode;
  prompt: string;
  lyrics: string | null;
  requestedDurationSeconds?: number;
  state: MusicJobState;
  durationMs: number | null;
  error: string | null;
  errorCode?: MusicJobErrorCode | null;
  createdAt: number;
}

export interface MusicGenerationSession {
  configured: boolean;
  jobs: MusicGenerationJob[];
}

export interface MusicGenerationDefaults {
  mode: MusicMode;
}

export interface MusicModelSettings {
  defaults: MusicGenerationDefaults;
  modelRef: string;
  models: Array<{
    ref: string;
    name: string;
    providerId: string;
    modes: readonly MusicMode[];
    creditMicroPerTrack?: number;
  }>;
  credentials: Record<string, 'saved' | 'environment' | 'oauth' | 'missing'>;
}
