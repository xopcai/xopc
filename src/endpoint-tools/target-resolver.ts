import { isDeviceFolderTool, type TurnOrigin } from '@xopcai/endpoint-tools-protocol';

import { deviceFoldersFor } from './folder-connections.js';
import { deviceCapabilityAllowed, isManagedDeviceCapability } from './device-capability-grants.js';

import type { DeviceGrantService } from './grant-service.js';
import { deviceCapabilityTarget } from './capability-catalog.js';
import type { EndpointTaskTargetService } from './task-targets.js';
import { endpointToolRevision, type EndpointConnectionSnapshot, type EndpointRegistry } from './registry.js';
import type { EndpointWakeProvider, WakeableEndpointSummary } from './wake-provider.js';
import type { GatewayPrincipal } from '../gateway/security/gateway-principal.js';

function wakeableToSnapshot(summary: WakeableEndpointSummary): EndpointConnectionSnapshot {
  return {
    principalId: summary.principalId,
    endpointId: summary.endpointId,
    connectionId: `wakeable:${summary.endpointId}`,
    displayName: summary.displayName,
    kind: summary.kind,
    platform: summary.platform,
    appVersion: summary.appVersion,
    lifecycle: summary.lifecycle,
    availability: 'background',
    lastHeartbeatAt: 0,
    tools: summary.tools.map(descriptor => ({
      descriptor,
      revision: endpointToolRevision(descriptor),
    })),
    ...(summary.workspaceSummary ? { workspaceSummary: structuredClone(summary.workspaceSummary) } : {}),
  };
}

export class DeviceTargetResolver {
  private readonly snapshots = new Map<string, { target: ReturnType<EndpointTaskTargetService['get']>; resolved: ReturnType<EndpointTaskTargetService['resolve']> }>();

  private snapshot(conversationId: string) {
    if (!this.cacheSnapshot || !this.snapshots.has(conversationId)) this.snapshots.set(conversationId, {
      target: this.targets.get(conversationId), resolved: this.targets.resolve(conversationId),
    });
    return this.snapshots.get(conversationId)!;
  }

  constructor(
    private readonly registry: EndpointRegistry,
    private readonly targets: EndpointTaskTargetService,
    private readonly grants?: DeviceGrantService,
    private readonly actor?: GatewayPrincipal,
    private readonly cacheSnapshot = false,
    private readonly wakeProvider?: EndpointWakeProvider,
  ) {}

  private getEndpointOrWakeable(endpointId: string): EndpointConnectionSnapshot | undefined {
    const active = this.registry.get(endpointId);
    if (active) return active;
    const wakeable = this.wakeProvider?.getWakeable(endpointId);
    return wakeable ? wakeableToSnapshot(wakeable) : undefined;
  }

  candidates(conversationId: string, origin: TurnOrigin) {
    const source = origin.type === 'endpoint' ? this.getEndpointOrWakeable(origin.endpointId) : undefined;
    const binding = this.snapshot(conversationId).target;
    const defaultEndpointId = this.targets.getDefaultEndpoint(conversationId);
    const defaultEndpoint = defaultEndpointId ? this.getEndpointOrWakeable(defaultEndpointId) : undefined;
    const execution = binding ? this.snapshot(conversationId).resolved : (source ?? defaultEndpoint);
    if (binding?.capabilityTool) return execution ? [execution] : [];
    const authorized = (this.grants?.candidates(conversationId, origin, this.actor?.principalId) ?? []).map(grant => this.getEndpointOrWakeable(grant.targetEndpointId));
    const isAdmin = Boolean(this.actor && this.actor.kind !== 'device' && this.actor.scopes.includes('gateway.admin'));
    const discoverable = isAdmin
      ? [
          ...this.registry.list(),
          ...(this.wakeProvider?.listWakeable() ?? [])
            .filter(item => !this.registry.get(item.endpointId))
            .map(wakeableToSnapshot),
        ]
      : [];
    return [...new Map([source, execution, defaultEndpoint, ...authorized, ...discoverable].filter(endpoint => endpoint !== undefined)
      .map(endpoint => [endpoint.endpointId, endpoint])).values()];
  }

  resolve(conversationId: string, origin: TurnOrigin, endpointId: string, toolName: string) {
    const binding = this.snapshot(conversationId).target;
    const requested = this.getEndpointOrWakeable(endpointId);
    const originEndpoint = origin.type === 'endpoint' ? this.getEndpointOrWakeable(origin.endpointId) : undefined;
    const isOwner = Boolean(this.actor?.kind === 'owner' && this.actor.scopes.includes('gateway.admin'));
    const isLocationTool = /^(mobile|web|desktop)\.device\.get_location$/.test(toolName);
    const grant = binding?.capabilityTool ? undefined : this.grants?.find(conversationId, origin, endpointId, toolName, this.actor?.principalId);
    const crossDeviceOwnerLocation = Boolean(
      isOwner && !binding?.capabilityTool && requested && isLocationTool
      && originEndpoint?.principalId !== requested.principalId,
    );
    if (requested && isManagedDeviceCapability(requested, toolName)
      && (binding?.capabilityTool || originEndpoint?.principalId !== requested.principalId)
      && !(requested.kind === 'mobile' && grant)
      && !crossDeviceOwnerLocation
      && !deviceCapabilityAllowed(requested, toolName)) return undefined;
    if (binding?.capabilityTool) {
      const endpoint = this.snapshot(conversationId).resolved;
      const tool = this.registry.getTool(endpointId, toolName);
      return this.actor?.kind === 'owner' && this.actor.scopes.includes('gateway.admin')
        && this.actor.principalId === binding.actorPrincipalId && binding.capabilityTool === toolName
        && endpoint?.endpointId === endpointId && isManagedDeviceCapability(endpoint, toolName)
        && tool && (!tool.descriptor.requiresForeground || endpoint.availability === 'foreground')
        ? endpoint : undefined;
    }
    if (isDeviceFolderTool(toolName)) {
      const selection = this.snapshot(conversationId);
      const owner = this.actor?.kind === 'owner' && this.actor.scopes.includes('gateway.admin');
      const endpoint = selection.target ? selection.resolved : owner ? this.getEndpointOrWakeable(endpointId)
        : origin.type === 'endpoint' ? this.getEndpointOrWakeable(origin.endpointId) : undefined;
      return endpoint?.endpointId === endpointId
        && deviceFoldersFor(endpoint, this.actor, origin, this.registry).length ? endpoint : undefined;
    }
    if (grant) return this.getEndpointOrWakeable(grant.targetEndpointId);
    if (crossDeviceOwnerLocation) return requested;
    if (deviceCapabilityTarget(toolName) !== 'turn_origin' && binding) {
      const selected = binding.endpointId === endpointId ? this.snapshot(conversationId).resolved : undefined;
      if (this.actor && this.actor.kind !== 'device' && this.actor.scopes.includes('gateway.admin')) {
        if (selected) return selected;
        // Allow explicit multi-endpoint step routing to sandbox endpoints without releasing a pinned device.
        if (requested?.kind === 'sandbox') return requested;
        return undefined;
      }
      return selected && selected.principalId === originEndpoint?.principalId
        && (!this.actor || this.actor.deviceId === selected.principalId) ? selected : undefined;
    }
    if (deviceCapabilityTarget(toolName) !== 'turn_origin' && this.actor && this.actor.kind !== 'device' && this.actor.scopes.includes('gateway.admin')) {
      return requested;
    }
    const defaultEndpointId = this.targets.getDefaultEndpoint(conversationId);
    const targetId = deviceCapabilityTarget(toolName) === 'turn_origin'
      ? origin.type === 'endpoint' ? origin.endpointId : undefined
      : binding?.endpointId ?? (origin.type === 'endpoint' ? origin.endpointId : defaultEndpointId);
    return targetId === endpointId ? requested : undefined;
  }
}
