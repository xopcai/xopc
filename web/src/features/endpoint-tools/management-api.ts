import type {
  EndpointAvailability,
  EndpointEffect,
  EndpointKind,
  EndpointLifecycle,
  EndpointToolDescriptor,
  EndpointToolErrorCode,
  EndpointWorkspaceSummary,
} from '@xopcai/endpoint-tools-protocol';

import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface ManagedEndpoint {
  principalId: string;
  endpointId: string;
  connectionId: string;
  displayName: string;
  kind: EndpointKind;
  platform: string;
  appVersion: string;
  availability: EndpointAvailability;
  lifecycle?: EndpointLifecycle;
  workspaceSummary?: EndpointWorkspaceSummary;
  lastHeartbeatAt: number;
  tools: Array<{ descriptor: EndpointToolDescriptor; revision: string }>;
}

export interface ManagedDeviceIdentity {
  createdAt: number;
  lastSeenAt?: number;
  revokedAt?: number;
}

export interface ManagedDevice {
  id: string;
  displayName: string;
  kind: EndpointKind;
  platform: string;
  createdAt: number;
  lastSeenAt?: number;
  access: (ManagedDeviceIdentity & { scopes: string[]; requestProofVersion?: number }) | null;
  principal: ManagedDeviceIdentity | null;
  endpoints: ManagedEndpoint[];
  settingsRevision?: number;
}

export interface ManagedEndpointInvocation {
  id: string;
  principalId: string;
  endpointId: string;
  toolName: string;
  operationId?: string;
  effect: EndpointEffect;
  confirmationRequired: boolean;
  status: 'running' | 'succeeded' | 'failed';
  errorCode?: EndpointToolErrorCode;
  errorMessage?: string;
  startedAt: number;
  completedAt?: number;
}

export interface ManagedEndpointInvocationPage {
  items: ManagedEndpointInvocation[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export type InvocationFilters = {
  page: number;
  pageSize: number;
  query: string;
  principalId: string;
  status: '' | ManagedEndpointInvocation['status'];
  effect: '' | EndpointEffect;
};

async function payload<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null) as {
    payload?: T;
    error?: { message?: string };
  } | null;
  if (!response.ok || body?.payload === undefined) {
    throw Object.assign(new Error(body?.error?.message ?? `Endpoint management request failed: ${response.status}`), {
      status: response.status,
    });
  }
  return body.payload;
}

export function managedDevicesKey(): string {
  return apiUrl('/api/endpoint-tools/devices');
}

export function endpointInvocationsKey(filters: InvocationFilters): string {
  const params = new URLSearchParams({ page: String(filters.page), pageSize: String(filters.pageSize) });
  if (filters.query.trim()) params.set('query', filters.query.trim());
  if (filters.principalId) params.set('principalId', filters.principalId);
  if (filters.status) params.set('status', filters.status);
  if (filters.effect) params.set('effect', filters.effect);
  return apiUrl(`/api/endpoint-tools/invocations?${params}`);
}

export async function fetchManagedDevices(): Promise<ManagedDevice[]> {
  return payload<ManagedDevice[]>(await apiFetch(managedDevicesKey()));
}

export async function revokeManagedDevices(ids: string[], { onlyOffline = false } = {}): Promise<void> {
  const chunks = Array.from({ length: Math.ceil(ids.length / 100) }, (_, index) => (
    ids.slice(index * 100, (index + 1) * 100)
  ));
  await Promise.all(chunks.map(async (chunk) => {
    await payload(await apiFetch(apiUrl('/api/endpoint-tools/devices/revoke'), {
      method: 'POST',
      body: JSON.stringify({ ids: chunk, ...(onlyOffline && { onlyOffline }) }),
    }));
  }));
}

export async function fetchEndpointInvocations(filters: InvocationFilters): Promise<ManagedEndpointInvocationPage> {
  return payload<ManagedEndpointInvocationPage>(await apiFetch(endpointInvocationsKey(filters)));
}

export async function renameManagedDevice(id: string, nickname: string, expectedRevision: number): Promise<void> {
  await payload(await apiFetch(apiUrl(`/api/endpoint-tools/devices/${encodeURIComponent(id)}`), {
    method: 'PATCH', body: JSON.stringify({ nickname, expectedRevision }),
  }));
}
