import crypto from 'node:crypto';

import { resolveGlobalSingleton } from '../utils/global-singleton.js';

type BootIdState = {
  bootId: string;
};

function state(): BootIdState {
  return resolveGlobalSingleton(Symbol.for('xopc.gatewayBootIdState'), () => ({
    bootId: crypto.randomUUID(),
  }));
}

/** Stable process/runtime generation ID used to detect leases owned by dead Gateway processes. */
export function getGatewayBootId(): string {
  return state().bootId;
}

/** Issue a fresh boot ID (called on in-process restart or in tests simulating restart). */
export function rotateGatewayBootId(next?: string): string {
  const id = next?.trim() || crypto.randomUUID();
  state().bootId = id;
  return id;
}
