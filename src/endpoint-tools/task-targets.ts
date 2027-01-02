import { randomUUID } from 'node:crypto';

import type { DeviceChatTool, MobileDeviceChatTool } from '@xopcai/endpoint-tools-protocol';

import type { EndpointConnectionSnapshot, EndpointRegistry } from './registry.js';
import type { WakeableEndpointSummary } from './wake-provider.js';

export interface EndpointExecutionTarget {
  conversationId: string;
  endpointId: string;
  principalId: string;
  connectionId: string;
  executionRef: string;
  selectedAt: number;
  expiresAt: number;
  transcriptId?: string;
  actorPrincipalId?: string;
  workspaceId?: string;
  workspaceLabel?: string;
  mobileTool?: MobileDeviceChatTool;
  capabilityTool?: DeviceChatTool;
}

interface TaskTargetStore {
  get(key: string): EndpointExecutionTarget | undefined;
  set(key: string, value: EndpointExecutionTarget): unknown;
  delete(key: string): boolean;
  entries(): Iterable<[string, EndpointExecutionTarget]>;
}

const DEFAULT_LEASE_SCOPE = '*';

/**
 * Execution targets support both an explicit pinned session target and multi-endpoint
 * per-step resolution with `(conversationId, endpointId)` resource leases (ADR 0004).
 */
export class EndpointTaskTargetService {
  private readonly resources = new Map<string, Map<string, Set<string>>>();
  private readonly defaultEndpoints = new Map<string, string>();
  private readonly listeners = new Set<(conversationId: string) => void>();

  constructor(
    private readonly registry: EndpointRegistry,
    private readonly transcriptId: (conversationId: string) => string | undefined = () => undefined,
    private readonly actorPrincipalId: (conversationId: string) => string | undefined = () => undefined,
    private readonly targets: TaskTargetStore = new Map<string, EndpointExecutionTarget>(),
    private readonly getWakeable: (endpointId: string) => WakeableEndpointSummary | undefined = () => undefined,
  ) {}

  onChange(listener: (conversationId: string) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  setDefaultEndpoint(conversationId: string, endpointId: string | undefined): void {
    const key = this.key(conversationId);
    if (!endpointId) {
      this.defaultEndpoints.delete(key);
      return;
    }
    this.defaultEndpoints.set(key, endpointId.trim());
  }

  getDefaultEndpoint(conversationId: string): string | undefined {
    return this.defaultEndpoints.get(this.key(conversationId));
  }

  select(
    conversationId: string,
    endpointId: string,
    now = Date.now(),
    actorPrincipalId?: string,
    capabilityTool?: DeviceChatTool,
    workspace?: { workspaceId?: string; workspaceLabel?: string },
  ): EndpointExecutionTarget {
    const key = this.key(conversationId);
    const liveEndpoint = this.registry.get(endpointId);
    const wakeableEndpoint = liveEndpoint ? undefined : this.getWakeable(endpointId);
    const resolvedPrincipalId = liveEndpoint?.principalId ?? wakeableEndpoint?.principalId;
    const resolvedConnectionId = liveEndpoint?.connectionId ?? (wakeableEndpoint ? 'wakeable' : undefined);
    if (!resolvedPrincipalId || !resolvedConnectionId) throw new Error('TARGET_OFFLINE');
    actorPrincipalId ??= this.actorPrincipalId(key);
    const workspaceId = workspace?.workspaceId?.trim() || undefined;
    const workspaceLabel = workspace?.workspaceLabel?.trim() || undefined;
    const current = this.get(key);
    if (
      current
      && current.endpointId === endpointId
      && current.principalId === resolvedPrincipalId
      && current.connectionId === resolvedConnectionId
      && current.actorPrincipalId === actorPrincipalId
      && current.capabilityTool === capabilityTool
      && current.workspaceId === workspaceId
      && current.workspaceLabel === workspaceLabel
      && current.expiresAt > now
    ) return current;
    this.assertReleased(key, current?.endpointId);
    if (!current) {
      const stored = [...this.targets.entries()];
      if (stored.length >= 2048) {
        for (const [id, target] of stored) {
          if (!this.hasActiveResources(id) && target.transcriptId && target.transcriptId !== this.transcriptId(id)) this.clear(id);
        }
        if ([...this.targets.entries()].length >= 2048) throw new Error('TARGET_CAPACITY_EXCEEDED');
      }
    }
    const target: EndpointExecutionTarget = {
      conversationId: key,
      endpointId,
      principalId: resolvedPrincipalId,
      connectionId: resolvedConnectionId,
      executionRef: randomUUID(),
      selectedAt: now,
      expiresAt: now + 30 * 60_000,
      transcriptId: this.transcriptId(key),
      actorPrincipalId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(workspaceLabel ? { workspaceLabel } : {}),
      ...(capabilityTool && { capabilityTool }),
    };
    this.targets.set(key, target);
    for (const listener of this.listeners) listener(key);
    return { ...target };
  }

  get(conversationId: string): EndpointExecutionTarget | undefined {
    const key = this.key(conversationId), target = this.targets.get(key);
    if (!target) return;
    if (target.transcriptId !== this.transcriptId(key)) {
      this.clear(key);
      return;
    }
    const { mobileTool, ...binding } = target;
    const capabilityTool = target.capabilityTool ?? mobileTool;
    return capabilityTool ? { ...binding, capabilityTool } : binding;
  }

  resolve(conversationId: string): EndpointConnectionSnapshot | undefined {
    const target = this.get(conversationId);
    if (!target || target.expiresAt <= Date.now()) return;
    if (target.actorPrincipalId && target.actorPrincipalId !== this.actorPrincipalId(conversationId)) return;
    const endpoint = this.registry.get(target.endpointId);
    if (!endpoint || endpoint.principalId !== target.principalId) return undefined;
    return endpoint.connectionId === target.connectionId || target.connectionId === 'wakeable' ? endpoint : undefined;
  }

  /**
   * Resolve an endpoint for a single pipeline step without mutating the session's pinned target.
   * Explicit endpoint overrides and pinned session targets fail closed if offline.
   */
  resolveForStep(conversationId: string, explicitEndpointId?: string): EndpointConnectionSnapshot | undefined {
    const key = this.key(conversationId);
    if (explicitEndpointId !== undefined) {
      return this.registry.get(explicitEndpointId.trim());
    }
    if (this.get(key)) {
      return this.resolve(key);
    }
    const defaultEndpointId = this.defaultEndpoints.get(key);
    return defaultEndpointId ? this.registry.get(defaultEndpointId) : undefined;
  }

  hold(conversationId: string, resourceId: string, endpointId?: string): () => void {
    const key = this.key(conversationId);
    const scope = endpointId?.trim() || this.targets.get(key)?.endpointId || DEFAULT_LEASE_SCOPE;
    const byEndpoint = this.resources.get(key) ?? new Map<string, Set<string>>();
    const resources = byEndpoint.get(scope) ?? new Set<string>();
    if (resources.has(resourceId)) throw new Error('TARGET_RESOURCE_ALREADY_HELD');
    resources.add(resourceId);
    byEndpoint.set(scope, resources);
    this.resources.set(key, byEndpoint);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      resources.delete(resourceId);
      if (!resources.size && byEndpoint.get(scope) === resources) {
        byEndpoint.delete(scope);
      }
      if (!byEndpoint.size && this.resources.get(key) === byEndpoint) {
        this.resources.delete(key);
      }
    };
  }

  hasActiveResources(conversationId: string, endpointId?: string): boolean {
    const key = this.key(conversationId);
    const byEndpoint = this.resources.get(key);
    if (!byEndpoint) return false;
    if (endpointId !== undefined) {
      return Boolean(byEndpoint.get(endpointId)?.size || byEndpoint.get(DEFAULT_LEASE_SCOPE)?.size);
    }
    for (const set of byEndpoint.values()) {
      if (set.size > 0) return true;
    }
    return false;
  }

  hasActiveResourcesForEndpoint(endpointId: string): boolean {
    const target = endpointId.trim();
    if (!target) return false;
    for (const byEndpoint of this.resources.values()) {
      if (byEndpoint.get(target)?.size || byEndpoint.get(DEFAULT_LEASE_SCOPE)?.size) {
        return true;
      }
    }
    return false;
  }

  private assertReleased(key: string, endpointId?: string): void {
    if (this.hasActiveResources(key, endpointId)) {
      throw new Error('TARGET_RESOURCE_BUSY: Close the active device resources before changing target');
    }
  }

  clear(conversationId: string): boolean {
    const key = this.key(conversationId);
    const current = this.targets.get(key);
    this.assertReleased(key, current?.endpointId);
    const removed = this.targets.delete(key);
    if (removed) for (const listener of this.listeners) listener(key);
    return removed;
  }

  private key(conversationId: string): string {
    const key = conversationId.trim();
    if (!key || key.length > 500) throw new Error('Invalid conversation identity');
    return key;
  }
}
