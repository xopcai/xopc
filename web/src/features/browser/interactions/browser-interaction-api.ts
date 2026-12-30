import type {
  BrowserInputFormStartData,
  BrowserInputFormView,
  BrowserTakeoverView,
} from '@xopcai/gateway-contract';

import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface ConversationBrowserInteractionsPayload {
  inputForms: BrowserInputFormView[];
  takeovers: BrowserTakeoverView[];
}

export interface StageBrowserInputPageResponse {
  pageId: string;
  optionId: string;
  hint: string;
}

export interface SubmitBrowserInputFormResponse {
  state: 'submitted' | 'not_filled' | 'stale';
  view: BrowserInputFormView;
  fields: Array<{ key: string; status: 'filled' | 'answered' | 'not_filled' }>;
  pickerAnswers?: Record<string, string>;
}

export type SubmitBrowserInputPayload =
  | { mode: 'direct'; values: Record<string, string>; saveToVault?: boolean }
  | { mode: 'saved'; itemId: string; expectedRevision?: number; isTotp?: boolean }
  | { mode: 'bind_credential'; credentialId: string; expectedRevision?: number }
  | { mode: 'selections'; selections: Array<{ pageId: string; optionId: string }> };

export class BrowserInteractionApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly fieldKey?: string,
  ) {
    super(message);
    this.name = 'BrowserInteractionApiError';
  }
}

async function postInteractionJson<T>(
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const res = await apiFetch(apiUrl(path), {
    method: 'POST',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(extraHeaders ?? {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null) as {
    ok?: boolean;
    payload?: T;
    code?: string;
    fieldKey?: string;
    error?: string | { code?: string; message?: string };
  } | null;
  if (!res.ok || !json?.ok) {
    const code = json?.code
      ?? (typeof json?.error === 'object' ? json.error?.code : undefined)
      ?? 'REQUEST_FAILED';
    const message = (typeof json?.error === 'string' ? json.error : json?.error?.message)
      ?? `Request failed (${res.status})`;
    throw new BrowserInteractionApiError(code, message, res.status, json?.fieldKey);
  }
  return json.payload as T;
}

export async function fetchConversationBrowserInteractions(
  conversationId: string,
): Promise<ConversationBrowserInteractionsPayload> {
  const res = await fetchJson<{ ok: boolean; payload: ConversationBrowserInteractionsPayload }>(
    apiUrl(`/api/browser/conversations/${encodeURIComponent(conversationId)}/interactions`),
  );
  return res.payload ?? { inputForms: [], takeovers: [] };
}

export function peekBrowserInputForm(formId: string): Promise<BrowserInputFormStartData> {
  return postInteractionJson<BrowserInputFormStartData>(
    `/api/browser/input-forms/${encodeURIComponent(formId)}/peek`,
  );
}

export function startBrowserInputForm(formId: string): Promise<BrowserInputFormStartData> {
  return postInteractionJson<BrowserInputFormStartData>(
    `/api/browser/input-forms/${encodeURIComponent(formId)}/start`,
  );
}

export function stageBrowserInputFormPage(
  formId: string,
  payload: { pageId: string; values: Record<string, string>; saveToVault?: boolean },
): Promise<StageBrowserInputPageResponse> {
  return postInteractionJson<StageBrowserInputPageResponse>(
    `/api/browser/input-forms/${encodeURIComponent(formId)}/stage`,
    payload,
  );
}

export function submitBrowserInputForm(
  formId: string,
  payload: SubmitBrowserInputPayload,
  idempotencyKey: string = crypto.randomUUID(),
): Promise<SubmitBrowserInputFormResponse> {
  return postInteractionJson<SubmitBrowserInputFormResponse>(
    `/api/browser/input-forms/${encodeURIComponent(formId)}/submit`,
    payload,
    { 'Idempotency-Key': idempotencyKey },
  );
}

export function openBrowserTakeover(
  assistanceId: string,
  payload: { conversationId: string; clientId?: string; autoAcquireControl?: boolean },
): Promise<{ takeover: BrowserTakeoverView }> {
  return postInteractionJson<{ takeover: BrowserTakeoverView }>(
    `/api/browser/takeover/${encodeURIComponent(assistanceId)}/open`,
    payload,
  );
}

export function dismissBrowserTakeover(
  assistanceId: string,
  payload: { conversationId: string; clientId?: string },
): Promise<{ takeover: BrowserTakeoverView | null }> {
  return postInteractionJson<{ takeover: BrowserTakeoverView | null }>(
    `/api/browser/takeover/${encodeURIComponent(assistanceId)}/dismiss`,
    payload,
  );
}

export function completeBrowserTakeover(
  assistanceId: string,
  payload: { conversationId: string; clientId?: string },
): Promise<{ takeover: BrowserTakeoverView }> {
  return postInteractionJson<{ takeover: BrowserTakeoverView }>(
    `/api/browser/takeover/${encodeURIComponent(assistanceId)}/complete`,
    payload,
  );
}
