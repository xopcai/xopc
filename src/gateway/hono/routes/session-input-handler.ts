import { SessionInputControlConflict } from '../../../storage/sqlite/session-input-control-repository.js';
import {
  browserPageContextsInputSchema,
  endpointContextSchema,
  parseUserTurnDocument,
  userTurnDocumentRefIds,
  type ModelThinkingValue,
} from '@xopcai/gateway-contract';
import { endpointTurnClaimSchema } from '@xopcai/endpoint-tools-protocol';
import type { Context } from 'hono';

import { deviceTurnSourceContext, endpointClaimBelongsToPrincipal } from '../../../endpoint-tools/turn-context.js';
import { withModelConfigLock } from '../../../session/model-config-lock.js';
import { getModelThinking } from '../../../providers/model-thinking.js';
import { resolveModel } from '../../../providers/index.js';
import { validateWebchatAttachments, validateWebchatContent } from '../../chat-limits.js';
import type { UserTurnAttachment } from '../../user-turn-input.js';
import { parseTurnContextRefs } from '../../../agent/source-context/types.js';
import {
  getExternalAgentDriver,
  getExternalConversationAgent,
  resolveExternalSlashCommandDispositionAsync,
} from '../../../agent/external/index.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { browserPageContextToAgentContext } from '../../../agent/source-context/browser-page.js';
import { isTaskDestructiveCommand } from '../../../session/reset-triggers.js';
import { commandRegistry } from '../../../chat-commands/registry.js';
import { isVoiceLikeAttachment } from '../../../channels/attachments/voice-stt-webchat.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { externalAgentAccessError } from '../../security/external-agent-access.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import { CapabilityError } from '../../../capabilities/runtime/dispatcher.js';
import { createLogger } from '../../../utils/logger.js';
import { recordDeviceExecutionActor } from '../../../endpoint-tools/execution-actor.js';
import { EmbeddedBrowserGrantError } from '../../../browser/embedded/grant-registry.js';

const MAX_TURN_CONTEXTS = 5;
const log = createLogger('Gateway:SessionInput');

function contextDocumentIsValid(content: string, refs: ReturnType<typeof parseTurnContextRefs>): boolean {
  if (!refs) return false;
  const document = parseUserTurnDocument(content);
  if (!document) return true;
  const available = new Set(refs.flatMap(ref => ref.refId ? [ref.refId] : []));
  return userTurnDocumentRefIds(document).every(refId => available.has(refId));
}

export async function submitSessionInput(
  c: Context,
  deps: AuthenticatedRouteDeps,
  conversationId: string,
  options?: { taskConversation?: boolean },
) {
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !conversationId) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid request' } }, 400);
  }
  const externalAgent = getExternalConversationAgent(conversationId);
  const externalDriver = externalAgent ? getExternalAgentDriver(externalAgent.execution.kind) : undefined;
  const forbidden = externalAgentAccessError(externalAgent, getGatewayPrincipal(c));
  if (forbidden) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: forbidden } }, 403);
  const attachments = Array.isArray(body.attachments) ? body.attachments : undefined;
  const contextRefs = parseTurnContextRefs(body.contextRefs, MAX_TURN_CONTEXTS);
  if (contextRefs === null) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: `contextRefs must contain at most ${MAX_TURN_CONTEXTS} valid source references` } }, 400);
  }
  const browserContexts = browserPageContextsInputSchema.safeParse(body.browserContexts ?? []);
  if (!browserContexts.success) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid browser page context' } }, 400);
  }
  if (externalDriver && !externalDriver.capabilities.supportsAttachments
    && (attachments?.length || contextRefs.length || browserContexts.data.length || body.appContext !== undefined)) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: `${externalDriver.label} Project sessions currently accept text messages only.` } }, 400);
  }
  if (contextRefs.some(ref => ref.kind === 'workbook') && !hasGatewayScope(getGatewayPrincipal(c).scopes, 'workspace.read')) {
    return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Workbook context requires workspace access' } }, 403);
  }
  const content = typeof body.content === 'string' ? body.content : '';
  if (!contextDocumentIsValid(content, contextRefs)) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Input contains an unknown context reference' } }, 400);
  }
  if (options?.taskConversation && isTaskDestructiveCommand(content)) {
    return c.json({
      ok: false,
      error: { code: 'BAD_REQUEST', message: 'A task has one continuous conversation.' },
    }, 400);
  }
  const hasNonVoiceAttachments = Boolean(
    attachments?.some((attachment) => !isVoiceLikeAttachment(attachment as UserTurnAttachment)),
  );
  const hostSlashBlocksAttachments = hasNonVoiceAttachments && (
    externalAgent
      ? (await resolveExternalSlashCommandDispositionAsync(externalAgent.execution, content)).owner === 'host'
      : Boolean(commandRegistry.parseRegisteredSlashCommand(content))
  );
  if (hostSlashBlocksAttachments) {
    return c.json({
      ok: false,
      error: { code: 'BAD_REQUEST', message: 'Slash commands do not accept file or image attachments.' },
    }, 400);
  }
  const contentError = validateWebchatContent(content);
  if (contentError) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: contentError } }, 400);
  const attachmentError = validateWebchatAttachments(attachments);
  if (attachmentError) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: attachmentError } }, 400);
  const delivery = body.delivery === 'next' || body.delivery === 'steer' ? body.delivery : null;
  if (!delivery) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing delivery' } }, 400);
  if (body.interrupt !== undefined && typeof body.interrupt !== 'boolean') {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'interrupt must be a boolean' } }, 400);
  }
  const origin = endpointTurnClaimSchema.safeParse(body.origin);
  if (!origin.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid endpoint origin' } }, 400);
  if (!deps.service.endpointTools.registry.verifyTurnClaim(origin.data.endpointId, origin.data.token)) {
    return c.json({ ok: false, error: { code: 'INVALID_ENDPOINT', message: 'Endpoint connection is not active' } }, 401);
  }
  if (!endpointClaimBelongsToPrincipal(deps.service.endpointTools.registry, origin.data.endpointId, getGatewayPrincipal(c))) {
    return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Endpoint does not belong to the authenticated device' } }, 403);
  }
  const environment = endpointContextSchema.optional().safeParse(body.endpointContext);
  if (!environment.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid device context' } }, 400);
  if (browserContexts.data.length
    && deps.service.endpointTools.registry.get(origin.data.endpointId)?.kind !== 'browser') {
    return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser context requires a browser endpoint' } }, 403);
  }
  if (body.expectedTranscriptId !== undefined && (typeof body.expectedTranscriptId !== 'string' || !body.expectedTranscriptId || body.expectedTranscriptId.length > 128)) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid session identity' } }, 400);
  }
  const browserGrantId = typeof body.browserGrantId === 'string' && body.browserGrantId.trim()
    ? body.browserGrantId.trim()
    : undefined;
  if (body.browserGrantId !== undefined && !browserGrantId) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid browserGrantId' } }, 400);
  }
  if (browserGrantId) {
    if (delivery === 'steer') {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Embedded browser authorization cannot be attached to a steer input.' } }, 400);
    }
    if (deps.service.agentRunner.hasActiveRun(conversationId)) {
      return c.json({ ok: false, error: { code: 'SESSION_BUSY', message: 'Wait for the current run to finish before starting an embedded browser task.' } }, 409);
    }
    try {
      deps.service.embeddedBrowserGrants.reserveForClientMessage({
        grantId: browserGrantId,
        conversationId,
        transcriptId: typeof body.expectedTranscriptId === 'string' ? body.expectedTranscriptId : undefined,
        endpointId: origin.data.endpointId,
        clientMessageId: typeof body.clientMessageId === 'string' ? body.clientMessageId : '',
      });
    } catch (error) {
      if (error instanceof EmbeddedBrowserGrantError) {
        return c.json({ ok: false, error: { code: error.code, message: error.message } }, error.status);
      }
      throw error;
    }
  }
  return withModelConfigLock(conversationId, async () => {
    if (deps.service.voiceRealtime?.hasConversation(conversationId)) {
      return c.json({ ok: false, error: { code: 'SESSION_BUSY', message: 'End the voice call before sending text' } }, 409);
    }
    const selection = body.configVersion !== undefined ? await deps.service.sessions.getAgentConfig(conversationId) : undefined;
    const managesOwnModel = externalDriver?.capabilities.managesOwnModel === true;
    if (selection) {
      if (!Number.isSafeInteger(body.configVersion) || selection.configVersion !== body.configVersion || (!managesOwnModel && !selection.fixedModel)) {
        return c.json({ ok: false, error: { code: 'CONFIG_CHANGED', message: 'Model configuration changed. Refresh before sending.' } }, 409);
      }
      if (!managesOwnModel) {
        try {
          const capabilities = getModelThinking(resolveModel(selection.model));
          if (!capabilities.options.includes(selection.thinkingLevel as ModelThinkingValue)) {
            return c.json({ ok: false, error: { code: 'INVALID_THINKING', message: 'Select a supported thinking level before sending.' } }, 409);
          }
        } catch {
          return c.json({ ok: false, error: { code: 'MODEL_UNAVAILABLE', message: `Model unavailable: ${selection.model}` } }, 409);
        }
      }
    }
    const endpoint = deps.service.endpointTools.registry.get(origin.data.endpointId)!;
    const sourceContexts = [deviceTurnSourceContext(endpoint, environment.data,
      deps.service.endpointTools.contexts?.view(endpoint.endpointId), deps.service.endpointTools.locations?.list(endpoint.endpointId, conversationId)), ...browserContexts.data.map(browserPageContextToAgentContext)];
    if (body.appContext !== undefined) {
      try {
        sourceContexts.push(await deps.service.prepareSessionAppContext(
          body.appContext, getGatewayPrincipal(c), conversationId,
          typeof body.clientMessageId === 'string' ? body.clientMessageId.trim() : '',
        ));
      } catch (error) {
        if (!(error instanceof CapabilityError) || ['INTERNAL', 'UNAVAILABLE'].includes(error.code)) {
          log.warn({ err: error, conversationId, phase: 'prepare_app_context' }, 'Application context preparation failed');
          return c.json({ ok: false, error: { code: 'UNAVAILABLE', message: 'Application context preparation failed. Retry the same input.' } }, 503);
        }
        const forbidden = error instanceof CapabilityError && error.code === 'FORBIDDEN';
        const invalid = error.code === 'INVALID_INPUT';
        return c.json({ ok: false, error: {
          code: forbidden ? 'FORBIDDEN' : invalid ? 'BAD_REQUEST' : 'CONTEXT_UNAVAILABLE',
          message: 'Application context is invalid, changed, or no longer accessible. Capture it again.',
        } }, forbidden ? 403 : invalid ? 400 : 409);
      }
    }
    recordDeviceExecutionActor(conversationId, typeof body.clientMessageId === 'string' ? body.clientMessageId : '', getGatewayPrincipal(c));
    const result = await deps.service.submitSessionInput({
      expectedTranscriptId: body.expectedTranscriptId as string | undefined,
      conversationId,
      clientMessageId: typeof body.clientMessageId === 'string' ? body.clientMessageId : '',
      delivery,
      interrupt: body.interrupt as boolean | undefined,
      content,
      attachments: attachments as UserTurnAttachment[] | undefined,
      contextRefs,
      sourceContexts,
      thinking: selection?.thinkingLevel ?? (typeof body.thinking === 'string' ? body.thinking : undefined),
      origin: { type: 'endpoint', endpointId: origin.data.endpointId },
    });
    if (result.ok === false) {
      return c.json(
        { ok: false, error: { code: result.code, message: result.code === 'CONTEXT_UNAVAILABLE' ? 'A referenced source changed or is no longer available. Select it again.' : 'Input was not accepted' } },
        result.code === 'SESSION_CHANGED' || result.code === 'QUEUE_FULL' || result.code === 'CONTEXT_UNAVAILABLE' ? 409 : 400,
      );
    }
    return c.json({ ok: true, payload: { ...result, conversationId } }, 202);
  }).catch(error => {
    if (!(error instanceof SessionInputControlConflict)) throw error;
    return c.json({ ok: false, error: { code: 'CONTROL_CHANGED', message: error.message } }, 409);
  });
}

export async function replaceLatestSessionTurn(
  c: Context,
  deps: AuthenticatedRouteDeps,
  conversationId: string,
  targetTurnId: string,
) {
  const externalAgent = getExternalConversationAgent(conversationId);
  const externalDriver = externalAgent ? getExternalAgentDriver(externalAgent.execution.kind) : undefined;
  if (externalDriver && !externalDriver.rollbackSession) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: `Send a follow-up or start a new ${externalDriver.label} session to revise a task.` } }, 400);
  }
  const forbidden = externalAgentAccessError(externalAgent, getGatewayPrincipal(c));
  if (forbidden) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: forbidden } }, 403);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !conversationId || !targetTurnId) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid request' } }, 400);
  }
  if (body.appContext !== undefined) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Send application context in a new input; turn replacement does not support it.' } }, 400);
  }
  if (body.browserGrantId !== undefined) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Send embedded browser authorization in a new input; turn replacement does not support it.' } }, 400);
  }
  const attachments = Array.isArray(body.attachments) ? body.attachments : undefined;
  const contextRefs = parseTurnContextRefs(body.contextRefs, MAX_TURN_CONTEXTS);
  if (contextRefs === null) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: `contextRefs must contain at most ${MAX_TURN_CONTEXTS} valid source references` } }, 400);
  }
  if (contextRefs.some(ref => ref.kind === 'workbook') && !hasGatewayScope(getGatewayPrincipal(c).scopes, 'workspace.read')) {
    return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Workbook context requires workspace access' } }, 403);
  }
  const content = typeof body.content === 'string' ? body.content : '';
  if (!contextDocumentIsValid(content, contextRefs)) {
    return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Input contains an unknown context reference' } }, 400);
  }
  const contentError = validateWebchatContent(content);
  if (contentError) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: contentError } }, 400);
  const attachmentError = validateWebchatAttachments(attachments);
  if (attachmentError) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: attachmentError } }, 400);
  const origin = endpointTurnClaimSchema.safeParse(body.origin);
  if (!origin.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid endpoint origin' } }, 400);
  if (!deps.service.endpointTools.registry.verifyTurnClaim(origin.data.endpointId, origin.data.token)) {
    return c.json({ ok: false, error: { code: 'INVALID_ENDPOINT', message: 'Endpoint connection is not active' } }, 401);
  }

  if (!endpointClaimBelongsToPrincipal(deps.service.endpointTools.registry, origin.data.endpointId, getGatewayPrincipal(c))) {
    return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Endpoint does not belong to the authenticated device' } }, 403);
  }

  return withModelConfigLock(conversationId, async () => {
    if (deps.service.voiceRealtime?.hasConversation(conversationId)) {
      return c.json({ ok: false, error: { code: 'SESSION_BUSY', message: 'End the voice call before editing a turn' } }, 409);
    }
    const selection = body.configVersion !== undefined ? await deps.service.sessions.getAgentConfig(conversationId) : undefined;
    const managesOwnModel = externalDriver?.capabilities.managesOwnModel === true;
    if (selection) {
      if (!Number.isSafeInteger(body.configVersion) || selection.configVersion !== body.configVersion || (!managesOwnModel && !selection.fixedModel)) {
        return c.json({ ok: false, error: { code: 'CONFIG_CHANGED', message: 'Model configuration changed. Refresh before sending.' } }, 409);
      }
      if (!managesOwnModel) {
        try {
          const capabilities = getModelThinking(resolveModel(selection.model));
          if (!capabilities.options.includes(selection.thinkingLevel as ModelThinkingValue)) {
            return c.json({ ok: false, error: { code: 'INVALID_THINKING', message: 'Select a supported thinking level before sending.' } }, 409);
          }
        } catch {
          return c.json({ ok: false, error: { code: 'MODEL_UNAVAILABLE', message: `Model unavailable: ${selection.model}` } }, 409);
        }
      }
    }
    const result = await deps.service.replaceLatestSessionTurn({
      conversationId,
      targetTurnId,
      expectedTranscriptId: typeof body.expectedTranscriptId === 'string' ? body.expectedTranscriptId : undefined,
      controlVersion: typeof body.controlVersion === 'number' ? body.controlVersion : undefined,
      clientMessageId: typeof body.clientMessageId === 'string' ? body.clientMessageId : '',
      delivery: 'next',
      content,
      attachments: attachments as UserTurnAttachment[] | undefined,
      contextRefs,
      thinking: selection?.thinkingLevel ?? (typeof body.thinking === 'string' ? body.thinking : undefined),
      origin: { type: 'endpoint', endpointId: origin.data.endpointId },
    }, getGatewayPrincipal(c));
    if (result.ok === false) {
      const status = result.code === 'TARGET_NOT_FOUND' ? 404 : result.code === 'BAD_REQUEST' ? 400 : 409;
      const message = result.message ?? (result.code === 'NOT_LATEST'
        ? 'Only the latest user turn can be replaced'
        : result.code === 'SESSION_BUSY'
          ? 'Session has pending input'
        : result.code === 'TARGET_NOT_FOUND'
          ? 'User turn was not found'
          : result.code === 'CONTEXT_UNAVAILABLE'
            ? 'A referenced source changed or is no longer available. Select it again.'
            : 'Replacement input was not accepted');
      return c.json({ ok: false, error: { code: result.code, message } }, status);
    }
    return c.json({ ok: true, payload: { ...result, conversationId } }, 202);
  }).catch(error => {
    if (!(error instanceof SessionInputControlConflict)) throw error;
    return c.json({ ok: false, error: { code: 'CONTROL_CHANGED', message: error.message } }, 409);
  });
}
