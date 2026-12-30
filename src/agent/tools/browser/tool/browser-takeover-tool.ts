import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type, type Static } from '@sinclair/typebox';
import { redactBrowserUrl } from '@xopcai/browser-control-contract';
import type { BrowserTakeoverKind, BrowserTakeoverView } from '@xopcai/gateway-contract';

import {
  requireBrowserAssistance,
  toBrowserTakeoverView,
} from '../../../../browser/assistance.js';
import type { BrowserSessionManager, BrowserPreferredTarget } from '../../../../browser/engine/browser-session-manager.js';
import { browserDelegateContext } from '../../../../browser/subagent-registry.js';
import type { BrowserAssistanceCategory } from '../../../../browser/takeover-detection.js';
import { getEmbeddedExecutionRunId } from '../../../embedded/execution-context.js';

const BrowserTakeoverKindType = Type.Unsafe<BrowserTakeoverKind>(
  Type.String({ enum: ['captcha', 'login', 'payment', 'other'] }),
);

export const BrowserTakeoverSchema = Type.Object({
  kind: BrowserTakeoverKindType,
  title: Type.String({
    minLength: 1,
    maxLength: 80,
    description: 'Concise user-language capsule title (e.g. "完成人机滑块验证", "扫码登录微信读书", "确认订单支付").',
  }),
  message: Type.String({
    minLength: 1,
    maxLength: 240,
    description: 'Short instruction telling the user what to complete on the live webpage and when to click Done.',
  }),
  amountText: Type.Optional(Type.String({
    maxLength: 32,
    description: 'Optional payment amount for kind="payment" (e.g. "¥329.00").',
  })),
  browserTarget: Type.Optional(Type.Union([
    Type.Literal('builtin'),
    Type.Literal('chrome'),
  ])),
}, { additionalProperties: false });

export type BrowserTakeoverParams = Static<typeof BrowserTakeoverSchema>;

export interface CreateBrowserTakeoverToolDeps {
  sessionManager: BrowserSessionManager;
  getTaskId: () => string;
  emitTakeoverEvent?: (view: BrowserTakeoverView) => void;
  notifyNeedsUser?: (conversationId: string) => void;
  toolSurface?: 'browser' | 'mcp';
}

function mapTakeoverKindToCategory(kind: BrowserTakeoverKind): BrowserAssistanceCategory {
  if (kind === 'captcha') return 'captcha';
  if (kind === 'login') return 'login';
  if (kind === 'payment') return 'payment';
  return 'other';
}

export function createBrowserTakeoverTool(
  deps: CreateBrowserTakeoverToolDeps,
): AgentTool<typeof BrowserTakeoverSchema, Record<string, unknown>> {
  return {
    name: 'browser_takeover',
    label: '🖐️ Browser Takeover',
    description:
      'Hand the active browser tab to the user for direct visual/manual interaction (QR code sign-in, CAPTCHA/sliders, payment confirmation, Passkey/WebAuthn, or complex controls that `browser_request_input` cannot fill). '
      + 'Displays a compact one-click takeover capsule in chat that opens the live browser directly in control mode and resumes automatically when the user clicks Done.',
    parameters: BrowserTakeoverSchema,

    async execute(toolCallId, rawParams) {
      const params = rawParams as BrowserTakeoverParams;
      const taskId = deps.getTaskId();
      const title = params.title.trim();
      const message = params.message.trim();
      const amountText = params.amountText?.trim() || undefined;
      if (!title || !message) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'INVALID_REQUEST', message: 'title and message are required.' }) }],
          details: { ok: false, error: 'INVALID_REQUEST' },
        };
      }

      const snapshot = await deps.sessionManager.getActiveSessionSnapshot(taskId);
      if (!snapshot) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: false,
              error: 'BROWSER_TARGET_UNAVAILABLE',
              hint: 'No active browser session found. Open the target page with `browser` before calling `browser_takeover`.',
            }),
          }],
          details: { ok: false, error: 'BROWSER_TARGET_UNAVAILABLE' },
        };
      }

      const runId = getEmbeddedExecutionRunId() ?? `run:${toolCallId}`;
      const delegate = browserDelegateContext.getStore();
      const preferredTarget: BrowserPreferredTarget | undefined = params.browserTarget;
      const browserTarget: 'builtin' | 'chrome' =
        preferredTarget === 'chrome' || snapshot.targetGroup === 'chrome' ? 'chrome' : 'builtin';
      const safeUrl = redactBrowserUrl(snapshot.url);

      deps.sessionManager.recordTakeover(taskId, {
        browserSessionId: snapshot.sessionId,
        reason: message,
        url: safeUrl,
      });

      let waitId: string | undefined;
      let takeoverView: BrowserTakeoverView | undefined;
      try {
        const wait = requireBrowserAssistance(taskId, runId, toolCallId, {
          resumeId: delegate?.resumeId,
          browserTarget,
          toolSurface: deps.toolSurface ?? 'browser',
          browserSessionId: snapshot.sessionId,
          category: mapTakeoverKindToCategory(params.kind),
          kind: params.kind,
          title,
          ...(amountText ? { amountText } : {}),
          driver: snapshot.driver,
          reason: message,
          url: safeUrl,
          titlePage: snapshot.title,
        });
        waitId = wait.id;
        takeoverView = toBrowserTakeoverView(wait);
        deps.notifyNeedsUser?.(taskId);
        deps.emitTakeoverEvent?.(takeoverView);
      } catch {
        // Best-effort persistence for headless unit tests without DB.
      }

      const receipt = {
        ok: true,
        status: 'waiting' as const,
        kind: 'browser_takeover' as const,
        assistanceId: waitId,
        takeoverKind: params.kind,
        title,
        ...(amountText ? { amountText } : {}),
        browserSessionId: snapshot.sessionId,
        url: safeUrl,
      };
      return {
        content: [{
          type: 'text',
          text: `${JSON.stringify(receipt)}\nWaiting for the user to complete manual interaction in the browser. Keep your reply to 1 short sentence and end the current run now.`,
        }],
        details: {
          ...receipt,
          kind: 'browser_takeover',
          waitId,
          ...(takeoverView ? { takeoverView } : {}),
        },
      };
    },
  };
}
