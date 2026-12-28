import { createHash } from 'node:crypto';

import { redactBrowserUrl, type BrowserObservation } from '@xopcai/browser-control-contract';

import { consumeClarificationApproval } from '../../../../storage/sqlite/clarification-wait-repository.js';
import {
  BROWSER_ACTION_APPROVAL_PREFIX,
  BROWSER_NAVIGATION_APPROVAL_PREFIX,
  BROWSER_VAULT_AUTO_SCOPE_PREFIX,
  clearBrowserApprovalRect,
  rememberBrowserApprovalRect,
  type BrowserActionApproval,
} from '../../../../browser/browser-approval.js';
import { getEmbeddedExecutionRunId, getEmbeddedExecutionSession } from '../../../embedded/execution-context.js';
import type { GatewayClarifyRequestFn } from '../../clarify-tool.js';

export function createBrowserNavigationApproval(request: GatewayClarifyRequestFn) {
  return async (conversationId: string, observation: BrowserObservation, destination: string): Promise<'approved' | 'waiting' | 'denied'> => {
    const runId = getEmbeddedExecutionRunId();
    if (!runId || getEmbeddedExecutionSession() !== conversationId) return 'denied';
    const target = URL.parse(destination);
    if (
      !target
      || (target.protocol !== 'http:' && target.protocol !== 'https:')
      || target.username
      || target.password
    ) {
      return 'denied';
    }
    const safeTargetHref = redactBrowserUrl(target.href);
    const approvalKey = createHash('sha256').update(JSON.stringify([
      'browser.navigate', observation.sessionId, observation.tabId, observation.documentId, observation.url, safeTargetHref,
    ])).digest('hex');
    const decision = consumeClarificationApproval(conversationId, approvalKey);
    if (decision) {
      clearBrowserApprovalRect(approvalKey);
      return decision;
    }
    const response = await request({ conversationId, runId, toolCallId: `${BROWSER_NAVIGATION_APPROVAL_PREFIX}${approvalKey}` }, {
      kind: 'approval',
      question: `Allow this browser task to visit ${target.host}?`,
      approvalKey,
      approval: {
        operation: 'Open website',
        target: safeTargetHref.slice(0, 1000),
        riskTier: 'tier2',
        allowedDecisions: ['approve', 'deny'],
      },
    });
    return response.status === 'waiting' ? 'waiting' : 'denied';
  };
}

export function createBrowserActionApproval(request: GatewayClarifyRequestFn) {
  return async (conversationId: string, observation: BrowserObservation, action: BrowserActionApproval): Promise<'approved' | 'waiting' | 'denied'> => {
    const runId = getEmbeddedExecutionRunId();
    if (!runId || getEmbeddedExecutionSession() !== conversationId) return 'denied';
    const approvalKey = createHash('sha256').update(JSON.stringify([
      action.operation, observation.sessionId, observation.tabId, observation.documentId, action.destination, action.fingerprint,
    ])).digest('hex');
    const decision = consumeClarificationApproval(conversationId, approvalKey);
    if (decision) {
      clearBrowserApprovalRect(approvalKey);
      return decision;
    }
    rememberBrowserApprovalRect(approvalKey, action.targetRect);
    const host = new URL(action.destination).host;
    const canUpgradeToAuto = action.operation === 'Fill saved login'
      && Boolean(action.vaultCredentialId)
      && Boolean(action.allowAlwaysAuto);
    const response = await request({ conversationId, runId, toolCallId: `${BROWSER_ACTION_APPROVAL_PREFIX}${approvalKey}` }, {
      kind: 'approval',
      question: `Allow this browser task to ${action.operation.toLowerCase()} on ${host}?`,
      approvalKey,
      approval: {
        operation: action.operation,
        target: action.destination,
        impact: action.summary,
        riskTier: 'tier2',
        allowedDecisions: canUpgradeToAuto ? ['approve', 'approve_session', 'deny'] : ['approve', 'deny'],
        ...(canUpgradeToAuto
          ? {
              rememberScope: {
                signature: `${BROWSER_VAULT_AUTO_SCOPE_PREFIX}${action.vaultCredentialId}`,
                label: `Always autofill on ${host}`,
              },
            }
          : {}),
      },
    });
    return response.status === 'waiting' ? 'waiting' : 'denied';
  };
}
