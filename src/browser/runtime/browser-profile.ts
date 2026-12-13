import type { BrowserTarget } from '@xopcai/browser-control-contract';
import type { BrowserActivityDriver } from '@xopcai/gateway-contract';

export type BrowserProfileDriverKind =
  | 'electron_managed'
  | 'electron_embedded_tab'
  | 'chrome_extension'
  | 'chrome_attached_tab'
  | 'remote_device'
  | 'playwright'
  | 'cdp'
  | 'remote_cloud';

export type BrowserCapabilityFlag =
  | 'dom'
  | 'extract'
  | 'query_dom'
  | 'history'
  | 'script'
  | 'network'
  | 'visual'
  | 'visual_grounding'
  | 'tabs'
  | 'upload'
  | 'webmcp'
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
  configuredDriver?: 'playwright' | 'extension' | 'cdp' | 'remote';
  target?: BrowserTarget;
  embeddedMode?: 'read' | 'act';
  attachedMode?: 'read' | 'act';
  embeddedOrigin?: string;
  supportsUserTakeover?: boolean;
  isElectronManaged?: boolean;
}): BrowserRuntimeProfile {
  if (params.target?.kind === 'embedded_tab' || params.embeddedOrigin) {
    return {
      driver: 'electron_embedded_tab',
      label: 'Electron built-in side tab (granted)',
      capabilities: ['dom', 'takeover'],
      constraints: [
        ...(params.embeddedMode === 'read' ? ['read_only' as const] : []),
        'same_origin_only',
        'no_screenshots',
        'no_uploads',
        'no_tabs',
        'consequential_denied',
      ],
      ...(params.embeddedOrigin ? { origin: params.embeddedOrigin } : {}),
    };
  }

  if (params.activityDriver === 'device' || params.supportsUserTakeover === false) {
    return {
      driver: 'remote_device',
      label: 'Remote paired desktop browser',
      capabilities: ['dom', 'visual', 'tabs'],
      constraints: ['no_uploads', 'no_takeover'],
    };
  }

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
      capabilities: ['dom', 'extract', 'query_dom', 'history', 'script', 'visual', 'tabs', 'upload', 'takeover'],
      constraints: [],
    };
  }

  if (params.driverKind === 'desktop' || params.isElectronManaged) {
    return {
      driver: 'electron_managed',
      label: 'Electron built-in browser',
      capabilities: ['dom', 'extract', 'query_dom', 'history', 'script', 'network', 'visual', 'visual_grounding', 'tabs', 'upload', 'webmcp', 'takeover'],
      constraints: [],
    };
  }

  if (params.configuredDriver === 'cdp' || params.activityDriver === 'cdp') {
    return {
      driver: 'cdp',
      label: 'CDP browser',
      capabilities: ['dom', 'extract', 'query_dom', 'history', 'script', 'network', 'visual', 'visual_grounding', 'tabs', 'upload', 'webmcp', 'takeover'],
      constraints: [],
    };
  }

  if (params.configuredDriver === 'remote' || params.activityDriver === 'remote') {
    return {
      driver: 'remote_cloud',
      label: 'Remote cloud browser',
      capabilities: ['dom', 'extract', 'query_dom', 'history', 'script', 'network', 'visual', 'visual_grounding', 'tabs', 'webmcp', 'takeover'],
      constraints: [],
    };
  }

  return {
    driver: 'playwright',
    label: 'Managed Chromium browser',
    capabilities: ['dom', 'extract', 'query_dom', 'history', 'script', 'network', 'visual', 'visual_grounding', 'tabs', 'upload', 'webmcp', 'takeover'],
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
