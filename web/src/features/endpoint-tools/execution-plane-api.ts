import { supportsExecutionPlane, type ExecutionDevice, type ExecutionJob } from '@xopcai/endpoint-tools-protocol';
import useSWR, { useSWRConfig } from 'swr';
import useSWRSubscription from 'swr/subscription';

import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

// Share the compatibility handshake for this Gateway session. REST still authorizes each request.
let checked: { session: string | undefined; ready: Promise<void> } | undefined;
function requireExecutionPlane() {
  const session = useGatewayStore.getState().conversationId;
  if (checked && checked.session === session) return checked.ready;
  if (typeof window !== 'undefined') {
    window.addEventListener('gateway-realtime-connected', resetCompatibility, { once: true, capture: true });
  }
  const ready = checkExecutionPlane().catch(error => {
    if (checked?.ready === ready) checked = undefined;
    throw error;
  });
  checked = { session, ready };
  return ready;
}

function resetCompatibility() {
  checked = undefined;
}

async function checkExecutionPlane() {
  const response = await apiFetch(apiUrl('/api/endpoint-tools/compatibility'));
  if (!response.ok || !supportsExecutionPlane((await response.json())?.payload?.executionPlane)) {
    throw new Error('Execution protocol incompatible. Update XOPC.');
  }
}

async function executionFetch(url: string) {
  await requireExecutionPlane();
  return apiFetch(url);
}

async function executionJson<T>(...args: Parameters<typeof fetchJson>) {
  await checkExecutionPlane();
  return fetchJson<T>(...args);
}

export const EXECUTION_ENVIRONMENTS_KEY = '/api/execution/environments';

export function executionJobKey(jobId: string | null | undefined): string | null {
  return jobId ? apiUrl(`/api/execution/jobs/${encodeURIComponent(jobId)}`) : null;
}

export async function fetchExecutionEnvironments(): Promise<ExecutionDevice[]> {
  const res = await executionFetch(apiUrl(EXECUTION_ENVIRONMENTS_KEY));
  if (res.status === 404 || res.status === 403) return [];
  if (!res.ok) throw new Error('Failed to load execution environments');
  const json = (await res.json()) as { ok: boolean; payload?: { devices?: ExecutionDevice[] } };
  return json.payload?.devices ?? [];
}

export async function fetchExecutionJob(url: string): Promise<ExecutionJob | null> {
  const res = await executionFetch(url);
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw new Error('Failed to load execution job');
  const json = (await res.json()) as { ok: boolean; payload?: { job?: ExecutionJob } };
  return json.payload?.job ?? null;
}

export function useExecutionEnvironments(enabled = true) {
  const { mutate } = useSWRConfig();
  const key = enabled ? EXECUTION_ENVIRONMENTS_KEY : null;
  const swr = useSWR(key, fetchExecutionEnvironments, {
    revalidateOnFocus: false,
    revalidateOnReconnect: true,
    shouldRetryOnError: false,
  });

  useSWRSubscription(key, () => {
    const refresh = () => {
      void mutate(key);
    };
    window.addEventListener('endpoint-registry-changed', refresh);
    window.addEventListener('gateway-realtime-connected', refresh);
    return () => {
      window.removeEventListener('endpoint-registry-changed', refresh);
      window.removeEventListener('gateway-realtime-connected', refresh);
    };
  });

  return swr;
}

export async function reconcileExecutionJob(jobId: string): Promise<ExecutionJob | null> {
  return fetchExecutionJob(apiUrl(`/api/execution/jobs/${encodeURIComponent(jobId)}?reconcile=1`));
}

export function useExecutionJob(jobId: string | null | undefined) {
  const key = executionJobKey(jobId);
  const { mutate } = useSWRConfig();
  const swr = useSWR(key, fetchExecutionJob, {
    revalidateOnFocus: false,
    revalidateOnReconnect: true,
    shouldRetryOnError: false,
  });

  useSWRSubscription(key ? ['execution-job-live', jobId] : null, () => {
    const onUpdate = () => {
      void mutate(key, undefined, { populateCache: false, revalidate: (job: ExecutionJob | undefined) =>
        !job?.finishedAt || (!!job.delivery?.worktreeBranch && !job.delivery.finalizedAt) });
    };
    const onReconnect = () => {
      if (!key || !jobId) return;
      void reconcileExecutionJob(jobId)
        .then((reconciled) => {
          if (reconciled) void mutate(key, reconciled, { revalidate: false });
        })
        .catch(() => {
          void mutate(key);
        });
    };
    window.addEventListener('execution-job-updated', onUpdate);
    window.addEventListener('gateway-realtime-connected', onReconnect);
    return () => {
      window.removeEventListener('execution-job-updated', onUpdate);
      window.removeEventListener('gateway-realtime-connected', onReconnect);
    };
  });

  return swr;
}

export async function cancelExecutionJob(jobId: string, reason?: string): Promise<ExecutionJob> {
  const res = await executionJson<{ ok: boolean; payload: { job: ExecutionJob } }>(
    apiUrl(`/api/execution/jobs/${encodeURIComponent(jobId)}/cancel`),
    {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    },
  );
  return res.payload.job;
}

export async function decideExecutionApproval(
  jobId: string,
  approvalId: string,
  decision: 'approve' | 'deny',
): Promise<ExecutionJob> {
  const res = await executionJson<{ ok: boolean; payload: { job: ExecutionJob } }>(
    apiUrl(`/api/execution/jobs/${encodeURIComponent(jobId)}/approvals/${encodeURIComponent(approvalId)}`),
    {
      method: 'POST',
      body: JSON.stringify({ decision }),
    },
  );
  return res.payload.job;
}

export async function finalizeExecutionJob(
  jobId: string,
  action: 'merge_to_current' | 'keep_branch' | 'discard',
): Promise<ExecutionJob> {
  const res = await executionJson<{ ok: boolean; payload: { job: ExecutionJob } }>(
    apiUrl(`/api/execution/jobs/${encodeURIComponent(jobId)}/finalize`),
    {
      method: 'POST',
      body: JSON.stringify({ action }),
    },
  );
  return res.payload.job;
}
