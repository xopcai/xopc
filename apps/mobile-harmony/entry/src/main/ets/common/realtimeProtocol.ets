import { DEVICE_BASE_DATA_TOOL_CATALOG_JSON, DEVICE_DATA_TOOL_CATALOG_JSON, DEVICE_TOOL_CATALOG_JSON, DEVICE_STATE_TOOL_CATALOG_JSON } from './deviceToolCatalog';
import type { XopcEndpointHello, XopcSubscription } from '../model/realtime';

export const XOPC_REALTIME_PROTOCOL_VERSION: number = 2;

export type NetworkStatus = 'unknown' | 'offline' | 'online';
export type TransportPhase = 'available' | 'offline' | 'connecting' | 'backoff' | 'connected' | 'blocked';
export type ConnectingStage = 'preparing' | 'opening' | 'synchronizing';
export type SubscriptionSyncState = 'empty' | 'cached' | 'synchronizing' | 'live';
export type WakeupReason = 'application-active' | 'application-active-probe' | 'application-active-long'
  | 'network-changed' | 'retry-requested' | 'credentials-changed';
export type BlockedReason = 'authentication' | 'unsupported' | 'configuration' | 'permission';
export type RouteKind = 'loopback' | 'lan' | 'remote';

export const BACKOFF_RESET_AFTER_MS: number = 30000;
export const LONG_BACKGROUND_AFTER_MS: number = 30000;
export const SILENT_SOCKET_CHECK_AFTER_MS: number = 500;
export const SILENT_SOCKET_RECHECK_EVERY_MS: number = 1000;
export const REMOTE_SILENT_SOCKET_AFTER_MS: number = 2500;
const FOREGROUND_RETRY_MAX_MS: number = 15000;

export interface XopcTransportState {
  phase: TransportPhase;
  stage?: ConnectingStage;
  generation: number;
  networkStatus: NetworkStatus;
  attempt: number;
  retryAtMs?: number;
  blockedReason?: BlockedReason;
  lastError?: string;
  recovering?: boolean;
}

export interface XopcSubscriptionState {
  topic: string;
  syncState: SubscriptionSyncState;
  afterSeq: number;
  ownerGen: number;
  hasData: boolean;
  error?: string;
}

export function computeRetryDelayMs(failureCount: number, established: boolean, random: number = Math.random(), foreground: boolean = false): number {
  const rand = Number.isFinite(random) ? Math.min(1, Math.max(0, random)) : 0;
  const count = Number.isFinite(failureCount) && failureCount > 0 ? Math.floor(failureCount) : 0;
  if (established && count === 0) {
    return Math.round(250 * (0.5 + rand * 0.5));
  }
  const exponent = Math.min(30, count + 1);
  const ceiling = Math.min(foreground ? FOREGROUND_RETRY_MAX_MS : 300000, 1000 * Math.pow(2, exponent));
  return Math.round(ceiling / 2 + (ceiling / 2) * rand);
}

export function extractOriginHost(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  const schemeIndex = trimmed.indexOf('://');
  let rest = schemeIndex >= 0 ? trimmed.slice(schemeIndex + 3) : trimmed;
  const slashIndex = rest.indexOf('/');
  if (slashIndex >= 0) rest = rest.slice(0, slashIndex);
  const queryIndex = rest.indexOf('?');
  if (queryIndex >= 0) rest = rest.slice(0, queryIndex);
  const hashIndex = rest.indexOf('#');
  if (hashIndex >= 0) rest = rest.slice(0, hashIndex);
  const atIndex = rest.lastIndexOf('@');
  if (atIndex >= 0) rest = rest.slice(atIndex + 1);
  if (rest.startsWith('[')) {
    const closeBracket = rest.indexOf(']');
    if (closeBracket >= 0) return rest.slice(1, closeBracket).toLowerCase();
  }
  const firstColon = rest.indexOf(':');
  const lastColon = rest.lastIndexOf(':');
  if (firstColon >= 0 && firstColon === lastColon) {
    return rest.slice(0, firstColon).toLowerCase();
  }
  return rest.toLowerCase();
}

function parseIPv4Octets(host: string): number[] | undefined {
  const parts = host.split('.');
  if (parts.length !== 4) return undefined;
  const octets: number[] = [];
  for (let index = 0; index < 4; index++) {
    const part = parts[index];
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const value = Number.parseInt(part, 10);
    if (value < 0 || value > 255) return undefined;
    octets.push(value);
  }
  return octets;
}

export function isLoopbackOrigin(url: string, isP2pProxy: boolean = false): boolean {
  if (isP2pProxy) return false;
  const host = extractOriginHost(url);
  if (!host) return false;
  if (host === 'localhost' || (host.endsWith('.localhost') && host.length > '.localhost'.length)) {
    return true;
  }
  if (host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  const octets = parseIPv4Octets(host);
  return octets !== undefined && octets[0] === 127;
}

export function classifyRouteKind(url: string, isP2pProxy: boolean = false): RouteKind {
  if (isP2pProxy) return 'remote';
  const host = extractOriginHost(url);
  if (!host) return 'remote';
  if (isLoopbackOrigin(url)) return 'loopback';
  if (host.endsWith('.local')) return 'lan';
  const octets = parseIPv4Octets(host);
  if (octets) {
    const first = octets[0];
    const second = octets[1];
    if (
      first === 10
      || (first === 172 && second >= 16 && second <= 31)
      || (first === 192 && second === 168)
      || (first === 169 && second === 254)
      || (first === 100 && second >= 64 && second <= 127)
    ) {
      return 'lan';
    }
    return 'remote';
  }
  const colonIndex = host.indexOf(':');
  if (colonIndex > 0) {
    const firstGroup = host.slice(0, colonIndex);
    if (/^[0-9a-f]{1,4}$/.test(firstGroup)) {
      const firstWord = Number.parseInt(firstGroup, 16);
      if ((firstWord & 0xffc0) === 0xfe80 || (firstWord & 0xfe00) === 0xfc00) {
        return 'lan';
      }
    }
  }
  return 'remote';
}

export function resolveNetworkStatus(raw: NetworkStatus, isLoopback: boolean): NetworkStatus {
  if (raw === 'offline' && isLoopback) return 'unknown';
  return raw;
}

export function probeTimeoutMs(
  reason: WakeupReason,
  routeKind: RouteKind = 'remote',
  networkStatus: NetworkStatus = 'unknown',
  isP2pLink: boolean = false
): number {
  if (reason === 'application-active-long') return routeKind === 'remote' ? 3000 : 1500;
  if (reason === 'application-active') return 15000;
  if (reason === 'application-active-probe') {
    return isP2pLink || routeKind === 'loopback' || routeKind === 'lan' ? 3000 : 15000;
  }
  if (reason === 'network-changed') {
    return networkStatus === 'offline' || isP2pLink || routeKind === 'loopback' || routeKind === 'lan' ? 3000 : 15000;
  }
  return 3000;
}

export function shouldTolerateProbeMiss(reason: WakeupReason): boolean {
  return reason === 'application-active';
}

// Descriptors are generated in the Gateway canonical order.
export function endpointProof(hello: XopcEndpointHello): string {
  const catalog: string = JSON.stringify(hello.tools);
  const supported: string[] = ['[]', DEVICE_STATE_TOOL_CATALOG_JSON, DEVICE_TOOL_CATALOG_JSON, DEVICE_BASE_DATA_TOOL_CATALOG_JSON, DEVICE_DATA_TOOL_CATALOG_JSON];
  if (!supported.includes(catalog)) throw new Error('UNSUPPORTED_ENDPOINT_TOOLS');
  return '{"appVersion":' + JSON.stringify(hello.appVersion)
    + ',"availability":' + JSON.stringify(hello.availability)
    + ',"connectionInstanceId":' + JSON.stringify(hello.connectionInstanceId)
    + ',"displayName":' + JSON.stringify(hello.displayName)
    + ',"endpointId":' + JSON.stringify(hello.endpointId)
    + ',"kind":' + JSON.stringify(hello.kind)
    + ',"nonce":' + JSON.stringify(hello.nonce)
    + ',"platform":' + JSON.stringify(hello.platform)
    + ',"principalId":' + JSON.stringify(hello.principalId)
    + ',"signedAt":' + JSON.stringify(hello.signedAt) + ',"tools":' + catalog + '}';
}

interface XopcCursorEntry {
  afterSeq: number;
  syncState: SubscriptionSyncState;
  ownerGen: number;
  hasData: boolean;
  error?: string;
}

export class XopcCursors {
  private entries: Map<string, XopcCursorEntry> = new Map<string, XopcCursorEntry>();
  private nextOwnerGen: number = 0;

  add(topic: string, afterSeq: number = 0): number {
    const existing = this.entries.get(topic);
    if (existing) return existing.ownerGen;
    const ownerGen = ++this.nextOwnerGen;
    const initialSeq = Number.isSafeInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0;
    const entry: XopcCursorEntry = {
      afterSeq: initialSeq,
      syncState: 'synchronizing',
      ownerGen,
      hasData: false,
      error: undefined
    };
    this.entries.set(topic, entry);
    return ownerGen;
  }

  remove(topic: string): void {
    this.entries.delete(topic);
  }

  clear(): void {
    this.entries.clear();
  }

  has(topic: string): boolean {
    return this.entries.has(topic);
  }

  ownerOf(topic: string): number | undefined {
    const entry = this.entries.get(topic);
    return entry ? entry.ownerGen : undefined;
  }

  seqOf(topic: string): number | undefined {
    const entry = this.entries.get(topic);
    return entry ? entry.afterSeq : undefined;
  }

  stateOf(topic: string): XopcSubscriptionState | undefined {
    const entry = this.entries.get(topic);
    if (!entry) return undefined;
    return {
      topic,
      syncState: entry.syncState,
      afterSeq: entry.afterSeq,
      ownerGen: entry.ownerGen,
      hasData: entry.hasData,
      error: entry.error
    };
  }

  markSynchronizing(topic: string, ownerGen?: number): boolean {
    const entry = this.entries.get(topic);
    if (!entry) return false;
    if (ownerGen !== undefined && entry.ownerGen !== ownerGen) return false;
    entry.syncState = 'synchronizing';
    entry.error = undefined;
    return true;
  }

  markAllSynchronizing(): XopcSubscriptionState[] {
    const updated: XopcSubscriptionState[] = [];
    this.entries.forEach((entry: XopcCursorEntry, topic: string): void => {
      entry.syncState = 'synchronizing';
      entry.error = undefined;
      updated.push({
        topic,
        syncState: entry.syncState,
        afterSeq: entry.afterSeq,
        ownerGen: entry.ownerGen,
        hasData: entry.hasData,
        error: entry.error
      });
    });
    return updated;
  }

  synchronizingTopics(): string[] {
    const topics: string[] = [];
    this.entries.forEach((entry: XopcCursorEntry, topic: string): void => {
      if (entry.syncState === 'synchronizing') topics.push(topic);
    });
    return topics;
  }

  rebase(topic: string, seq: number, ownerGen?: number): boolean {
    const entry = this.entries.get(topic);
    if (!entry) return false;
    if (ownerGen !== undefined && entry.ownerGen !== ownerGen) return false;
    if (!Number.isSafeInteger(seq) || seq < 0) return false;
    entry.afterSeq = seq;
    entry.syncState = 'live';
    entry.error = undefined;
    return true;
  }

  rebaseForGap(topic: string, seq: number, ownerGen?: number, syncState: SubscriptionSyncState = 'live'): boolean {
    const entry = this.entries.get(topic);
    if (!entry) return false;
    if (ownerGen !== undefined && entry.ownerGen !== ownerGen) return false;
    if (!Number.isSafeInteger(seq) || seq < 0) return false;
    entry.afterSeq = seq;
    entry.syncState = syncState;
    entry.error = undefined;
    return true;
  }

  markSyncError(topic: string, error: string, hasData?: boolean, ownerGen?: number): boolean {
    const entry = this.entries.get(topic);
    if (!entry) return false;
    if (ownerGen !== undefined && entry.ownerGen !== ownerGen) return false;
    if (hasData !== undefined) entry.hasData = hasData;
    entry.syncState = entry.hasData ? 'cached' : 'empty';
    entry.error = error;
    return true;
  }

  canAccept(topic: string, seq: number, ownerGen?: number): boolean {
    const entry = this.entries.get(topic);
    if (!entry) return false;
    if (ownerGen !== undefined && entry.ownerGen !== ownerGen) return false;
    if (!Number.isSafeInteger(seq) || seq <= entry.afterSeq) return false;
    return true;
  }

  commit(topic: string, seq: number, ownerGen?: number): boolean {
    if (!this.canAccept(topic, seq, ownerGen)) return false;
    const entry = this.entries.get(topic);
    if (!entry) return false;
    entry.afterSeq = seq;
    entry.hasData = true;
    return true;
  }

  accept(topic: string, seq: number, ownerGen?: number): boolean {
    return this.commit(topic, seq, ownerGen);
  }

  snapshot(): XopcSubscription[] {
    const subscriptions: XopcSubscription[] = [];
    this.entries.forEach((entry: XopcCursorEntry, topic: string): void => {
      subscriptions.push({ topic, afterSeq: entry.afterSeq, view: topic.startsWith('run:') ? 'compact' : undefined });
    });
    return subscriptions;
  }

  snapshotStates(): XopcSubscriptionState[] {
    const states: XopcSubscriptionState[] = [];
    this.entries.forEach((entry: XopcCursorEntry, topic: string): void => {
      states.push({
        topic,
        syncState: entry.syncState,
        afterSeq: entry.afterSeq,
        ownerGen: entry.ownerGen,
        hasData: entry.hasData,
        error: entry.error
      });
    });
    return states;
  }
}
