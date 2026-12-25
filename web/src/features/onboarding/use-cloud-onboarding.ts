import useSWR from 'swr';

import { CLOUD_ONBOARDING_SWR_KEY } from '@/features/onboarding/onboarding-constants';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type CloudOnboardingStatus = { status: 'unseen' | 'dismissed'; hasGrant: boolean };
const KEY = CLOUD_ONBOARDING_SWR_KEY;

async function fetchStatus(): Promise<CloudOnboardingStatus> {
  const response = await apiFetch(apiUrl(KEY));
  if (!response.ok) throw new Error(`Cloud onboarding: ${response.status}`);
  const body = await response.json() as { payload: CloudOnboardingStatus };
  return body.payload;
}

export function useCloudOnboarding(enabled: boolean) {
  const { data, error, mutate } = useSWR(enabled ? KEY : null, fetchStatus, { revalidateOnFocus: false });
  return {
    ready: Boolean(data) && !error,
    loading: enabled && !data && !error,
    pending: data?.status === 'unseen' && !data.hasGrant,
    refresh: () => mutate(),
    dismiss: async () => {
      const response = await apiFetch(apiUrl(KEY), { method: 'PUT' });
      if (!response.ok) throw new Error(`Cloud onboarding dismissal: ${response.status}`);
      await mutate({ status: 'dismissed', hasGrant: false }, { revalidate: false });
    },
  };
}
