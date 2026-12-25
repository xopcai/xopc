/**
 * Channel exec-approval gate — plugins register handlers; agent runtime invokes before risky tools.
 * Backed by a `globalThis[Symbol.for(...)]` map so standalone Electron extension bundles
 * share approval handlers with `out/server/gateway.js`.
 */

import type { Config } from '../config/schema.js';

export interface ExecApprovalRequestPayload {
  conversationId: string;
  channel: string;
  chatId: string;
  accountId?: string;
  toolName: string;
  summary: string;
  details?: Record<string, unknown>;
}

export interface ExecApprovalHandler {
  isEnabled(cfg: Config, params: { channel: string; accountId?: string }): boolean;
  requestApproval(cfg: Config, payload: ExecApprovalRequestPayload): Promise<boolean>;
}

const EXEC_APPROVAL_HANDLERS_KEY = Symbol.for('xopc.execApprovalRuntime');

function getHandlers(): Map<string, ExecApprovalHandler> {
  const g = globalThis as Record<symbol, unknown>;
  let map = g[EXEC_APPROVAL_HANDLERS_KEY] as Map<string, ExecApprovalHandler> | undefined;
  if (!map) {
    map = new Map<string, ExecApprovalHandler>();
    g[EXEC_APPROVAL_HANDLERS_KEY] = map;
  }
  return map;
}

export function registerChannelExecApprovalHandler(channelId: string, handler: ExecApprovalHandler): () => void {
  const handlers = getHandlers();
  handlers.set(channelId, handler);
  return () => handlers.delete(channelId);
}

export async function maybeRequestChannelExecApproval(params: {
  cfg: Config;
  payload: ExecApprovalRequestPayload;
}): Promise<{ required: boolean; approved: boolean; reason?: string }> {
  const handler = getHandlers().get(params.payload.channel);
  if (!handler) {
    return { required: false, approved: true };
  }
  if (!handler.isEnabled(params.cfg, { channel: params.payload.channel, accountId: params.payload.accountId })) {
    return { required: false, approved: true };
  }
  const approved = await handler.requestApproval(params.cfg, params.payload);
  return {
    required: true,
    approved,
    reason: approved ? undefined : 'Exec approval denied or timed out',
  };
}
