import type {
  EndpointToolDescriptor,
  EndpointWorkspaceSummary,
} from '@xopcai/endpoint-tools-protocol';

export interface WakeableEndpointSummary {
  principalId: string;
  endpointId: string;
  displayName: string;
  kind: 'sandbox';
  platform: string;
  appVersion: string;
  lifecycle: 'wakeable' | 'waking' | 'hibernating';
  tools: EndpointToolDescriptor[];
  workspaceSummary?: EndpointWorkspaceSummary;
}

export interface EndpointWakeProvider {
  listWakeable(principalScope?: string): WakeableEndpointSummary[];
  getWakeable(endpointId: string): WakeableEndpointSummary | undefined;
  ensureAwake(endpointId: string, signal?: AbortSignal): Promise<void>;
}
