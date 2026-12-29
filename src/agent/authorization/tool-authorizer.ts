import { createHash } from 'node:crypto';
import type { ApprovalCommand } from '@xopcai/gateway-contract';

import { maybeRequestChannelExecApproval } from '../../channels/exec-approval-runtime.js';
import {
  resolveEffectiveAgentProfile,
  resolveEffectiveAgentProfileForSession,
  type EffectiveAgentProfile,
} from '../../config/agent-profile.js';
import type { Config } from '../../config/schema.js';
import { connectorArgumentsPreview } from '../../connectors/approval.js';
import type { ExtensionHookRunner } from '../../extensions/index.js';
import { consumeClarificationApproval } from '../../storage/sqlite/clarification-wait-repository.js';
import { redactSensitiveOutput } from '../../utils/logger.js';
import type { ExecutionContextCoordinator } from '../context/coordinator.js';
import { evaluateToolGate } from '../context/execution-context.js';
import { getEmbeddedExecutionRunId } from '../embedded/execution-context.js';
import {
  createAgentTurnPolicy as buildAgentTurnPolicy,
  toolPolicyIds,
  type AgentTurnPolicy,
} from '../orchestration/agent-turn-policy.js';
import type { SessionContext } from '../session/session-context.js';
import {
  getSessionInteractionPolicy,
  resolveEffectiveApprovalTier,
} from '../session/interaction-policy-state.js';
import type { GatewayClarifyRequestFn } from '../tools/clarify-tool.js';
import {
  isSessionApprovalRemembered,
  rememberSessionApproval,
} from './approval-memory.js';
import {
  looksLikeReviewerDirective,
  resolveFastReviewerModel,
  runAutoReview,
  shouldInvokeAutoReview,
} from './auto-reviewer.js';
import { buildApprovalCommandPresentation } from './command-presentation.js';
import {
  evaluateHardSafetyFloor,
  recordHardSafetyFloorAudit,
} from './hard-safety-floor.js';
import {
  classifyToolAction,
  evaluateAuthorizationDecision,
  readShellAction,
  type RiskClassification,
} from './risk-classifier.js';

export interface ToolAuthorizerDeps {
  executionContext: Pick<ExecutionContextCoordinator, 'getCurrent'>;
  getResolvedWorkspaceForSession: (conversationId: string) => string;
  resolveApiKeyWithCache: (provider: string) => string | undefined;
  getCurrentContext: () => SessionContext | null;
  getMergedConfig: () => Config | undefined;
  requestClarification?: GatewayClarifyRequestFn;
  hookRunner?: ExtensionHookRunner;
}

export function resolveToolPolicy(
  profile: EffectiveAgentProfile,
  toolName: string,
  args: unknown,
): ({ id: string; mode: 'allow' | 'ask' | 'deny'; maxCallsPerTurn?: number; timeoutMs?: number }) | undefined {
  const policies = toolPolicyIds(toolName, args).flatMap(id => {
    const rule = profile.config.tools[id];
    return rule ? [{ id, ...rule }] : [];
  });
  return policies.find(rule => rule.mode === 'deny') ?? policies.find(rule => rule.mode === 'ask') ?? policies.at(-1);
}

function extractToolContractBinding(
  toolName: string,
  args: unknown,
  tools?: ReadonlyArray<{ name: string; description?: string; parameters?: unknown }>,
): { contractDigest?: string; subjectRevision?: string } {
  if (toolName === 'xopc_tool_execute') {
    const rec = args && typeof args === 'object' ? args as Record<string, unknown> : undefined;
    if (!rec) return {};
    const subjectRevision = typeof rec.revision === 'string' && rec.revision.trim()
      ? rec.revision.trim()
      : undefined;
    const toolRef = typeof rec.toolRef === 'string' && rec.toolRef.trim()
      ? rec.toolRef.trim()
      : undefined;
    const contractDigest = toolRef && subjectRevision
      ? createHash('sha256').update(`${toolName}\0${toolRef}\0${subjectRevision}`).digest('hex').slice(0, 24)
      : undefined;
    return {
      ...(contractDigest ? { contractDigest } : {}),
      ...(subjectRevision ? { subjectRevision } : {}),
    };
  }
  if (toolName.startsWith('mcp__') && Array.isArray(tools)) {
    const toolDef = tools.find((tool) => tool.name === toolName);
    if (toolDef) {
      const contractDigest = createHash('sha256')
        .update(JSON.stringify([toolDef.name, toolDef.description ?? '', toolDef.parameters ?? null]))
        .digest('hex')
        .slice(0, 24);
      return { contractDigest };
    }
  }
  return {};
}

async function requestToolConfirmation(
  deps: Pick<ToolAuthorizerDeps, 'requestClarification'>,
  conversationId: string,
  approvalKey: string,
  toolName: string,
  detail: string,
  classification: RiskClassification,
  allowedDecisions: ReadonlyArray<'approve' | 'approve_session' | 'deny'>,
  shell: ReturnType<typeof readShellAction>,
  workspaceRoot: string,
  contractBinding: { contractDigest?: string; subjectRevision?: string },
): Promise<boolean> {
  const request = deps.requestClarification;
  if (!request) return false;
  const runId = getEmbeddedExecutionRunId();
  if (!runId) return false;
  const argumentsPreview = connectorArgumentsPreview(JSON.parse(detail));
  const operation = redactSensitiveOutput(classification.summary || toolName).slice(0, 1_000);
  const target = classification.target && redactSensitiveOutput(classification.target).slice(0, 2_000);
  const rationale = classification.rationale && redactSensitiveOutput(classification.rationale).slice(0, 1_000);
  const rememberScope = classification.rememberScope;
  let command: ApprovalCommand | undefined;
  if (shell?.command.trim()) {
    command = buildApprovalCommandPresentation({
      command: shell.command,
      cwd: shell.cwd,
      workspaceRoot,
      classification,
      reviewerSummary: classification.reviewerSummary,
    });
  }
  const canRemember = allowedDecisions.includes('approve_session') && Boolean(rememberScope);
  const result = await request({ conversationId, runId, toolCallId: `approval:${approvalKey}` }, {
    kind: 'approval',
    approval: {
      operation,
      ...(target ? { target } : {}),
      ...(classification.impact ? { impact: classification.impact } : {}),
      argumentsPreview,
      ...(command ? { command } : {}),
      riskTier: classification.tier === 'tier3_high_risk' ? 'tier3' : 'tier2',
      ...(rationale ? { rationale } : {}),
      allowedDecisions: canRemember ? ['approve', 'approve_session', 'deny'] : ['approve', 'deny'],
      ...(canRemember && rememberScope ? { rememberScope } : {}),
    },
    question: rationale ? `${operation}\n${rationale}` : `Allow ${operation}?`,
    approvalKey,
  }).catch(() => ({ status: 'answered' as const, answer: 'deny' }));
  if (result.status !== 'answered') return false;
  if (result.answer === 'approve_session' && canRemember && rememberScope) {
    rememberSessionApproval({
      conversationId,
      signature: rememberScope.signature,
      label: rememberScope.label,
      toolName,
      ...contractBinding,
    });
    return true;
  }
  return result.answer === 'approve';
}

/**
 * Builds the 8-stage tool authorization & approval pipeline for an agent turn:
 * execution-context gate -> non-bypassable hard safety floor -> risk classifier ->
 * session approval memory -> policy decision -> prior clarification cache ->
 * fast-model auto-reviewer -> interactive confirmation + channel exec approval +
 * extension `beforeToolCall` hook.
 */
export function createAgentTurnToolPolicy(
  deps: ToolAuthorizerDeps,
  conversationId: string,
  profile: EffectiveAgentProfile,
  fixedAgentId?: string,
): AgentTurnPolicy {
  const currentProfile = () => fixedAgentId
    ? resolveEffectiveAgentProfile(fixedAgentId)
    : resolveEffectiveAgentProfileForSession(conversationId);

  return buildAgentTurnPolicy({
    maxTurns: profile.config.runtime.maxTurns,
    maxToolFailures: profile.config.runtime.maxToolFailuresPerTurn,
    resolveToolLimit: (toolName, args) => {
      const policies = currentProfile().config.tools;
      return toolPolicyIds(toolName, args).flatMap(id => {
        const maxCalls = policies[id]?.maxCallsPerTurn;
        return maxCalls ? [{ id, maxCalls }] : [];
      });
    },
    authorizeToolCall: async ({ toolCall, args, context }) => {
      const toolName = toolCall.name;
      const shell = readShellAction(toolName, args);
      const operation = shell ? 'command_execute' : ({
        message: 'external_send',
        send_media: 'external_send',
        exec_command: 'command_execute',
        write_file: 'filesystem_write',
        apply_patch: 'filesystem_write',
        xopc_tool_execute: 'external_tool',
      } as Record<string, string>)[toolName] ?? toolName;
      const executionGate = deps.executionContext.getCurrent(conversationId);
      if (executionGate) {
        const decision = evaluateToolGate(executionGate, operation);
        if (!decision.allowed) {
          return { block: true, terminate: true, reason: decision.reason ?? 'Blocked by collaboration rule.' };
        }
      }
      const activeProfile = currentProfile();
      const policy = resolveToolPolicy(activeProfile, toolName, args);
      const workspaceRoot = deps.getResolvedWorkspaceForSession(conversationId);
      const interaction = getSessionInteractionPolicy(conversationId);
      const approvalTier = resolveEffectiveApprovalTier(interaction);
      const runId = getEmbeddedExecutionRunId();
      const hardFloor = evaluateHardSafetyFloor({
        toolName,
        args,
        workspaceRoot,
        networkAllowed: interaction.network,
        conversationId,
        runId,
        approvalTier,
        explicitToolMode: policy?.mode,
      });
      if (hardFloor.blocked) {
        recordHardSafetyFloorAudit({
          violation: hardFloor,
          toolName,
          args,
          conversationId,
          runId,
          approvalTier,
          explicitToolMode: policy?.mode,
        });
        return {
          block: true,
          terminate: true,
          reason: `Hard safety floor (${hardFloor.policy}): ${hardFloor.reason}`,
        };
      }
      const classification = classifyToolAction({
        toolName,
        args,
        workspaceRoot,
        currentChannel: deps.getCurrentContext()?.channel,
      });
      const contractBinding = extractToolContractBinding(toolName, args, context?.tools);
      const remembered = Boolean(
        classification.rememberScope
        && isSessionApprovalRemembered({
          conversationId,
          signature: classification.rememberScope.signature,
          ...contractBinding,
        }),
      );
      const decision = evaluateAuthorizationDecision({
        approvalTier,
        mode: interaction.mode,
        access: interaction.access,
        classification,
        explicitToolMode: policy?.mode,
        remembered,
      });
      if (decision.outcome === 'deny') {
        return { block: true, reason: decision.reason ?? `${policy?.id ?? toolName} is denied by policy.` };
      }
      // `companion_project_exec` enforces edge-sovereign command safety classification on the desktop
      // and bridges non-allowlisted commands to a single HMAC-bound Clarification Approval Card.
      // Delegating confirmation here prevents duplicate approval cards (hard safety floor & policy denies still apply above).
      if (toolName === 'companion_project_exec') {
        return;
      }
      const detail = JSON.stringify(args ?? {});
      const approvalToolId = policy?.id ?? toolName;
      const approvalKey = createHash('sha256').update(`${approvalToolId}\0${detail}`).digest('hex');
      const priorDecision = consumeClarificationApproval(conversationId, approvalKey);
      if (priorDecision === 'denied') {
        return { block: true, terminate: true, reason: `User did not approve ${approvalToolId}.` };
      }

      let confirmation = classification;
      let allowedDecisions = decision.allowedDecisions;
      if (priorDecision !== 'approved' && decision.outcome === 'allow'
        && approvalTier === 'auto' && !remembered && shell && shouldInvokeAutoReview(classification, toolName, args)) {
        const reviewerModel = resolveFastReviewerModel([
          activeProfile.config.models.intents.fast?.primary,
          activeProfile.config.models.background?.primary,
        ]);
        const reviewerApiKey = reviewerModel && deps.resolveApiKeyWithCache(reviewerModel.provider);
        const review = looksLikeReviewerDirective(shell.command)
          ? { decision: 'deny', risk: 'high', rationale: 'Action contains instructions targeting the safety reviewer.' } as const
          : reviewerModel && reviewerApiKey
            ? await runAutoReview(
              { toolName, command: shell.command, cwd: shell.cwd ?? workspaceRoot, workspaceRoot },
              { model: reviewerModel, apiKey: reviewerApiKey },
            )
            : { decision: 'ask', risk: 'unknown', rationale: 'Automatic safety check unavailable; please confirm before running.' } as const;
        if (review.decision === 'deny') {
          return { block: true, reason: `Safety review blocked command (${review.risk} risk): ${review.rationale}` };
        }
        if (review.decision === 'ask') {
          const canRemember = (review.risk === 'low' || review.risk === 'medium') && Boolean(classification.rememberScope);
          allowedDecisions = canRemember ? ['approve', 'approve_session', 'deny'] : ['approve', 'deny'];
          confirmation = {
            ...classification,
            tier: review.risk === 'high' ? 'tier3_high_risk' : classification.tier,
            rationale: review.rationale,
            ...('summary' in review && review.summary ? { reviewerSummary: review.summary } : {}),
          };
        }
      }
      if (priorDecision !== 'approved' && allowedDecisions) {
        const approved = await requestToolConfirmation(
          deps,
          conversationId,
          approvalKey,
          approvalToolId,
          detail,
          confirmation,
          allowedDecisions,
          shell,
          workspaceRoot,
          contractBinding,
        );
        if (!approved) {
          return { block: true, terminate: true, reason: `User did not approve ${approvalToolId}.` };
        }
      }

      if (shell) {
        const ctx = deps.getCurrentContext();
        const cfg = deps.getMergedConfig();
        if (ctx && cfg) {
          const command = shell.command;
          const accountId =
            typeof ctx.metadata?.accountId === 'string' ? ctx.metadata.accountId : undefined;
          const approval = await maybeRequestChannelExecApproval({
            cfg,
            payload: {
              conversationId: ctx.conversationId,
              channel: ctx.channel,
              chatId: ctx.chatId,
              accountId,
              toolName,
              summary: command.slice(0, 500),
              details: { command: command.slice(0, 2000) },
            },
          });
          if (approval.required && !approval.approved) {
            return {
              block: true,
              reason: approval.reason ?? 'Exec approval denied or timed out.',
            };
          }
        }
      }

      if (!deps.hookRunner) {
        return undefined;
      }
      const hookResult = await deps.hookRunner.runBeforeToolCall(
        toolName,
        (args ?? {}) as Record<string, unknown>,
        {
          conversationId,
        },
      );
      if (!hookResult.allowed) {
        return { block: true, reason: hookResult.reason ?? 'Tool call blocked by policy hook.' };
      }
      return undefined;
    },
  });
}
