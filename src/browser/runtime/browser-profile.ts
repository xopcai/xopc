import type { BrowserTarget } from '@xopcai/browser-control-contract';
import type { BrowserActivityDriver } from '@xopcai/gateway-contract';

import type { BrowserDriverKind } from '../readiness.js';

export type BrowserProfileDriverKind =
  | 'electron_managed'
  | 'chrome_extension'
  | 'chrome_attached_tab'
  | 'playwright'
  | 'cdp';

export type BrowserCapabilityFlag =
  | 'dom'
  | 'extract'
  | 'query_dom'
  | 'history'
  | 'network'
  | 'visual'
  | 'tabs'
  | 'upload'
  | 'takeover';

export type BrowserConstraintFlag =
  | 'read_only'
  | 'same_origin_only'
  | 'no_screenshots'
  | 'no_uploads'
  | 'no_tabs'
  | 'no_takeover'
  | 'consequential_denied';

export interface BrowserRuntimeProfile {
  driver: BrowserProfileDriverKind;
  label: string;
  capabilities: readonly BrowserCapabilityFlag[];
  constraints: readonly BrowserConstraintFlag[];
  origin?: string;
}

export function resolveBrowserRuntimeProfile(params: {
  driverKind?: 'playwright' | 'extension' | 'desktop';
  activityDriver?: BrowserActivityDriver;
  configuredDriver?: BrowserDriverKind;
  target?: BrowserTarget;
  attachedMode?: 'read' | 'act';
  supportsUserTakeover?: boolean;
  isElectronManaged?: boolean;
}): BrowserRuntimeProfile {
  if (params.target?.kind === 'attached_tab') {
    return {
      driver: 'chrome_attached_tab',
      label: 'Chrome extension (attached user tab)',
      capabilities: ['dom', 'extract', 'query_dom', 'visual', 'takeover'],
      constraints: ['same_origin_only', 'no_tabs', 'no_uploads',
        ...(params.attachedMode === 'act' ? [] : ['read_only' as const])],
    };
  }

  if (params.driverKind === 'extension' || (!params.driverKind && params.configuredDriver === 'extension' && !params.isElectronManaged)) {
    return {
      driver: 'chrome_extension',
      label: 'Chrome extension (user Chrome)',
      capabilities: ['dom', 'extract', 'query_dom', 'history', 'visual', 'tabs', 'upload', 'takeover'],
      constraints: [],
    };
  }

  if (params.driverKind === 'desktop' || params.isElectronManaged) {
    return {
      driver: 'electron_managed',
      label: 'Electron built-in browser',
      capabilities: ['dom', 'extract', 'query_dom', 'history', 'network', 'visual', 'tabs', 'upload', 'takeover'],
      constraints: [],
    };
  }

  if (params.configuredDriver === 'cdp' || params.configuredDriver === 'chrome_attach' || params.activityDriver === 'cdp') {
    return {
      driver: 'cdp',
      label: 'CDP browser',
      capabilities: ['dom', 'extract', 'query_dom', 'history', 'network', 'visual', 'tabs', 'upload', 'takeover'],
      constraints: [],
    };
  }

  return {
    driver: 'playwright',
    label: 'Managed Chromium browser',
    capabilities: ['dom', 'extract', 'query_dom', 'history', 'network', 'visual', 'tabs', 'upload', 'takeover'],
    constraints: [],
  };
}

export function formatBrowserProfileHeader(profile: BrowserRuntimeProfile): string {
  const caps = profile.capabilities.join(', ');
  const parts = [
    `Browser: ${profile.driver} (${profile.label})`,
    `capabilities=[${caps}]`,
    ...(profile.constraints.length > 0 ? [`constraints=[${profile.constraints.join(', ')}]`] : []),
    ...(profile.origin ? [`origin=${profile.origin}`] : []),
  ];
  return parts.join(' | ');
}

export function formatBrowserRuntimeContext(profile: BrowserRuntimeProfile): string {
  const lines = [
    '## Active Browser Runtime',
    `- ${formatBrowserProfileHeader(profile)}`,
  ];
  if (profile.constraints.length > 0) {
    lines.push('- Respect active constraints; do not call actions unsupported by this driver.');
  }
  return lines.join('\n');
}
