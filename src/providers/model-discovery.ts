import type { CustomModel, ProviderConfig } from '../config/models-json.js';
import { resolveHeaders } from '../config/resolve-config-value.js';

import type { DomesticProviderModelPreset } from './domestic-presets.js';
import { resolveModelApiKeyConfig } from './env-keys.js';
import { isLocalCompletionsProvider } from './local-model.js';

export type DiscoverableProviderApi = Extract<
  NonNullable<ProviderConfig['api']>,
  'openai-completions' | 'openai-responses'
>;

export interface DiscoverProviderModelsParams {
  providerId: string;
  baseUrl: string;
  apiKey?: string;
  resolvedApiKey?: string;
  api?: ProviderConfig['api'];
  headers?: Record<string, string>;
  timeoutMs?: number;
  limit?: number;
  thinkingModelIds?: ReadonlySet<string>;
}

export interface DiscoveredProviderModel extends DomesticProviderModelPreset {
  source: 'live';
  thinkingLevelMap?: CustomModel['thinkingLevelMap'];
}

interface OpenAiModelsResponse {
  data?: unknown;
}

function joinEndpoint(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${suffix.replace(/^\/+/, '')}`;
}

function normalizeModelId(row: unknown): string | undefined {
  if (typeof row === 'string') return row.trim() || undefined;
  if (!row || typeof row !== 'object') return undefined;
  const id = (row as { id?: unknown }).id;
  return typeof id === 'string' && id.trim() ? id.trim() : undefined;
}

function normalizeOpenAiModels(body: OpenAiModelsResponse, limit: number): DiscoveredProviderModel[] {
  const rows = Array.isArray(body.data) ? body.data : [];
  const ids = new Set<string>();
  const models: DiscoveredProviderModel[] = [];
  for (const row of rows) {
    const id = normalizeModelId(row);
    if (!id || ids.has(id)) continue;
    ids.add(id);
    models.push({ id, name: id, input: ['text'], source: 'live' });
    if (models.length >= limit) break;
  }
  return models.sort((a, b) => a.id.localeCompare(b.id, undefined, { sensitivity: 'base' }));
}

const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

function mapThinkingLevels(levels: unknown): DiscoveredProviderModel['thinkingLevelMap'] {
  if (!Array.isArray(levels)) return undefined;
  const known = THINKING_LEVELS.filter(level => levels.includes(level));
  const off = levels.includes('none') ? 'none' : levels.includes('off') ? 'off' : null;
  if (known.length === 0 && off === null) return undefined;
  return {
    off,
    ...Object.fromEntries(THINKING_LEVELS.map(level => [level, known.includes(level) ? level : null])),
  };
}

async function discoverLlamaThinkingLevels(
  baseUrl: string,
  model: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<DiscoveredProviderModel['thinkingLevelMap']> {
  const endpoint = new URL(baseUrl);
  const prefix = endpoint.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  endpoint.pathname = `${prefix}/props`;
  endpoint.searchParams.set('model', model);
  endpoint.searchParams.set('autoload', 'false');
  endpoint.hash = '';
  const init = { headers, signal, redirect: 'error' as const };

  try {
    const props = await fetch(endpoint.href, init);
    if (!props.ok) return undefined;
    const { chat_template_caps: caps } = await props.json() as {
      chat_template_caps?: { reasoning_effort_levels?: unknown; supports_reasoning_effort?: boolean };
    };
    if (Array.isArray(caps?.reasoning_effort_levels)) return mapThinkingLevels(caps.reasoning_effort_levels);
    if (caps?.supports_reasoning_effort === false) return undefined;

    // Older llama.cpp versions can report the accepted levels in a template-rendering error.
    endpoint.pathname = `${prefix}/apply-template`;
    const response = await fetch(endpoint.href, {
      ...init,
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Hello' }],
        reasoning_effort: 'minimal',
      }),
    });
    if (response.status !== 400) return undefined;
    const body = await response.json() as { error?: { message?: unknown } };
    const message = body?.error?.message;
    if (typeof message !== 'string') return undefined;
    const listed = /reasoning_(?:effort|strength) [^\r\n]+? is not supported by the chat template, supported levels: ([a-z]+(?:,\s*[a-z]+)*)/i.exec(message)?.[1];
    return listed ? mapThinkingLevels(listed.toLowerCase().split(/,\s*/)) : undefined;
  } catch {
    return undefined;
  }
}

export function isProviderApiDiscoverable(api: ProviderConfig['api'] | undefined): api is DiscoverableProviderApi {
  return !api || api === 'openai-completions' || api === 'openai-responses';
}

export async function discoverProviderModels(
  params: DiscoverProviderModelsParams,
): Promise<DiscoveredProviderModel[]> {
  if (!isProviderApiDiscoverable(params.api)) {
    throw new Error(`Model discovery is only supported for OpenAI-compatible providers: ${params.providerId}`);
  }
  if (!URL.canParse(params.baseUrl)) {
    throw new Error(`Invalid Base URL for ${params.providerId}`);
  }

  const resolvedApiKey = params.resolvedApiKey ?? (params.apiKey ? resolveModelApiKeyConfig(params.providerId, params.apiKey) : undefined);
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...(resolveHeaders(params.headers) ?? {}),
  };
  if (resolvedApiKey) {
    headers.authorization = `Bearer ${resolvedApiKey}`;
  }

  const timeout = AbortSignal.timeout(params.timeoutMs ?? 10_000);
  const endpoint = joinEndpoint(params.baseUrl, '/models');
  const res = await fetch(endpoint, {
    method: 'GET',
    headers,
    signal: timeout,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(
      `${params.providerId} model discovery failed (${res.status}) at ${endpoint}${
        text ? `: ${text.slice(0, 300)}` : ''
      }`,
    );
  }

  const body = (await res.json()) as OpenAiModelsResponse;
  const models = normalizeOpenAiModels(body, params.limit ?? 500);
  if (models.length === 0) {
    throw new Error(`${params.providerId} model discovery returned no model ids`);
  }

  if (isLocalCompletionsProvider(params.baseUrl, params.api)) {
    const llamaIds = new Set((Array.isArray(body.data) ? body.data : [])
      .filter(row => row && typeof row === 'object' && row.owned_by === 'llamacpp')
      .map(normalizeModelId));
    const signal = AbortSignal.any([timeout, AbortSignal.timeout(2_000)]);
    for (const model of models) {
      if (signal.aborted) break;
      if (!llamaIds.has(model.id) || (params.thinkingModelIds && !params.thinkingModelIds.has(model.id))) continue;
      const thinkingLevelMap = await discoverLlamaThinkingLevels(params.baseUrl, model.id, headers, signal);
      if (thinkingLevelMap) {
        model.thinkingLevelMap = thinkingLevelMap;
        model.reasoning = true;
      }
    }
  }
  return models;
}
