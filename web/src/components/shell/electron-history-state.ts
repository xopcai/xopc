export type ElectronHistorySnapshot = {
  entries: string[];
  index: number;
};

export type ElectronHistoryAction = 'POP' | 'PUSH' | 'REPLACE';

export type ElectronHistoryAvailability = {
  canGoBack: boolean;
  canGoForward: boolean;
};

export function advanceElectronHistory(
  snapshot: ElectronHistorySnapshot | undefined,
  locationKey: string,
  action: ElectronHistoryAction,
): ElectronHistorySnapshot {
  if (!snapshot) return { entries: [locationKey], index: 0 };
  if (snapshot.entries[snapshot.index] === locationKey) return snapshot;

  if (action === 'PUSH') {
    const entries = [...snapshot.entries.slice(0, snapshot.index + 1), locationKey];
    return { entries, index: entries.length - 1 };
  }

  if (action === 'REPLACE') {
    const entries = [...snapshot.entries];
    entries[snapshot.index] = locationKey;
    return { entries, index: snapshot.index };
  }

  const index = snapshot.entries.indexOf(locationKey);
  return index >= 0 ? { entries: snapshot.entries, index } : { entries: [locationKey], index: 0 };
}

export function getHistoryAvailabilityFromSnapshot(
  snapshot: ElectronHistorySnapshot | undefined,
): ElectronHistoryAvailability {
  if (!snapshot) return { canGoBack: false, canGoForward: false };
  return {
    canGoBack: snapshot.index > 0,
    canGoForward: snapshot.index < snapshot.entries.length - 1,
  };
}

let sharedHistorySnapshot: ElectronHistorySnapshot | undefined;
const historyListeners = new Set<() => void>();

export function getElectronHistorySnapshot(): ElectronHistorySnapshot | undefined {
  return sharedHistorySnapshot;
}

export function getElectronHistoryAvailability(): ElectronHistoryAvailability {
  return getHistoryAvailabilityFromSnapshot(sharedHistorySnapshot);
}

export function canNavigateElectronHistory(delta: -1 | 1): boolean {
  const { canGoBack, canGoForward } = getElectronHistoryAvailability();
  return delta < 0 ? canGoBack : canGoForward;
}

export function syncElectronHistoryLocation(
  locationKey: string,
  action: ElectronHistoryAction,
): ElectronHistorySnapshot {
  const next = advanceElectronHistory(sharedHistorySnapshot, locationKey, action);
  if (next !== sharedHistorySnapshot) {
    sharedHistorySnapshot = next;
    for (const listener of historyListeners) listener();
  }
  return next;
}

export function subscribeElectronHistory(listener: () => void): () => void {
  historyListeners.add(listener);
  return () => {
    historyListeners.delete(listener);
  };
}

export function resetElectronHistorySnapshotForTests(): void {
  sharedHistorySnapshot = undefined;
}
