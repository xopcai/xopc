import type { ExecutionDevice } from '@xopcai/endpoint-tools-protocol';

import { listExecutionDevices } from './execution-router.js';
import { isCloudCellMode } from '../infra/cloud-cell-mode.js';
import type { EndpointToolRuntime } from './runtime.js';

function companionDesktops(runtime: EndpointToolRuntime | undefined, nowMs?: number) {
  return listExecutionDevices(runtime, nowMs).filter(device => device.kind === 'desktop');
}

function formatDeviceStatus(view: ExecutionDevice): string {
  if (view.paused) return 'paused (Kill Switch active)';
  if (view.screenLocked && view.unattendedMode === 'locked_block') {
    return 'screen-locked (remote access blocked by user policy)';
  }
  if (view.attached) {
    return view.screenLocked && view.unattendedMode === 'locked_projects_only'
      ? 'online (unattended projects-only while locked)'
      : 'online & attached';
  }
  return 'standby (attaching or temporarily unreachable)';
}

/**
 * Builds a bounded (<= 2,600 characters) dynamic system prompt section describing connected Local Companions,
 * their mounted projects, local coding agents, and Cloud Sandbox fallback routing rules.
 * Returns `undefined` outside Cloud Cell mode.
 */
export function buildHybridCompanionPromptContext(
  runtime: EndpointToolRuntime | undefined,
  options?: { nowMs?: number; forceCloudMode?: boolean },
): string | undefined {
  const cloudMode = options?.forceCloudMode ?? isCloudCellMode();
  if (!cloudMode) return undefined;
  const relevant = companionDesktops(runtime, options?.nowMs);

  const lines: string[] = ['## Hybrid Execution Targets (Live Snapshot)'];

  if (relevant.length === 0) {
    lines.push('- Local Companion: none online (desktop offline or not paired).');
  } else {
    for (const dev of relevant.slice(0, 4)) {
      const agentsLabel = dev.codingAgents.length > 0 ? `, coding_agents: [${dev.codingAgents.join(', ')}]` : '';
      const chromeLabel = dev.chromeConnected
        ? `, local_chrome: connected${dev.chromeTabsCount > 0 ? ` (${dev.chromeTabsCount} tabs)` : ''}`
        : '';
      lines.push(`- Local Companion "${dev.displayName}" (${dev.platform}, ${formatDeviceStatus(dev)}${agentsLabel}${chromeLabel})`);
      if (dev.workspaces.length > 0) {
        for (const p of dev.workspaces.slice(0, 8)) {
          const branch = p.gitBranch ? `, branch: ${p.gitBranch}` : '';
          const coding = p.allowCodingAgent ? ', coding_agent: allowed' : '';
          lines.push(`  - Project \`${p.label}\` (id: ${p.workspaceId}, tier: ${p.tier}${branch}${coding})`);
        }
      } else if (dev.attached && dev.capabilities.includes('read')) {
        lines.push('  - Projects: call `companion_project_list` to discover mounted local project folders.');
      }
    }
  }

  if (cloudMode) {
    lines.push('- Cloud Sandbox: online (hosted workspace with bash/python/node & Cloud Managed Browser).');
  }

  lines.push(
    '',
    '### Hybrid Routing & Fallback Rules',
    '1. Local repos/codebases: Requests referencing a mounted local project above, local git state, or local coding agents (`claude`/`codex`) MUST use `companion_project_*` / `companion_coding_*` tools on the online Local Companion.',
    '2. Portable work: Standalone scripts, data analysis, web research, or cloud-only files SHOULD run directly in Cloud Sandbox for speed without disturbing the desktop.',
    '3. Offline/paused fallback: If the Local Companion is offline, paused, or screen-locked:',
    '   - Portable tasks & public browsing -> seamlessly fall back to Cloud Sandbox / Cloud Browser and briefly note that it ran in Cloud Sandbox.',
    '   - Strictly local repo/code tasks -> NEVER guess or read the empty Cloud workspace as a substitute; clearly state the Mac is offline/locked and offer to wait or clone from GitHub into Cloud Sandbox.',
    '4. Guiding users to Settings (clickable links, never invent `x-apple.systempreferences:` or `file://` URLs):',
    '   - Authorize local folders / manage companion bridge or unattended lock-screen mode -> link to `xopc://open?kind=settings&id=capabilities%2Fdevices` (or A2UI `open_product` with `kind: "settings"`, `id: "capabilities/devices"`).',
    '   - Open OS System Settings directly on desktop (falls back to xopc System Settings on web): Full Disk Access -> `xopc://open?kind=settings&id=system%3AfullDisk`, Storage / disk cleanup -> `xopc://open?kind=settings&id=system%3Astorage`, general desktop permissions -> `xopc://open?kind=settings&id=system`.',
  );

  const text = lines.join('\n');
  return text.length > 2_600 ? `${text.slice(0, 2_550)}\n...(truncated)` : text;
}

export function getHybridCompanionContextVersion(
  runtime: EndpointToolRuntime | undefined,
  nowMs = Date.now(),
): string {
  const views = companionDesktops(runtime, nowMs);
  return JSON.stringify(
    views.map((v) => ({
      e: v.endpointId ?? '',
      d: v.deviceId,
      name: v.displayName,
      a: v.attached,
      p: v.paused,
      l: v.screenLocked,
      u: v.unattendedMode,
      c: v.chromeConnected,
      ca: v.codingAgents,
      pr: v.workspaces.map((p) => `${p.workspaceId}:${p.label}:${p.tier}:${p.gitBranch ?? ''}:${p.allowCodingAgent ? 1 : 0}`),
    })),
  );
}
