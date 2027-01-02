import {
  DESKTOP_CHROME_CONTROL_TOOL_NAME,
} from '@xopcai/browser-control-contract';
import type {
  DesktopCodingDriver,
  ExecutionCapability,
  ExecutionDevice,
  ExecutionDeviceLifecycle,
  ExecutionWorkspace,
} from '@xopcai/endpoint-tools-protocol';

import { getCloudCellCompanionHints } from '../gateway/cloud-cell/cloud-cell-companion-hint.js';
import type { EndpointToolRuntime } from './runtime.js';

export interface ExecutionRouteRequest {
  conversationId?: string;
  explicitDevice?: string;
  explicitWorkspace?: string;
  requiredCapability?: ExecutionCapability;
  requiredTool?: string;
  portable?: boolean;
  nowMs?: number;
}

export type ExecutionRouteErrorCode =
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_OFFLINE'
  | 'DEVICE_PAUSED'
  | 'DEVICE_SCREEN_LOCKED'
  | 'DEVICE_STANDBY'
  | 'WORKSPACE_NOT_FOUND'
  | 'AMBIGUOUS_TARGET'
  | 'CAPABILITY_UNSUPPORTED'
  | 'NO_DEVICE_AVAILABLE';

export interface ExecutionRouteCandidate {
  deviceId: string;
  endpointId?: string;
  displayName: string;
  kind: ExecutionDevice['kind'];
  lifecycle: ExecutionDeviceLifecycle;
  workspaceId?: string;
  workspaceLabel?: string;
}

export type ExecutionRouteResult =
  | {
      ok: true;
      tier: 1 | 2 | 3 | 4 | 5;
      device: ExecutionDevice;
      endpointId: string;
      workspaceId?: string;
      workspace?: ExecutionWorkspace;
    }
  | {
      ok: false;
      code: ExecutionRouteErrorCode;
      message: string;
      device?: ExecutionDevice;
      candidates?: ExecutionRouteCandidate[];
      wakeable?: boolean;
      offlineReason?: 'offline' | 'paused' | 'screen_locked' | 'standby';
    };

function normalizeCodingAgents(values: readonly string[] | undefined): DesktopCodingDriver[] {
  if (!values) return [];
  const out: DesktopCodingDriver[] = [];
  for (const v of values) {
    if ((v === 'claude' || v === 'codex') && !out.includes(v)) out.push(v);
  }
  return out;
}

function inferDesktopLifecycle(input: {
  attached: boolean;
  paused: boolean;
  screenLocked: boolean;
  unattendedMode: 'locked_block' | 'locked_projects_only';
}): ExecutionDeviceLifecycle {
  if (input.paused) return 'paused';
  if (input.screenLocked && input.unattendedMode === 'locked_block') return 'screen_locked';
  if (input.attached) return 'online';
  return 'standby';
}

function inferDesktopCapabilities(input: {
  hasProjectTools: boolean;
  hasCodingTools: boolean;
  chromeConnected: boolean;
  workspaces: readonly ExecutionWorkspace[];
}): ExecutionCapability[] {
  const caps = new Set<ExecutionCapability>();
  if (input.hasProjectTools || input.workspaces.length > 0) caps.add('read');
  if (input.workspaces.some((w) => w.tier === 'code_edit' || w.tier === 'dev_exec')) {
    caps.add('edit');
  }
  if (input.workspaces.some((w) => w.tier === 'dev_exec')) {
    caps.add('exec');
  }
  if (input.hasCodingTools || input.workspaces.some((w) => w.allowCodingAgent)) {
    caps.add('coding_agent');
    caps.add('worktree_delivery');
  }
  if (input.chromeConnected) caps.add('browser');
  return [...caps];
}

/**
 * Produces a single unified view of all execution devices (attached endpoints, wakeable sandboxes,
 * and standby Cloud Edge hints) using the canonical `ExecutionDevice` / `ExecutionWorkspace` schema.
 */
export function listExecutionDevices(
  runtime: Pick<EndpointToolRuntime, 'registry' | 'wakeProvider'> | undefined,
  nowMs = Date.now(),
): ExecutionDevice[] {
  const hints = getCloudCellCompanionHints(nowMs).filter((d) => d.kind === 'desktop');
  const attached = runtime?.registry.list() ?? [];
  const wakeable = runtime?.wakeProvider?.listWakeable() ?? [];

  const devices: ExecutionDevice[] = [];
  const seenEndpointIds = new Set<string>();
  const matchedHintIds = new Set<string>();

  for (const ep of attached) {
    seenEndpointIds.add(ep.endpointId);
    if (ep.kind === 'desktop') {
      const hint = hints.find(
        (h) => (h.principalId && h.principalId === ep.principalId) || h.deviceId === ep.principalId,
      );
      if (hint) matchedHintIds.add(hint.deviceId);
      const deviceId = hint?.deviceId ?? ep.principalId;
      const paused = hint?.paused ?? false;
      const screenLocked = hint?.screenLocked ?? false;
      const unattendedMode = hint?.unattendedMode ?? 'locked_block';
      const hasProjectTools = ep.tools.some((t) => t.descriptor.name === 'desktop.project.list_mounts');
      const hasCodingTools = ep.tools.some((t) => t.descriptor.name === 'desktop.coding.start');
      const hasChromeRelay = ep.tools.some((t) => t.descriptor.name === DESKTOP_CHROME_CONTROL_TOOL_NAME);
      const chromeConnected = hasChromeRelay || Boolean(hint?.chromeConnected);
      const workspaces: ExecutionWorkspace[] = (hint?.projects ?? []).map((p) => ({
        workspaceId: p.id,
        deviceId,
        label: p.label,
        tier: p.tier,
        allowCodingAgent: p.allowCodingAgent === true,
        isolateWorktree: p.isolateWorktree !== false,
        ...(p.gitBranch ? { gitBranch: p.gitBranch } : {}),
      }));
      devices.push({
        deviceId,
        endpointId: ep.endpointId,
        principalId: ep.principalId,
        kind: 'desktop',
        displayName: hint?.displayName ?? ep.displayName,
        platform: hint?.platform ?? ep.platform,
        lifecycle: inferDesktopLifecycle({ attached: true, paused, screenLocked, unattendedMode }),
        attached: true,
        paused,
        screenLocked,
        unattendedMode,
        chromeConnected,
        chromeTabsCount: hint?.chromeTabsCount ?? 0,
        codingAgents: normalizeCodingAgents(hint?.codingAgents),
        capabilities: inferDesktopCapabilities({ hasProjectTools, hasCodingTools, chromeConnected, workspaces }),
        workspaces,
      });
      continue;
    }

    const capabilities: ExecutionCapability[] = ep.kind === 'sandbox'
      ? ['read', 'edit', 'exec']
      : ep.kind === 'browser'
        ? ['browser']
        : [];
    const lifecycle: ExecutionDeviceLifecycle = ep.lifecycle === 'waking'
      ? 'waking'
      : ep.lifecycle === 'wakeable' || ep.lifecycle === 'hibernating'
        ? 'standby'
        : ep.lifecycle === 'offline'
          ? 'offline'
          : 'online';
    devices.push({
      deviceId: ep.principalId,
      endpointId: ep.endpointId,
      principalId: ep.principalId,
      kind: ep.kind,
      displayName: ep.displayName,
      platform: ep.platform,
      lifecycle,
      attached: true,
      paused: false,
      screenLocked: false,
      unattendedMode: 'locked_block',
      chromeConnected: ep.kind === 'browser',
      chromeTabsCount: 0,
      codingAgents: [],
      capabilities,
      workspaces: [],
    });
  }

  for (const w of wakeable) {
    if (seenEndpointIds.has(w.endpointId)) continue;
    devices.push({
      deviceId: w.principalId,
      endpointId: w.endpointId,
      principalId: w.principalId,
      kind: w.kind,
      displayName: w.displayName,
      platform: w.platform,
      lifecycle: w.lifecycle === 'waking' ? 'waking' : 'standby',
      attached: false,
      paused: false,
      screenLocked: false,
      unattendedMode: 'locked_block',
      chromeConnected: false,
      chromeTabsCount: 0,
      codingAgents: [],
      capabilities: w.kind === 'sandbox' ? ['read', 'edit', 'exec'] : [],
      workspaces: [],
    });
  }

  for (const hint of hints) {
    if (matchedHintIds.has(hint.deviceId)) continue;
    const workspaces: ExecutionWorkspace[] = hint.projects.map((p) => ({
      workspaceId: p.id,
      deviceId: hint.deviceId,
      label: p.label,
      tier: p.tier,
      allowCodingAgent: p.allowCodingAgent === true,
      isolateWorktree: p.isolateWorktree !== false,
      ...(p.gitBranch ? { gitBranch: p.gitBranch } : {}),
    }));
    const hasProjectTools = hint.capabilities.includes('desktop.workspace') || workspaces.length > 0;
    const hasCodingTools = hint.codingAgents.length > 0 || hint.capabilities.includes('desktop.coding');
    devices.push({
      deviceId: hint.deviceId,
      ...(hint.principalId ? { principalId: hint.principalId } : {}),
      kind: 'desktop',
      displayName: hint.displayName,
      platform: hint.platform,
      lifecycle: inferDesktopLifecycle({
        attached: false,
        paused: hint.paused,
        screenLocked: hint.screenLocked,
        unattendedMode: hint.unattendedMode,
      }),
      attached: false,
      paused: hint.paused,
      screenLocked: hint.screenLocked,
      unattendedMode: hint.unattendedMode,
      chromeConnected: hint.chromeConnected,
      chromeTabsCount: hint.chromeTabsCount,
      codingAgents: normalizeCodingAgents(hint.codingAgents),
      capabilities: inferDesktopCapabilities({
        hasProjectTools,
        hasCodingTools,
        chromeConnected: hint.chromeConnected,
        workspaces,
      }),
      workspaces,
    });
  }

  return devices;
}

function toCandidate(device: ExecutionDevice, workspace?: ExecutionWorkspace): ExecutionRouteCandidate {
  return {
    deviceId: device.deviceId,
    ...(device.endpointId ? { endpointId: device.endpointId } : {}),
    displayName: device.displayName,
    kind: device.kind,
    lifecycle: device.lifecycle,
    ...(workspace ? { workspaceId: workspace.workspaceId, workspaceLabel: workspace.label } : {}),
  };
}

function checkDeviceAvailability(
  runtime: Pick<EndpointToolRuntime, 'registry'>,
  device: ExecutionDevice,
  requiredTool?: string,
  requiredCapability?: ExecutionCapability,
): { ok: true; endpointId: string } | Extract<ExecutionRouteResult, { ok: false }> {
  if (device.lifecycle === 'paused') {
    return {
      ok: false,
      code: 'DEVICE_PAUSED',
      message: `Device "${device.displayName}" is currently paused (Kill Switch active).`,
      device,
      offlineReason: 'paused',
    };
  }
  if (device.lifecycle === 'screen_locked') {
    return {
      ok: false,
      code: 'DEVICE_SCREEN_LOCKED',
      message: `Device "${device.displayName}" is screen-locked and unattended access is disabled.`,
      device,
      offlineReason: 'screen_locked',
    };
  }
  if (device.lifecycle === 'standby' || device.lifecycle === 'waking') {
    return {
      ok: false,
      code: 'DEVICE_STANDBY',
      message: `Device "${device.displayName}" is currently in standby and needs to wake before execution.`,
      device,
      wakeable: true,
      offlineReason: 'standby',
    };
  }
  if (device.lifecycle === 'offline' || !device.attached || !device.endpointId) {
    return {
      ok: false,
      code: 'DEVICE_OFFLINE',
      message: `Device "${device.displayName}" is offline.`,
      device,
      offlineReason: 'offline',
    };
  }
  if (requiredTool) {
    const ep = runtime.registry.list().find((item) => item.endpointId === device.endpointId);
    const hasTool = Boolean(ep?.tools.some((t) => t.descriptor.name === requiredTool));
    if (!hasTool) {
      return {
        ok: false,
        code: 'CAPABILITY_UNSUPPORTED',
        message: `Device "${device.displayName}" does not support "${requiredTool}".`,
        device,
      };
    }
  }
  if (requiredCapability && device.kind === 'desktop' && device.capabilities.length > 0 && !device.capabilities.includes(requiredCapability)) {
    // Only reject if device explicitly advertised workspaces/capabilities that exclude it;
    // attached desktops without hint metadata still verify via live tool call.
    if (device.workspaces.length > 0 && requiredCapability === 'coding_agent') {
      return {
        ok: false,
        code: 'CAPABILITY_UNSUPPORTED',
        message: `Device "${device.displayName}" does not have capability "${requiredCapability}" enabled.`,
        device,
      };
    }
  }
  return { ok: true, endpointId: device.endpointId };
}

export function matchingWorkspaces<T extends { label: string }>(
  workspaces: readonly T[], ref: string, id: (item: T) => string,
): T[] {
  const key = ref.trim().toLowerCase();
  const exact = workspaces.filter(w => id(w).toLowerCase() === key);
  if (exact.length || /^[0-9a-f-]{36}$/.test(key)) return exact;
  return workspaces.filter(w => w.label.toLowerCase() === key);
}

function matchExplicitDevices(
  devices: readonly ExecutionDevice[],
  explicitDevice: string,
): ExecutionDevice[] {
  const q = explicitDevice.trim();
  if (!q) return [];
  // 1. Exact identifier match (never ambiguous)
  const exactId = devices.filter(
    (d) => d.deviceId === q || d.endpointId === q || d.principalId === q,
  );
  if (exactId.length > 0) return exactId;
  // 2. Exact case-insensitive displayName match (strict; never substring-guess!)
  const lower = q.toLowerCase();
  return devices.filter((d) => d.displayName.toLowerCase() === lower);
}

/**
 * Deterministic 5-tier execution target router (ADR 0005).
 *
 * Enforces hard safety invariants:
 * - Never silently substitutes another local device when an explicit or pinned device is unavailable.
 * - Fails with `AMBIGUOUS_TARGET` instead of guessing `desktops[0]` when multiple candidates match.
 * - Distinguishes wakeable `standby` from hard `offline`/`paused`/`screen_locked`.
 */
export function resolveExecutionTarget(
  runtime: Pick<EndpointToolRuntime, 'registry' | 'targets' | 'wakeProvider'>,
  request: ExecutionRouteRequest,
): ExecutionRouteResult {
  const nowMs = request.nowMs ?? Date.now();
  const devices = listExecutionDevices(runtime, nowMs);
  const desktopDevices = devices.filter((d) => d.kind === 'desktop');

  const sessionTarget = request.conversationId ? runtime.targets?.get(request.conversationId) : undefined;
  if (sessionTarget && sessionTarget.expiresAt <= nowMs && !request.explicitDevice) {
    return { ok: false, code: 'DEVICE_OFFLINE', message: 'Execution target expired. Select the target again.' };
  }
  const pin = sessionTarget && sessionTarget.expiresAt > nowMs ? sessionTarget : undefined;
  const selected = (device: ExecutionDevice, endpointId: string, tier: 1 | 2 | 4): ExecutionRouteResult => {
    const bound = pin && pin.principalId === device.principalId ? pin.workspaceId : undefined;
    const ref = bound || request.explicitWorkspace?.trim();
    const matches = !ref ? [] : bound ? device.workspaces.filter(w => w.workspaceId === bound)
      : matchingWorkspaces(device.workspaces, ref, w => w.workspaceId);
    if (matches.length > 1) {
      return { ok: false, code: 'AMBIGUOUS_TARGET', message: 'Select a unique workspace ID.',
        candidates: matches.map(w => toCandidate(device, w)) };
    }
    const workspace = matches[0];
    return { ok: true, tier, device, endpointId, workspace, workspaceId: bound ?? workspace?.workspaceId };
  };

  if (request.explicitDevice?.trim()) {
    const matched = matchExplicitDevices(devices, request.explicitDevice);
    if (matched.length === 0) {
      return {
        ok: false,
        code: 'DEVICE_NOT_FOUND',
        message: `Specified device "${request.explicitDevice.trim()}" was not found.`,
        candidates: desktopDevices.map((d) => toCandidate(d)),
        offlineReason: 'offline',
      };
    }
    if (matched.length > 1) {
      return {
        ok: false,
        code: 'AMBIGUOUS_TARGET',
        message: `Multiple devices match "${request.explicitDevice.trim()}". Select a specific device.`,
        candidates: matched.map((d) => toCandidate(d)),
      };
    }
    const device = matched[0]!;
    const avail = checkDeviceAvailability(runtime, device, request.requiredTool, request.requiredCapability);
    if (!avail.ok) return avail;
    return selected(device, avail.endpointId, 1);
  }

  if (sessionTarget && sessionTarget.expiresAt > nowMs) {
    const samePrincipal = devices.filter(d => d.principalId === sessionTarget.principalId);
    const pinnedDevice = samePrincipal.find(d => d.endpointId === sessionTarget.endpointId)
      ?? (samePrincipal.length === 1 ? samePrincipal[0] : undefined);
    if (!pinnedDevice) {
      return {
        ok: false,
        code: 'DEVICE_OFFLINE',
        message: `Pinned execution device (${sessionTarget.endpointId}) is currently offline. Unpin or reconnect it before continuing.`,
        offlineReason: 'offline',
      };
    }
    // If pinned to a sandbox but caller specifically requires a desktop tool, fail closed rather than silently picking a desktop.
    const avail = checkDeviceAvailability(runtime, pinnedDevice, request.requiredTool, request.requiredCapability);
    if (!avail.ok) return avail;
    return selected(pinnedDevice, avail.endpointId, 2);
  }

  // Tier 3: Unique workspace match across available devices
  if (request.explicitWorkspace?.trim()) {
    const wsMatches: Array<{ device: ExecutionDevice; workspace: ExecutionWorkspace }> = [];
    for (const dev of desktopDevices) {
      for (const workspace of matchingWorkspaces(dev.workspaces, request.explicitWorkspace, w => w.workspaceId)) {
        wsMatches.push({ device: dev, workspace });
      }
    }
    if (wsMatches.length === 1) {
      const { device, workspace } = wsMatches[0]!;
      const avail = checkDeviceAvailability(runtime, device, request.requiredTool, request.requiredCapability);
      if (!avail.ok) return avail;
      return { ok: true, tier: 3, device, endpointId: avail.endpointId, workspace, workspaceId: workspace.workspaceId };
    }
    if (wsMatches.length > 1) {
      return {
        ok: false,
        code: 'AMBIGUOUS_TARGET',
        message: `Workspace "${request.explicitWorkspace.trim()}" has multiple matches. Choose which device to use.`,
        candidates: wsMatches.map(({ device, workspace }) => toCandidate(device, workspace)),
      };
    }
  }

  // Tier 4: Sole eligible execution environment (no silent desktops[0] guessing when multiple exist)
  const eligibleOnlineDesktops = desktopDevices.filter((d) => {
    const avail = checkDeviceAvailability(runtime, d, request.requiredTool, request.requiredCapability);
    return avail.ok;
  });

  if (eligibleOnlineDesktops.length === 1) {
    const sole = eligibleOnlineDesktops[0]!;
    return selected(sole, sole.endpointId!, 4);
  }

  if (eligibleOnlineDesktops.length > 1) {
    return {
      ok: false,
      code: 'AMBIGUOUS_TARGET',
      message: `Multiple online desktop devices are available (${eligibleOnlineDesktops.map((d) => d.displayName).join(', ')}). Select a specific device or workspace.`,
      candidates: eligibleOnlineDesktops.map((d) => toCandidate(d)),
    };
  }

  // Tier 5: Cloud Sandbox default (ONLY for portable tasks)
  if (request.portable) {
    const sandboxes = devices.filter(d => d.kind === 'sandbox' && d.lifecycle === 'online' && d.endpointId);
    if (sandboxes.length > 1) return { ok: false, code: 'AMBIGUOUS_TARGET',
      message: 'Choose a sandbox.', candidates: sandboxes.map(d => toCandidate(d)) };
    const sandbox = sandboxes[0];
    if (sandbox && sandbox.endpointId) {
      return { ok: true, tier: 5, device: sandbox, endpointId: sandbox.endpointId };
    }
  }

  // Surface the most specific unavailable desktop state if one exists
  const paused = desktopDevices.find((d) => d.lifecycle === 'paused');
  if (paused) {
    return checkDeviceAvailability(runtime, paused) as Extract<ExecutionRouteResult, { ok: false }>;
  }
  const locked = desktopDevices.find((d) => d.lifecycle === 'screen_locked');
  if (locked) {
    return checkDeviceAvailability(runtime, locked) as Extract<ExecutionRouteResult, { ok: false }>;
  }
  const standby = desktopDevices.find((d) => d.lifecycle === 'standby' || d.lifecycle === 'waking');
  if (standby) {
    return checkDeviceAvailability(runtime, standby) as Extract<ExecutionRouteResult, { ok: false }>;
  }

  return {
    ok: false,
    code: 'NO_DEVICE_AVAILABLE',
    message: 'No eligible execution device is currently online.',
    offlineReason: 'offline',
  };
}


/** Resolve an endpoint family while retaining the caller's grant and tool checks. */
export function selectExecutionEndpoint(
  runtime: Pick<EndpointToolRuntime, 'registry' | 'targets' | 'wakeProvider'>,
  conversationId: string,
  candidates: readonly string[],
  explicit?: string,
): string | undefined {
  const pin = runtime.targets?.get(conversationId);
  if (!explicit && pin && pin.expiresAt <= Date.now()) throw new Error('EXECUTION_TARGET_EXPIRED');
  const id = explicit?.trim() || pin?.endpointId;
  if (id) {
    if (!candidates.includes(id)) throw new Error('EXECUTION_TARGET_UNAVAILABLE');
    if (!explicit && pin) {
      const current = runtime.registry.get(id) ?? runtime.wakeProvider?.getWakeable(id);
      if (current?.principalId !== pin.principalId) throw new Error('EXECUTION_TARGET_UNAVAILABLE');
    }
    return id;
  }
  const unique = [...new Set(candidates)];
  if (unique.length > 1) throw new Error('AMBIGUOUS_TARGET');
  return unique[0];
}
