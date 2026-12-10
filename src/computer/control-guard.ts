/**
 * Task Capability Envelope for xopc-HCU three-channel collaboration.
 * Allows controlled Programmatic (workspace file/data/browser/read-only) tools to cooperate
 * with active Semantic (AX) and Visual (GUI) desktop sessions while still blocking unauthorized
 * shell execution or raw internal driver bypasses.
 */
type ComputerControlEntry = {
  close: () => Promise<void>;
  takeoverEligible: boolean;
};

const owners = new Map<string, ComputerControlEntry>();
const listeners = new Set<(owner: string) => void>();

function notifyControlChanged(owner: string): void {
  for (const listener of listeners) {
    try { listener(owner); } catch { /* Ignore observer errors. */ }
  }
}

const CORE_LEASE_TOOLS = new Set(['computer_use', 'clarify', 'tool_manual']);
const HCU_COOPERATIVE_TOOLS = new Set([
  'read_file',
  'write_file',
  'edit_file',
  'list_dir',
  'find_files',
  'grep_search',
  'browser_use',
]);

export function enterComputerControl(
  owner: string,
  close: () => Promise<void>,
  options?: { takeoverEligible?: boolean },
): void {
  owners.set(owner, { close, takeoverEligible: options?.takeoverEligible ?? false });
  notifyControlChanged(owner);
}
export function leaveComputerControl(owner: string): void {
  if (owners.delete(owner)) notifyControlChanged(owner);
}
export function isComputerControlActive(owner: string): boolean {
  return owners.has(owner);
}
export function isComputerTakeoverEligible(owner: string): boolean {
  return owners.get(owner)?.takeoverEligible === true;
}
export function onComputerControlChanged(listener: (owner: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function isComputerLeaseTool(name: string, options?: { allowHybridEnvelope?: boolean }): boolean {
  if (CORE_LEASE_TOOLS.has(name)) return true;
  if (options?.allowHybridEnvelope !== false && HCU_COOPERATIVE_TOOLS.has(name)) return true;
  return false;
}

export async function stopComputerControl(owner: string): Promise<void> {
  await owners.get(owner)?.close();
}
