import { gatewaySession } from './gatewaySession';

interface XopcListSnapshot<T> {
  data: T;
  requestedAt: number;
}

const SNAPSHOT_AGE: number = 30 * 60 * 1000;
const SNAPSHOT_LIMIT: number = 8;

interface XopcListSnapshotsClearable {
  clear(): void;
  hasEntries(): boolean;
}

let snapshotsGeneration: number = 0;
const registeredSnapshots: XopcListSnapshotsClearable[] = [];

export function clearAllListSnapshots(): void {
  snapshotsGeneration++;
  for (const instance of registeredSnapshots) {
    instance.clear();
  }
}

export function hasAnyListSnapshots(): boolean {
  for (const instance of registeredSnapshots) {
    if (instance.hasEntries()) return true;
  }
  return false;
}

export function activeListScope(): string {
  const profile = gatewaySession.currentProfile();
  return profile?.gatewayId && profile.deviceId ? JSON.stringify([profile.gatewayId, profile.deviceId]) : '';
}

export class XopcListSnapshots<T> implements XopcListSnapshotsClearable {
  private entries: Map<string, XopcListSnapshot<T>> = new Map<string, XopcListSnapshot<T>>();
  private generation: number = snapshotsGeneration;

  constructor() {
    registeredSnapshots.push(this);
  }

  private syncGeneration(): void {
    if (this.generation !== snapshotsGeneration) {
      this.entries.clear();
      this.generation = snapshotsGeneration;
    }
  }

  clear(): void {
    this.entries.clear();
    this.generation = snapshotsGeneration;
  }

  hasEntries(): boolean {
    this.syncGeneration();
    return this.entries.size > 0;
  }

  read(scope: string, endpoint: string): T | undefined {
    this.syncGeneration();
    const key = scope + ':' + endpoint;
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.requestedAt > SNAPSHOT_AGE) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.data;
  }

  write(scope: string, endpoint: string, data: T, requestedAt: number): void {
    this.syncGeneration();
    if (!scope) return;
    const key = scope + ':' + endpoint;
    const old = this.entries.get(key);
    if (old && old.requestedAt > requestedAt) return;
    this.entries.delete(key);
    this.entries.set(key, { data, requestedAt });
    if (this.entries.size > SNAPSHOT_LIMIT) this.entries.delete(Array.from(this.entries.keys())[0]);
  }
}
