import type {
  EndpointToolDescriptor,
  EndpointWorkspaceSummary,
} from '@xopcai/endpoint-tools-protocol';

import type { EndpointRegistry } from './registry.js';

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

export interface EndpointWakeRuntimeBinding {
  registry: EndpointRegistry;
  hasActiveLease?: (endpointId: string) => boolean;
}

export interface EndpointWakeProvider {
  listWakeable(principalScope?: string): WakeableEndpointSummary[];
  getWakeable(endpointId: string): WakeableEndpointSummary | undefined;
  ensureAwake(endpointId: string, signal?: AbortSignal): Promise<void>;
  attachRuntime?(binding: EndpointWakeRuntimeBinding): void;
  recordActivity?(endpointId: string, phase: 'start' | 'end'): void;
  close?(): Promise<void> | void;
}
