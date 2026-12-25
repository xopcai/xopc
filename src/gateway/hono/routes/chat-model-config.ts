import type { Context } from 'hono';

import { withModelConfigLock } from '../../../session/model-config-lock.js';
import { canSetSessionFullAccess, getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export async function patchChatModelConfig(
  c: Context,
  service: AuthenticatedRouteDeps['service'],
  conversationId: string,
  body: Record<string, unknown>,
) {
  return withModelConfigLock(conversationId, async () => {
    if (body.approvalTier === 'full' && !canSetSessionFullAccess(c)) {
      return c.json({ ok: false, error: 'This connection cannot select Full access' }, 403);
    }
    const changesModel = body.model !== undefined || body.thinkingLevel !== undefined;
    if (changesModel) {
      if (body.thinkingLevel !== undefined && typeof body.thinkingLevel !== 'string') {
        return c.json({ ok: false, error: 'Invalid thinking level' }, 400);
      }
      if (body.configVersion !== undefined && (!Number.isSafeInteger(body.configVersion) || Number(body.configVersion) < 0)) {
        return c.json({ ok: false, error: 'Invalid configuration version' }, 400);
      }
      if (body.model !== undefined && (typeof body.model !== 'string' || !body.model.trim())) {
        return c.json({ ok: false, error: 'Select a specific model' }, 400);
      }
    }
    if (body.serviceTier !== undefined && body.serviceTier !== null && typeof body.serviceTier !== 'string') {
      return c.json({ ok: false, error: 'Invalid service tier' }, 400);
    }
    const patch = { ...body, ...(changesModel ? { fixedModel: true } : {}) };
    const result = body.approvalTier === undefined
      ? await service.sessions.patchAgentConfig(conversationId, patch)
      : await service.sessions.patchAgentConfig(conversationId, patch, {
        updateDefaultTier: hasGatewayScope(getGatewayPrincipal(c).scopes, 'gateway.admin'),
      });
    if (!result.ok) return c.json({ ok: false, error: result.error, code: result.code }, result.code === 'CONFIG_CHANGED' ? 409 : 400);
    if (body.approvalTier !== undefined || body.interactionMode !== undefined) {
      service.emit?.('session.interaction_policy.updated', { conversationId });
    }
    return c.json({ ok: true, payload: await service.sessions.getAgentConfig(conversationId) });
  });
}
