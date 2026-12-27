import crypto from 'node:crypto';

import {
  ENDPOINT_PROTOCOL_VERSION,
  canonicalJson,
  endpointDesktopExecutionAuthoritySchema,
  type EndpointDesktopExecutionAuthority,
  type EndpointAvailability,
  type EndpointHelloPayload,
  type EndpointKind,
  type EndpointLifecycle,
  type EndpointToolDescriptor,
  type EndpointWorkspaceSummary,
  type ServerEndpointMessage,
} from '@xopcai/endpoint-tools-protocol';
import { EndpointToolPolicy } from './policy.js';

export interface EndpointTransport {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RegisteredEndpointTool {
  descriptor: EndpointToolDescriptor;
  revision: string;
  provider?: { principalId: string; localId: string; name: string; summary: string; instructions?: string; digest: string; durableOperations?: 1; artifactInput?: string; gatewayFormInput?: 1; resourceId?: string };
}

export interface EndpointConnectionSnapshot {
  principalId: string;
  endpointId: string;
  connectionId: string;
  connectionInstanceId?: string;
  displayName: string;
  kind: EndpointKind;
  platform: string;
  appVersion: string;
  lifecycle: EndpointLifecycle;
  availability: EndpointAvailability;
  lastHeartbeatAt: number;
  tools: RegisteredEndpointTool[];
  workspaceSummary?: EndpointWorkspaceSummary;
  executionAuthority?: EndpointDesktopExecutionAuthority;
  terminalVersion?: 1;
  mobileMcpSetupCard?: true;
  backgroundToolsSupported?: true;
  localTransport?: true;
}

type EndpointConnection = EndpointConnectionSnapshot & {
  contextAvailability: EndpointAvailability;
  transport: EndpointTransport;
  turnToken: string;
  toolByName: Map<string, RegisteredEndpointTool>;
};

export interface EndpointRegistration {
  connection: EndpointConnectionSnapshot;
  turnToken: string;
}

export function endpointToolRevision(descriptor: EndpointToolDescriptor): string {
  return crypto.createHash('sha256').update(canonicalJson(descriptor)).digest('hex');
}

function snapshot(connection: EndpointConnection): EndpointConnectionSnapshot {
  return {
    principalId: connection.principalId,
    endpointId: connection.endpointId,
    connectionId: connection.connectionId,
    displayName: connection.displayName,
    kind: connection.kind,
    platform: connection.platform,
    appVersion: connection.appVersion,
    lifecycle: connection.lifecycle,
    availability: connection.availability,
    lastHeartbeatAt: connection.lastHeartbeatAt,
    tools: [...connection.toolByName.values()],
    ...(connection.workspaceSummary ? { workspaceSummary: structuredClone(connection.workspaceSummary) } : {}),
    ...(connection.executionAuthority ? { executionAuthority: { ...connection.executionAuthority } } : {}),
    ...(connection.terminalVersion ? { terminalVersion: connection.terminalVersion } : {}),
    ...(connection.mobileMcpSetupCard ? { mobileMcpSetupCard: true as const } : {}),
    ...(connection.backgroundToolsSupported ? { backgroundToolsSupported: true as const } : {}),
    ...(connection.localTransport ? { localTransport: true as const } : {}),
  };
}

export class EndpointRegistry {
  private readonly connectionByEndpointId = new Map<string, EndpointConnection>();
  private readonly changeListeners = new Set<(endpointId: string, reason?: 'connection' | 'authorization' | 'catalog') => void>();
  private readonly availabilityListeners = new Set<(endpointId: string, availability: EndpointAvailability) => void>();

  onChange(listener: (endpointId: string, reason?: 'connection' | 'authorization' | 'catalog') => void): () => void {
    this.changeListeners.add(listener);
    return () => { this.changeListeners.delete(listener); };
  }

  onAvailabilityChange(listener: (endpointId: string, availability: EndpointAvailability) => void): () => void {
    this.availabilityListeners.add(listener);
    return () => { this.availabilityListeners.delete(listener); };
  }

  private readonly principalRevocationListeners = new Map<string, Set<() => void>>();

  onPrincipalRevoked(principalId: string, listener: () => void): () => void {
    const listeners = this.principalRevocationListeners.get(principalId) ?? new Set<() => void>();
    listeners.add(listener);
    this.principalRevocationListeners.set(principalId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.principalRevocationListeners.delete(principalId);
    };
  }

  revokePrincipal(principalId: string): void {
    for (const listener of [...(this.principalRevocationListeners.get(principalId) ?? [])]) listener();
  }

  constructor(private readonly policy = new EndpointToolPolicy()) {}

  register(
    hello: EndpointHelloPayload,
    connectionId: string,
    transport: EndpointTransport,
    now = Date.now(),
    executionAuthority?: EndpointDesktopExecutionAuthority,
    mobileMcpSetupCard = false,
    backgroundToolsSupported = false,
    localTransport = false,
  ): EndpointRegistration {
    const authority = executionAuthority ? endpointDesktopExecutionAuthoritySchema.parse(executionAuthority) : undefined;
    if (authority && (hello.kind !== 'desktop' || hello.principalId !== authority.deviceId
      || hello.connectionInstanceId !== authority.connectionInstanceId || hello.execution?.grantId !== authority.grantId
      || hello.execution.authorizationRevision !== authority.authorizationRevision || hello.execution.expiresAt !== authority.expiresAt
      || hello.deviceFrames?.authorizationRevision !== authority.authorizationRevision || authority.expiresAt <= now)) throw new Error('DESKTOP_EXECUTION_AUTHORITY_INVALID');
    const toolByName = new Map<string, RegisteredEndpointTool>();
    for (const descriptor of hello.tools) {
      this.policy.validateDescriptor(hello.kind, descriptor);
      if (toolByName.has(descriptor.name)) {
        throw new Error(`Endpoint catalog contains duplicate tool: ${descriptor.name}`);
      }
      toolByName.set(descriptor.name, {
        descriptor,
        revision: endpointToolRevision(descriptor),
      });
    }

    const previous = this.connectionByEndpointId.get(hello.endpointId);
    if (previous && previous.principalId !== hello.principalId) {
      throw new Error('Endpoint instance belongs to another principal');
    }
    if (previous) previous.transport.close(4001, 'Endpoint connected elsewhere');

    const connection: EndpointConnection = {
      principalId: hello.principalId,
      endpointId: hello.endpointId,
      connectionId,
      connectionInstanceId: hello.connectionInstanceId,
      displayName: hello.displayName,
      kind: hello.kind,
      platform: hello.platform,
      appVersion: hello.appVersion,
      lifecycle: 'online',
      availability: hello.availability,
      contextAvailability: hello.kind === 'browser' || hello.kind === 'desktop' ? 'background' : hello.availability,
      lastHeartbeatAt: now,
      tools: [],
      transport,
      turnToken: crypto.randomBytes(32).toString('base64url'),
      toolByName,
      ...(hello.workspaceSummary ? { workspaceSummary: structuredClone(hello.workspaceSummary) } : {}),
      ...(authority ? { executionAuthority: authority } : {}),
      ...(hello.terminal && authority ? { terminalVersion: 1 as const } : {}),
      ...(hello.kind === 'mobile' && mobileMcpSetupCard ? { mobileMcpSetupCard: true as const } : {}),
      ...(hello.kind === 'mobile' && backgroundToolsSupported ? { backgroundToolsSupported: true as const } : {}),
      ...(localTransport ? { localTransport: true as const } : {}),
    };
    this.connectionByEndpointId.set(connection.endpointId, connection);
    for (const listener of this.changeListeners) listener(connection.endpointId);
    for (const listener of this.availabilityListeners) listener(connection.endpointId, connection.availability);
    return { connection: snapshot(connection), turnToken: connection.turnToken };
  }

  remove(endpointId: string, connectionId: string): boolean {
    const connection = this.connectionByEndpointId.get(endpointId);
    if (!connection || connection.connectionId !== connectionId) return false;
    this.connectionByEndpointId.delete(endpointId);
    for (const listener of this.changeListeners) listener(endpointId);
    return true;
  }

  heartbeat(
    endpointId: string,
    connectionId: string,
    availability: EndpointAvailability,
    now = Date.now(),
    contextAvailability?: EndpointAvailability,
  ): void {
    const connection = this.requireConnection(endpointId, connectionId);
    const previous = connection.availability;
    connection.availability = availability;
    // A live browser worker or visible desktop window need not have an active viewer.
    connection.contextAvailability = connection.kind === 'browser' || connection.kind === 'desktop'
      ? contextAvailability ?? 'background' : availability;
    connection.lastHeartbeatAt = now;
    if (previous !== availability) {
      for (const listener of this.availabilityListeners) listener(endpointId, availability);
    }
  }

  contextPresence(endpointId: string, connectionId: string) {
    const connection = this.connectionByEndpointId.get(endpointId);
    if (!connection || connection.connectionId !== connectionId) return undefined;
    const availability = connection.kind !== 'browser' && connection.availability === 'background'
      ? 'background' : connection.contextAvailability;
    return { availability, lastHeartbeatAt: connection.lastHeartbeatAt };
  }

  updateWorkspaceSummary(
    endpointId: string,
    connectionId: string,
    workspaceSummary: EndpointWorkspaceSummary,
  ): void {
    const connection = this.requireConnection(endpointId, connectionId);
    connection.workspaceSummary = structuredClone(workspaceSummary);
    for (const listener of this.changeListeners) listener(endpointId, 'catalog');
  }

  get(endpointId: string): EndpointConnectionSnapshot | undefined {
    const connection = this.connectionByEndpointId.get(endpointId);
    return connection ? snapshot(connection) : undefined;
  }

  isCurrentConnection(endpointId: string, connectionId: string): boolean {
    return this.connectionByEndpointId.get(endpointId)?.connectionId === connectionId;
  }

  list(): EndpointConnectionSnapshot[] {
    return [...this.connectionByEndpointId.values()].map(snapshot);
  }

  getTool(endpointId: string, toolName: string): RegisteredEndpointTool | undefined {
    return this.connectionByEndpointId.get(endpointId)?.toolByName.get(toolName);
  }

  replaceProviderTools(endpointId: string, connectionId: string, tools: readonly RegisteredEndpointTool[]): void {
    const connection = this.requireConnection(endpointId, connectionId);
    const next = new Map([...connection.toolByName].filter(([, tool]) => !tool.provider));
    for (const tool of tools) {
      if (!tool.provider || tool.provider.principalId !== connection.principalId || next.has(tool.descriptor.name)) {
        throw new Error('Provider tool identity conflicts with this endpoint');
      }
      next.set(tool.descriptor.name, tool);
    }
    const invalidated = [...connection.toolByName].some(([name, tool]) => {
      const replacement = next.get(name);
      return replacement?.revision !== tool.revision || replacement?.provider?.digest !== tool.provider?.digest;
    });
    connection.toolByName = next;
    for (const listener of this.changeListeners) listener(endpointId, invalidated ? 'authorization' : 'catalog');
  }

  verifyTurnClaim(endpointId: string, turnToken: string): boolean {
    const connection = this.connectionByEndpointId.get(endpointId);
    if (!connection || connection.transport.readyState !== 1) return false;
    const expected = Buffer.from(connection.turnToken);
    const actual = Buffer.from(turnToken);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }

  /**
   * Produces a per-connection HMAC-SHA256 signature bound to the endpoint's secret `turnToken`
   * (never exposed to the LLM) so remote mobile/web command approvals cannot be forged by tool args.
   */
  signRemoteApproval(
    endpointId: string,
    payload: { approvalId: string; argsHash: string; approvedAt: number },
  ): string | undefined {
    const connection = this.connectionByEndpointId.get(endpointId);
    if (!connection || connection.transport.readyState !== 1) return undefined;
    return crypto
      .createHmac('sha256', connection.turnToken)
      .update(`remote-approval:v1:${payload.approvalId}:${payload.argsHash}:${payload.approvedAt}`)
      .digest('hex');
  }

  send(endpointId: string, type: ServerEndpointMessage['type'], payload: unknown): void {
    const connection = this.connectionByEndpointId.get(endpointId);
    if (!connection || connection.transport.readyState !== 1) {
      throw new Error(`Endpoint is offline: ${endpointId}`);
    }
    const message = {
      protocolVersion: ENDPOINT_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      type,
      sentAt: Date.now(),
      payload,
    } as ServerEndpointMessage;
    connection.transport.send(JSON.stringify(message));
  }

  disconnect(endpointId: string, code = 4003, reason = 'Endpoint disconnected'): boolean {
    const connection = this.connectionByEndpointId.get(endpointId);
    if (!connection) return false;
    // Explicit revocation must interrupt consumers before the socket closes.
    for (const listener of this.changeListeners) listener(endpointId, 'authorization');
    connection.transport.close(code, reason);
    return true;
  }

  closeAll(code = 1001, reason = 'Gateway stopping'): void {
    for (const connection of this.connectionByEndpointId.values()) {
      connection.transport.close(code, reason);
    }
    this.connectionByEndpointId.clear();
  }

  private requireConnection(endpointId: string, connectionId: string): EndpointConnection {
    const connection = this.connectionByEndpointId.get(endpointId);
    if (!connection || connection.connectionId !== connectionId) {
      throw new Error('Endpoint connection is no longer active');
    }
    return connection;
  }
}
