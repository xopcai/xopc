import type { Agent, AgentTool } from '@earendil-works/pi-agent-core';
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';

import { browserAssistance, isBrowserAssistanceSuspended } from '../../browser/assistance.js';
import {
  detectAssistantBarrierBlocker,
  detectAssistantTakeoverIntent,
  detectBrowserTakeoverBarrier,
  formatTakeoverNotice,
  inferTakeoverCategory,
} from '../../browser/takeover-detection.js';
import type { ContextualLogger } from '../../utils/logger.js';
import { isAssistantTurnAborted, isAssistantTurnFailed } from '../orchestration/llm-turn-retry.js';
import { runWithEmbeddedExecutionSession } from './execution-context.js';
import { lastAssistantPlainText } from './subscribe-session.js';
import { hasTurnStopOrSuspension, type TurnExecutionState } from './turn-tool-hooks.js';
import type { RunXopcEmbeddedTurnParams } from './types.js';

interface EmbeddedSessionLike {
  agent: Agent;
}

interface EmbeddedSessionManagerLike {
  appendMessage(message: AssistantMessage): void;
  appendCustomEntry(customType: string, data?: unknown): void;
}

/**
 * Automatically invokes `user.takeover(...)` when the assistant finished a browser
 * turn asking for human interaction or hit a login/CAPTCHA barrier without closing
 * the browser, keeping the live takeover session open.
 */
export async function maybeAutoTriggerBrowserTakeover(deps: {
  session: EmbeddedSessionLike;
  liveTools: ReadonlyMap<string, AgentTool>;
  conversationId: string;
  runId: string;
  runAbortSignal: AbortSignal;
  state: TurnExecutionState;
  log: ContextualLogger;
}): Promise<void> {
  const { session, liveTools, conversationId, runId, runAbortSignal, state, log } = deps;
  if (
    !state.browserUsedInTurn
    || state.browserClosedInTurn
    || hasTurnStopOrSuspension(state)
    || runAbortSignal.aborted
    || isAssistantTurnFailed(session.agent)
    || isAssistantTurnAborted(session.agent)
  ) {
    return;
  }

  const assistantText = lastAssistantPlainText(session)?.trim() ?? '';
  const barrier = detectBrowserTakeoverBarrier(state.lastBrowserObservation);
  const assistantAskedForTakeover = detectAssistantTakeoverIntent(assistantText);
  const blockedByBarrier = Boolean(barrier) && detectAssistantBarrierBlocker(assistantText);
  if (!assistantAskedForTakeover && !blockedByBarrier) return;

  const takeoverTool = liveTools.get('browser_takeover');
  const browserTool = liveTools.get('browser');
  if (!takeoverTool && !browserTool) return;

  const preferZh = assistantText ? /[\u4e00-\u9fff]/.test(assistantText) : true;
  const category = barrier?.category ?? inferTakeoverCategory({
    reason: assistantText,
    url: state.lastBrowserObservation?.url ?? state.lastBrowserUrl,
    observation: state.lastBrowserObservation,
  });
  const kind = category === 'captcha' ? 'captcha'
    : category === 'payment' ? 'payment'
      : category === 'login' || category === 'mfa' ? 'login'
        : 'other';
  const title = preferZh
    ? (kind === 'captcha' ? '完成人机验证' : kind === 'payment' ? '确认订单支付' : kind === 'login' ? '登录网站' : '在浏览器中完成操作')
    : (kind === 'captcha' ? 'Complete verification' : kind === 'payment' ? 'Confirm payment' : kind === 'login' ? 'Sign in' : 'Continue in browser');
  const reason = barrier
    ? (preferZh ? barrier.defaultReasonZh : barrier.defaultReasonEn)
    : (preferZh
      ? '请在浏览器中完成当前操作，完成后点击「我已完成，交还助手」继续任务。'
      : 'Complete the required step in the browser, then click "Done, hand back" to resume.');
  try {
    await runWithEmbeddedExecutionSession(
      conversationId,
      () => takeoverTool
        ? takeoverTool.execute(
            `auto-takeover:${runId}`,
            {
              kind,
              title,
              message: reason,
              ...(state.lastBrowserTarget ? { browserTarget: state.lastBrowserTarget } : {}),
            },
            runAbortSignal,
          )
        : browserTool!.execute(
            `auto-takeover:${runId}`,
            {
              code: `await user.takeover(${JSON.stringify({ category, reason })});`,
              ...(state.lastBrowserTarget ? { browserTarget: state.lastBrowserTarget } : {}),
            },
            runAbortSignal,
          ),
      runId,
    );
    if (isBrowserAssistanceSuspended(conversationId, runId)) {
      state.browserStopped = true;
      state.autoTakeoverTriggered = true;
      state.browserNotice = reason;
      log.info(
        { conversationId, runId, category, assistantAskedForTakeover, barrierDetected: Boolean(barrier) },
        'Auto-triggered browser takeover to keep live session open',
      );
    }
  } catch (err) {
    log.warn({ err, conversationId, runId }, 'Auto-triggered browser takeover failed');
  }
}

/**
 * Emits a concise user-facing takeover notice (when needed) and records the
 * `browser_assistance_required` custom transcript marker.
 */
export function finalizeBrowserAssistanceNotice(deps: {
  session: EmbeddedSessionLike;
  piSm: EmbeddedSessionManagerLike;
  resolvedModel: Model<Api>;
  conversationId: string;
  runId: string;
  state: TurnExecutionState;
  onEvent: RunXopcEmbeddedTurnParams['onEvent'];
}): void {
  const { session, piSm, resolvedModel, conversationId, runId, state, onEvent } = deps;
  if (!state.browserStopped) return;

  const wait = browserAssistance(conversationId);
  // Only emit takeover notices when an active BrowserAssistance wait belongs to this run;
  // `browser_request_input` suspensions render their own interactive input card without a takeover notice.
  if (!wait || wait.originRunId !== runId) return;
  state.browserNotice ??= wait.checkpoint.reason.slice(0, 500);
  const existingReply = lastAssistantPlainText(session)?.trim();
  const manualTakeover = Boolean(
    wait?.toolCallId.startsWith('managed-takeover:') || wait?.toolCallId.startsWith('embedded-takeover:'),
  );
  if (!manualTakeover && (!state.autoTakeoverTriggered || !existingReply)) {
    const preferZh = existingReply
      ? /[\u4e00-\u9fff]/.test(existingReply)
      : !state.browserNotice || /[\u4e00-\u9fff]/.test(state.browserNotice);
    const text = formatTakeoverNotice({
      category: wait?.checkpoint.category,
      reason: state.browserNotice,
      url: wait?.checkpoint.url,
      language: preferZh ? 'zh' : 'en',
    });
    const notice: AssistantMessage = {
      role: 'assistant',
      content: [{ type: 'text', text }],
      api: resolvedModel.api,
      provider: resolvedModel.provider,
      model: resolvedModel.id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now(),
    };
    piSm.appendMessage(notice);
    session.agent.state.messages = [...session.agent.state.messages, notice];
    onEvent?.({ type: 'message_start', runId, message: notice });
    onEvent?.({ type: 'message_end', runId, message: notice });
  }
  piSm.appendCustomEntry('browser_assistance_required', {
    runId,
    waitId: wait?.id,
    ...(state.autoTakeoverTriggered ? { autoTriggered: true } : {}),
  });
}
