import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type UserProfile = {
  callName: string;
  role: string;
  pronouns: string;
  timezone: string;
  locale: string;
};

export type PriorityWindowStatus = 'active' | 'paused' | 'completed' | 'expired';

type RawUserModelProfilePayload = {
  profile?: {
    callName?: unknown;
    pronouns?: unknown;
    timezone?: unknown;
    locale?: unknown;
    role?: unknown;
  };
  suggestedCallName?: unknown;
};

export async function fetchUserProfile(): Promise<{ profile: UserProfile; suggestedCallName?: string }> {
  const model = await fetchJson<RawUserModelProfilePayload>(apiUrl('/api/user-model'));
  const raw = model.profile ?? {};
  return {
    profile: {
      callName: typeof raw.callName === 'string' ? raw.callName : '',
      role: typeof raw.role === 'string' ? raw.role : '',
      pronouns: typeof raw.pronouns === 'string' ? raw.pronouns : '',
      timezone: typeof raw.timezone === 'string' ? raw.timezone : '',
      locale: typeof raw.locale === 'string' ? raw.locale : '',
    },
    ...(typeof model.suggestedCallName === 'string'
      ? { suggestedCallName: model.suggestedCallName }
      : {}),
  };
}

export async function updateUserProfile(input: Partial<UserProfile>): Promise<UserProfile> {
  const result = await fetchJson<{ profile: Partial<UserProfile> }>(apiUrl('/api/user-model/profile'), {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return {
    callName: result.profile.callName ?? '',
    role: result.profile.role ?? '',
    pronouns: result.profile.pronouns ?? '',
    timezone: result.profile.timezone ?? '',
    locale: result.profile.locale ?? '',
  };
}

export function detectBrowserTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function updatePriority(id: string, input: {
  title?: string;
  desiredOutcome?: string;
  validTo?: number;
  status?: PriorityWindowStatus;
}): Promise<unknown> {
  return fetchJson(apiUrl(`/api/user-model/priorities/${encodeURIComponent(id)}`), {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function createPriority(input: { title: string; validTo: number }): Promise<unknown> {
  const validFrom = Date.now();
  return fetchJson(apiUrl('/api/user-model/priorities'), {
    method: 'POST',
    body: JSON.stringify({
      targetType: 'topic',
      targetId: input.title.trim(),
      rank: 'primary',
      urgency: 1,
      scope: { type: 'global' },
      validFrom,
      validTo: input.validTo,
    }),
  });
}
