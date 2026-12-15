import type { Hono } from 'hono';
import { z } from 'zod';

import {
  listSessionApprovalGrants,
  revokeSessionApprovalGrant,
} from '../../../agent/authorization/approval-memory.js';
import { clearExternalSessionApprovals } from '../../../agent/external/approval-memory.js';
import { resolveExternalDisplayApprovalTier } from '../../../agent/external/permission-mode.js';
import { getExternalConversationAgent } from '../../../agent/external/session-binding.js';
import { isNativeSandboxAvailable } from '../../../agent/sandbox/native-command.js';
import {
  ApprovalTierSchema,
  getLastSelectedApprovalTier,
  getSessionInteractionPolicy,
  resolveEffectiveApprovalTier,
  setLastSelectedApprovalTier,
  setSessionInteractionPolicy,
} from '../../../agent/session/interaction-policy.js';
import { sessionInteractionPolicies } from '../../../agent/session/interaction-policy-state.js';
import { isXopcDatabaseOpen } from '../../../storage/sqlite/connection.js';
import { getUserTrustPolicy, setUserTrustPolicy } from '../../../storage/sqlite/user-trust-repository.js';
import { USER_TRUST_LEVELS } from '../../../user-context/trust-policy.js';
import { canSetSessionFullAccess, getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const PatchTrustPolicySchema = z.object({
  defaultActionLevel: z.enum(USER_TRUST_LEVELS).optional(),
  defaultApprovalTier: ApprovalTierSchema.optional(),
}).strict();

const PatchInteractionPolicySchema = z.object({
  approvalTier: ApprovalTierSchema.optional(),
  mode: z.enum(['default', 'plan']).optional(),
  access: z.enum(['configured', 'read-only']).optional(),
  sandbox: z.enum(['workspace-write', 'unrestricted']).optional(),
  network: z.boolean().optional(),
}).strict();

export function registerSessionAuthorizationRoutes(
  authenticated: Hono,
  { service, chatRateLimitMiddleware, strictRateLimitMiddleware }: AuthenticatedRouteDeps,
): void {
  authenticated.get('/api/sessions/:conversationId/interaction-policy', async (c) => {
    const conversationId = c.req.param('conversationId');
    const policy = getSessionInteractionPolicy(conversationId);
    const externalAgent = getExternalConversationAgent(conversationId);
    const stored = isXopcDatabaseOpen() ? sessionInteractionPolicies().get(conversationId) : undefined;
    const usesAgentDefault = Boolean(externalAgent && !stored?.approvalTierExplicit);
    const approvalTier = externalAgent
      ? resolveExternalDisplayApprovalTier({
          conversationId,
          sessionPolicy: policy,
          execution: externalAgent.execution,
        })
      : resolveEffectiveApprovalTier(policy);
    return c.json({
      ok: true,
      payload: {
        policy,
        approvalTier,
        ...(usesAgentDefault ? { usesAgentDefault: true } : {}),
        nativeSandboxAvailable: await isNativeSandboxAvailable(),
        grants: listSessionApprovalGrants(conversationId),
      },
    });
  });

  authenticated.patch('/api/sessions/:conversationId/interaction-policy', chatRateLimitMiddleware, async (c) => {
    const conversationId = c.req.param('conversationId');
    const parsed = PatchInteractionPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid interaction policy update' } }, 400);
    }
    const { approvalTier: requestedTier, sandbox, network } = parsed.data;
    const principal = getGatewayPrincipal(c);
    const isAdmin = hasGatewayScope(principal.scopes, 'gateway.admin');
    if ((requestedTier === 'full' && !canSetSessionFullAccess(c)) || (!isAdmin && (sandbox !== undefined || network !== undefined))) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Administrator access is required to change execution permissions.' } }, 403);
    }
    const current = getSessionInteractionPolicy(conversationId);
    const externalAgent = getExternalConversationAgent(conversationId);
    const nextMode = parsed.data.mode ?? current.mode;
    const nextAccess = parsed.data.access
      ?? (parsed.data.mode === 'plan' ? 'read-only' : parsed.data.mode === 'default' ? 'configured' : current.access);
    try {
      const updated = setSessionInteractionPolicy(conversationId, {
        ...current,
        ...parsed.data,
        approvalTier: requestedTier,
        mode: nextMode,
        access: nextAccess,
      }, { updateDefaultTier: isAdmin && !externalAgent });
      const grants = listSessionApprovalGrants(conversationId);
      const stored = isXopcDatabaseOpen() ? sessionInteractionPolicies().get(conversationId) : undefined;
      const usesAgentDefault = Boolean(externalAgent && !stored?.approvalTierExplicit);
      const approvalTier = externalAgent
        ? resolveExternalDisplayApprovalTier({
            conversationId,
            sessionPolicy: updated,
            execution: externalAgent.execution,
          })
        : resolveEffectiveApprovalTier(updated);
      service.emit?.('session.interaction_policy.updated', {
        conversationId,
        policy: updated,
        approvalTier,
        grantsCount: grants.length,
      });
      return c.json({
        ok: true,
        payload: {
          policy: updated,
          approvalTier,
          ...(usesAgentDefault ? { usesAgentDefault: true } : {}),
          nativeSandboxAvailable: await isNativeSandboxAvailable(),
          grants,
        },
      });
    } catch (error) {
      return c.json(
        { ok: false, error: { code: 'CONFLICT', message: error instanceof Error ? error.message : String(error) } },
        409,
      );
    }
  });

  authenticated.get('/api/sessions/:conversationId/approvals', (c) => {
    const conversationId = c.req.param('conversationId');
    return c.json({
      ok: true,
      payload: {
        grants: listSessionApprovalGrants(conversationId),
      },
    });
  });

  authenticated.delete('/api/sessions/:conversationId/approvals/:grantId', chatRateLimitMiddleware, (c) => {
    const conversationId = c.req.param('conversationId');
    const grantId = c.req.param('grantId');
    const revoked = revokeSessionApprovalGrant(conversationId, grantId);
    if (grantId === 'all') {
      clearExternalSessionApprovals(conversationId);
    }
    const grants = listSessionApprovalGrants(conversationId);
    service.emit?.('session.approvals.updated', { conversationId, grantsCount: grants.length });
    return c.json({
      ok: true,
      payload: {
        revoked,
        grants,
      },
    });
  });

  authenticated.get('/api/settings/trust-policy', async (c) => {
    const trustPolicy = getUserTrustPolicy();
    return c.json({
      ok: true,
      payload: {
        ...trustPolicy,
        defaultApprovalTier: getLastSelectedApprovalTier(),
        nativeSandboxAvailable: await isNativeSandboxAvailable(),
      },
    });
  });

  authenticated.patch('/api/settings/trust-policy', strictRateLimitMiddleware, async (c) => {
    const parsed = PatchTrustPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid trust policy update' } }, 400);
    }
    const trustPolicy = parsed.data.defaultActionLevel
      ? setUserTrustPolicy(parsed.data.defaultActionLevel)
      : getUserTrustPolicy();
    const defaultApprovalTier = parsed.data.defaultApprovalTier
      ? setLastSelectedApprovalTier(parsed.data.defaultApprovalTier)
      : getLastSelectedApprovalTier();
    service.emit?.('trust_policy.updated', {
      defaultActionLevel: trustPolicy.defaultActionLevel,
      defaultApprovalTier,
    });
    return c.json({
      ok: true,
      payload: {
        ...trustPolicy,
        defaultApprovalTier,
        nativeSandboxAvailable: await isNativeSandboxAvailable(),
      },
    });
  });
}
