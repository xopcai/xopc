import {
  secretRequestResponseResultSchema,
  secretRequestsListResponseSchema,
  type SecretRequestResponseResult,
  type SecretRequestView,
  type SecretSubmissionPayload,
} from '@xopcai/gateway-contract';

import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export async function fetchSessionSecretRequests(
  conversationId: string,
  signal?: AbortSignal,
): Promise<SecretRequestView[] | null> {
  const key = conversationId.trim();
  if (!key) return [];
  const res = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(key)}/secret-requests`), {
    signal,
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const json = await res.json().catch(() => null);
  const parsed = secretRequestsListResponseSchema.safeParse(json);
  return parsed.success ? parsed.data.requests : null;
}

export async function submitSecretRequestResponse(
  requestId: string,
  payload: SecretSubmissionPayload,
): Promise<{ status: number; result: SecretRequestResponseResult | null }> {
  const id = requestId.trim();
  if (!id) {
    return {
      status: 400,
      result: { ok: false, error: { code: 'bad_request', message: '' } },
    };
  }
  const res = await apiFetch(apiUrl(`/api/secret-requests/${encodeURIComponent(id)}/responses`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const json = await res.json().catch(() => null);
  const parsed = secretRequestResponseResultSchema.safeParse(json);
  return {
    status: res.status,
    result: parsed.success ? parsed.data : null,
  };
}
