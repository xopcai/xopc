import { randomUUID } from 'node:crypto';
import {
  EMBEDDED_BROWSER_PROTOCOL_VERSION,
  EMBEDDED_BROWSER_READ_ONLY_ACTIONS,
  type EmbeddedBrowserCommand,
  type EmbeddedBrowserGrantMode,
  type EmbeddedBrowserInput,
  type EmbeddedBrowserReply,
} from '@xopcai/browser-control-contract/embedded';
import {
  buildEmbeddedDomScript,
  type EmbeddedDomInspectResult,
  type EmbeddedDomObserveResult,
} from '@xopcai/browser-control-contract/observe-script';
import type {
  BrowserControlResult,
  BrowserNode,
  BrowserObservation,
  BrowserObservationChanges,
} from '@xopcai/browser-control-contract';

import { browserHttpUrl } from './url-policy.js';

export const EMBEDDED_ISOLATED_WORLD_ID = 999;

const DESTRUCTIVE_PATTERN = /\b(delete|remove|erase|destroy|cancel subscription|close account|terminate|revoke|purge)\b|(?:关闭账户|注销|删除|移除|清空|撤销|解绑)/i;
const EXTERNAL_EFFECT_PATTERN = /\b(send|submit|publish|post|pay|buy|purchase|checkout|place order|order|transfer|approve|merge|confirm|apply|save|reply)\b|(?:发送|提交|发布|支付|购买|下单|结算|转账|同意|审批|通过|合并|确认|确定|保存|回复)/i;

export interface EmbeddedTabTargetContext {
  tabId: string;
  contents: Electron.WebContents;
  documentGeneration: () => number;
  isNavigating: () => boolean;
  isGrantValid: () => { ok: true; epoch: number; origin: string; mode: EmbeddedBrowserGrantMode } | { ok: false; code: string; message: string };
  markProgrammaticNavigation: (url: string) => void;
}

interface ObservationCache {
  documentGeneration: number;
  documentId: string;
  revision: number;
  nodes: BrowserNode[];
}

function fail(
  code: Extract<BrowserControlResult, { ok: false }>['error']['code'],
  message: string,
  observation?: BrowserObservation,
): BrowserControlResult {
  return { ok: false, error: { code, message, ...(observation ? { observation } : {}) } };
}

function classifyEmbeddedActionRisk(
  input: EmbeddedBrowserInput,
  inspected?: EmbeddedDomInspectResult,
): 'read' | 'draft' | 'external_effect' | 'destructive' | 'sensitive' {
  if (input.action === 'observe' || input.action === 'resolve' || input.action === 'wait' || input.action === 'close' || input.action === 'navigate') {
    return 'read';
  }
  if (input.action === 'scroll') return 'read';
  if (input.action === 'fill') {
    if (inspected?.sensitive || inspected?.states?.includes('sensitive')) return 'sensitive';
    if (input.submit) return 'external_effect';
    return 'draft';
  }
  if (input.action === 'press') {
    if (input.key === 'Enter' && inspected?.states?.includes('submit')) return 'external_effect';
    return 'draft';
  }
  if (input.action === 'select' || input.action === 'check') {
    if (inspected?.sensitive || inspected?.states?.includes('sensitive')) return 'sensitive';
    return 'draft';
  }
  if (input.action === 'click') {
    if (inspected?.sensitive || inspected?.states?.includes('sensitive')) return 'sensitive';
    const label = `${inspected?.role ?? ''} ${inspected?.name ?? ''}`.trim();
    if (DESTRUCTIVE_PATTERN.test(label)) return 'destructive';
    if (inspected?.states?.includes('submit')) return 'external_effect';
    if (EXTERNAL_EFFECT_PATTERN.test(label)) return 'external_effect';
    return 'draft';
  }
  return 'draft';
}

function computeChanges(previous: BrowserNode[], next: BrowserNode[]): BrowserObservationChanges {
  const prevByRef = new Map(previous.map((n) => [n.ref, n]));
  const nextByRef = new Map(next.map((n) => [n.ref, n]));
  const added: BrowserNode[] = [];
  const changed: BrowserNode[] = [];
  const removed: string[] = [];

  for (const node of next) {
    const prev = prevByRef.get(node.ref);
    if (!prev) {
      added.push(node);
    } else if (
      prev.name !== node.name
      || prev.value !== node.value
      || prev.href !== node.href
      || prev.states.join(',') !== node.states.join(',')
    ) {
      changed.push(node);
    }
  }
  for (const prev of previous) {
    if (!nextByRef.has(prev.ref)) removed.push(prev.ref);
  }
  return { added, changed, removed };
}

function mapKeyToElectron(key: string): { keyCode: string; charText?: string } {
  const map: Record<string, string> = {
    Enter: 'Return',
    ' ': 'Space',
    Space: 'Space',
    Escape: 'Escape',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
  };
  const keyCode = map[key] ?? key;
  const charText = key.length === 1 ? key : key === 'Enter' ? '\r' : undefined;
  return { keyCode, charText };
}

export class EmbeddedBrowserNativeExecutor {
  private readonly caches = new Map<string, ObservationCache>();
  private readonly locks = new Set<string>();

  clearTab(tabId: string): void {
    this.caches.delete(tabId);
    this.locks.delete(tabId);
  }

  private async runDom<T>(wc: Electron.WebContents, op: Parameters<typeof buildEmbeddedDomScript>[0]): Promise<T> {
    if (wc.isDestroyed()) throw new Error('Browser tab is destroyed');
    const code = buildEmbeddedDomScript(op);
    const frameIsolated = (wc.mainFrame as unknown as {
      executeJavaScriptInIsolatedWorld?: (worldId: number, scripts: Array<{ code: string }>, userGesture?: boolean) => Promise<T>;
    } | null)?.executeJavaScriptInIsolatedWorld;
    if (typeof frameIsolated === 'function') {
      return await frameIsolated.call(wc.mainFrame, EMBEDDED_ISOLATED_WORLD_ID, [{ code }], false);
    }
    if (typeof wc.executeJavaScriptInIsolatedWorld === 'function') {
      return await wc.executeJavaScriptInIsolatedWorld(EMBEDDED_ISOLATED_WORLD_ID, [{ code }], false) as T;
    }
    throw new Error('Isolated world execution is unavailable on this WebContents');
  }

  private async observeInternal(
    ctx: EmbeddedTabTargetContext,
    grantId: string,
  ): Promise<BrowserObservation> {
    const raw = await this.runDom<EmbeddedDomObserveResult & { error?: string }>(ctx.contents, {
      op: 'observe',
      maxNodes: 200,
      maxTextLength: 240,
    });
    if (!raw || raw.error) {
      throw new Error(raw?.error || 'Failed to observe embedded page');
    }

    const generation = ctx.documentGeneration();
    const existing = this.caches.get(ctx.tabId);
    const sameDoc = existing && existing.documentGeneration === generation;
    const documentId = sameDoc ? existing.documentId : `${ctx.tabId}:g${generation}:${randomUUID().slice(0, 8)}`;
    const revision = sameDoc ? existing.revision + 1 : 1;
    const changes = sameDoc ? computeChanges(existing.nodes, raw.nodes) : { added: raw.nodes, changed: [], removed: [] };

    this.caches.set(ctx.tabId, {
      documentGeneration: generation,
      documentId,
      revision,
      nodes: raw.nodes,
    });

    if (raw.nodes.length === 0 && raw.hasCrossOriginFrames && raw.mainFrameBodyTextLength < 40) {
      throw Object.assign(
        new Error('This page renders its main interface inside a cross-origin iframe, which embedded tab control does not inspect. Ask the user to take over this step.'),
        { browserErrorCode: 'UNSUPPORTED_PAGE' as const },
      );
    }

    return {
      sessionId: grantId,
      tabId: ctx.tabId,
      revision,
      documentId,
      url: raw.url,
      title: raw.title,
      ...(raw.focused ? { focused: raw.focused } : {}),
      nodes: raw.nodes,
      changes,
      ...(raw.omittedNodeCount > 0
        ? { truncation: { omittedNodeCount: raw.omittedNodeCount, visualOmitted: false, changesOmitted: false } }
        : {}),
    };
  }

  private async dispatchHover(wc: Electron.WebContents, x: number, y: number): Promise<void> {
    const zoom = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
    const px = Math.max(0, Math.round(x * zoom));
    const py = Math.max(0, Math.round(y * zoom));
    wc.sendInputEvent({ type: 'mouseMove', x: px, y: py });
  }

  private async dispatchClick(wc: Electron.WebContents, x: number, y: number): Promise<void> {
    const zoom = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
    const px = Math.max(0, Math.round(x * zoom));
    const py = Math.max(0, Math.round(y * zoom));
    wc.sendInputEvent({ type: 'mouseMove', x: px, y: py });
    wc.sendInputEvent({ type: 'mouseDown', x: px, y: py, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: px, y: py, button: 'left', clickCount: 1 });
  }

  private async dispatchKey(wc: Electron.WebContents, key: string): Promise<void> {
    const { keyCode, charText } = mapKeyToElectron(key);
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (charText) {
      wc.sendInputEvent({ type: 'char', keyCode: charText });
    }
    wc.sendInputEvent({ type: 'keyUp', keyCode });
  }

  private async waitForLoad(wc: Electron.WebContents, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (!wc.isLoading()) return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        wc.removeListener('did-stop-loading', onDone);
        wc.removeListener('did-fail-load', onDone);
        wc.removeListener('destroyed', onDestroyed);
        signal?.removeEventListener('abort', onAbort);
      };
      const onDone = () => { cleanup(); resolve(); };
      const onDestroyed = () => { cleanup(); reject(new Error('Tab closed during navigation')); };
      const onAbort = () => { cleanup(); reject(new Error('Navigation aborted')); };
      const timer = setTimeout(() => { cleanup(); resolve(); }, timeoutMs);
      wc.once('did-stop-loading', onDone);
      wc.once('did-fail-load', onDone);
      wc.once('destroyed', onDestroyed);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async execute(
    ctx: EmbeddedTabTargetContext,
    command: EmbeddedBrowserCommand,
    signal?: AbortSignal,
  ): Promise<EmbeddedBrowserReply> {
    const startedAt = Date.now();
    const checkGrant = () => {
      const valid = ctx.isGrantValid();
      if (!valid.ok) return valid;
      if (valid.epoch !== command.epoch) {
        return { ok: false as const, code: 'DRIVER_UNAVAILABLE', message: 'Embedded tab authorization epoch changed. Re-authorize before continuing.' };
      }
      if (valid.mode === 'read' && !EMBEDDED_BROWSER_READ_ONLY_ACTIONS.has(command.input.action)) {
        return { ok: false as const, code: 'INVALID_INPUT', message: 'This embedded tab is authorized in read-only mode.' };
      }
      return valid;
    };

    const preCheck = checkGrant();
    if (!preCheck.ok) {
      return {
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        dispatch: 'notStarted',
        epoch: command.epoch,
        documentGeneration: ctx.documentGeneration(),
        result: fail(preCheck.code === 'INVALID_INPUT' ? 'INVALID_INPUT' : 'DRIVER_UNAVAILABLE', preCheck.message),
      };
    }

    if (command.input.action === 'close') {
      this.caches.delete(ctx.tabId);
      return {
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        dispatch: 'completed',
        epoch: preCheck.epoch,
        documentGeneration: ctx.documentGeneration(),
        result: { ok: true, receipt: { action: 'close', risk: 'read', durationMs: 0, verified: true } },
      };
    }

    if (this.locks.has(ctx.tabId)) {
      return {
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        dispatch: 'notStarted',
        epoch: preCheck.epoch,
        documentGeneration: ctx.documentGeneration(),
        result: fail('INVALID_INPUT', 'This embedded browser tab is already executing an action.'),
      };
    }
    if (ctx.isNavigating()) {
      return {
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        dispatch: 'notStarted',
        epoch: preCheck.epoch,
        documentGeneration: ctx.documentGeneration(),
        result: fail('STALE_OBSERVATION', 'The page is currently navigating. Wait and observe again once loading completes.'),
      };
    }

    this.locks.add(ctx.tabId);
    let writeDispatched = false;
    try {
      const input = command.input;
      if (input.action === 'observe') {
        const observation = await this.observeInternal(ctx, command.grantId);
        const post = checkGrant();
        if (!post.ok) {
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'notStarted',
            epoch: command.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail('DRIVER_UNAVAILABLE', post.message),
          };
        }
        return {
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          dispatch: 'completed',
          epoch: post.epoch,
          documentGeneration: ctx.documentGeneration(),
          result: { ok: true, receipt: { action: 'observe', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation } },
        };
      }

      if (input.action === 'navigate') {
        let normalizedUrl: string;
        try {
          normalizedUrl = browserHttpUrl(input.url);
        } catch (error) {
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'notStarted',
            epoch: preCheck.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail('BLOCKED_URL', error instanceof Error ? error.message : 'Invalid URL'),
          };
        }
        if (new URL(normalizedUrl).origin !== preCheck.origin) {
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'notStarted',
            epoch: preCheck.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail(
              'POLICY_REQUIRES_USER',
              `Cross-origin navigation to ${new URL(normalizedUrl).origin} is blocked for this grant (${preCheck.origin}). Call request_user so the user can confirm switching sites or navigate manually.`,
            ),
          };
        }
        writeDispatched = true;
        ctx.markProgrammaticNavigation(normalizedUrl);
        await ctx.contents.loadURL(normalizedUrl);
        await this.waitForLoad(ctx.contents, 12_000, signal);
        const post = checkGrant();
        if (!post.ok) {
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'unknown',
            epoch: command.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail('DRIVER_UNAVAILABLE', `${post.message} Navigation state is unconfirmed; do not auto-retry without observing first.`),
          };
        }
        const observation = await this.observeInternal(ctx, command.grantId);
        return {
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          dispatch: 'completed',
          epoch: post.epoch,
          documentGeneration: ctx.documentGeneration(),
          result: { ok: true, receipt: { action: 'navigate', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation } },
        };
      }

      if (input.action === 'resolve') {
        const resolved = await this.runDom<{ matches: number; node?: BrowserNode }>(ctx.contents, {
          op: 'resolve',
          target: input.semanticTarget,
        });
        if (resolved.matches !== 1 || !resolved.node) {
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'completed',
            epoch: preCheck.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail('TARGET_NOT_FOUND', `Semantic target must match exactly one element; matched ${resolved.matches}.`),
          };
        }
        const observation = await this.observeInternal(ctx, command.grantId);
        return {
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          dispatch: 'completed',
          epoch: preCheck.epoch,
          documentGeneration: ctx.documentGeneration(),
          result: { ok: true, receipt: { action: 'resolve', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation } },
        };
      }

      if (
        input.action === 'click_at'
        || input.action === 'hover_at'
        || input.action === 'drag'
        || input.action === 'history'
        || input.action === 'extract'
      ) {
        return {
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          dispatch: 'notStarted',
          epoch: preCheck.epoch,
          documentGeneration: ctx.documentGeneration(),
          result: fail('INVALID_INPUT', `Action "${input.action}" is not supported in embedded tab control.`),
        };
      }

      // All remaining actions require matching latest observation revision & document generation.
      const cache = this.caches.get(ctx.tabId);
      if (!cache || cache.revision !== input.revision || cache.documentGeneration !== ctx.documentGeneration()) {
        const fresh = await this.observeInternal(ctx, command.grantId).catch(() => undefined);
        return {
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          dispatch: 'notStarted',
          epoch: preCheck.epoch,
          documentGeneration: ctx.documentGeneration(),
          result: fail('STALE_OBSERVATION', 'The page changed since the last observation. Use the latest revision and refs.', fresh),
        };
      }

      let inspected: EmbeddedDomInspectResult | undefined;
      const ref = 'ref' in input ? input.ref : undefined;
      if (ref) {
        inspected = await this.runDom<EmbeddedDomInspectResult>(ctx.contents, {
          op: 'inspect',
          ref,
          scrollIntoView: true,
          forAction: input.action === 'wait' ? undefined : input.action,
        });
        if (!inspected?.found) {
          const reason = inspected?.reason ?? 'not_found';
          const code = reason === 'sensitive' ? 'POLICY_REQUIRES_USER' : reason === 'disabled' ? 'INVALID_INPUT' : 'TARGET_NOT_FOUND';
          const msg = reason === 'sensitive'
            ? 'Target is a protected/sensitive input (password, OTP, payment, or file). Call request_user so the user can enter it manually.'
            : reason === 'obstructed'
              ? `Target ${ref} is covered by another element (${inspected?.obstructingTag ?? 'overlay'}). Re-observe the page.`
              : `Target ${ref} is unavailable (${reason}).`;
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'notStarted',
            epoch: preCheck.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail(code, msg),
          };
        }
      }

      const risk = classifyEmbeddedActionRisk(input, inspected);
      if (risk === 'destructive' || risk === 'external_effect' || risk === 'sensitive') {
        return {
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          dispatch: 'notStarted',
          epoch: preCheck.epoch,
          documentGeneration: ctx.documentGeneration(),
          result: fail(
            'POLICY_REQUIRES_USER',
            `High-impact action (${risk}) on "${inspected?.name || ref || input.action}" is blocked in embedded tab mode. Call request_user so the user can review and complete this step manually.`,
          ),
        };
      }

      if (input.action === 'click' && inspected?.href) {
        try {
          const targetOrigin = new URL(inspected.href).origin;
          if (targetOrigin !== preCheck.origin) {
            return {
              version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
              dispatch: 'notStarted',
              epoch: preCheck.epoch,
              documentGeneration: ctx.documentGeneration(),
              result: fail(
                'POLICY_REQUIRES_USER',
                `Clicking this link navigates cross-origin to ${targetOrigin} (grant origin: ${preCheck.origin}). Call request_user so the user can confirm or open it.`,
              ),
            };
          }
        } catch {
          /* Non-URL href handled by browser navigation guard. */
        }
      }

      if (input.action === 'scroll') {
        await this.runDom(ctx.contents, { op: 'scroll', ref: input.ref, deltaY: input.deltaY });
      } else if (input.action === 'wait') {
        const deadline = Date.now() + Math.min(Math.max(input.timeoutMs ?? 3000, 100), 15_000);
        let satisfied = false;
        while (Date.now() <= deadline) {
          if (signal?.aborted || !checkGrant().ok) break;
          const status = await this.runDom<{ satisfied: boolean }>(ctx.contents, {
            op: 'check_wait',
            condition: input.condition,
            value: input.value,
            ref: input.ref,
          });
          if (status.satisfied) {
            satisfied = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 150));
        }
        if (!satisfied) {
          const obs = await this.observeInternal(ctx, command.grantId).catch(() => undefined);
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'completed',
            epoch: preCheck.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail('TIMEOUT', `Wait condition "${input.condition}" did not complete in time.`, obs),
          };
        }
      } else if (input.action === 'click') {
        writeDispatched = true;
        await this.dispatchClick(ctx.contents, inspected!.center!.x, inspected!.center!.y);
      } else if (input.action === 'hover') {
        await this.dispatchHover(ctx.contents, inspected!.center!.x, inspected!.center!.y);
      } else if (input.action === 'check') {
        if (Boolean(inspected?.checked) !== input.checked) {
          writeDispatched = true;
          await this.dispatchClick(ctx.contents, inspected!.center!.x, inspected!.center!.y);
        }
      } else if (input.action === 'fill') {
        writeDispatched = true;
        const prepared = await this.runDom<{ ok: boolean; reason?: string }>(ctx.contents, {
          op: 'prepare_fill',
          ref: input.ref,
        });
        if (!prepared?.ok) {
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'notStarted',
            epoch: preCheck.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail(prepared?.reason === 'sensitive' ? 'POLICY_REQUIRES_USER' : 'TARGET_NOT_FOUND', `Cannot fill ${input.ref} (${prepared?.reason ?? 'unavailable'}).`),
          };
        }
        if (input.value.length > 0) {
          await ctx.contents.insertText(input.value);
        }
      } else if (input.action === 'select') {
        writeDispatched = true;
        const applied = await this.runDom<{ ok: boolean; reason?: string }>(ctx.contents, {
          op: 'apply_select',
          ref: input.ref,
          value: input.value,
        });
        if (!applied?.ok) {
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'notStarted',
            epoch: preCheck.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail('TARGET_NOT_FOUND', `Could not select "${input.value}" on ${input.ref} (${applied?.reason ?? 'unavailable'}).`),
          };
        }
      } else if (input.action === 'press') {
        writeDispatched = true;
        if (inspected?.center) {
          await this.dispatchClick(ctx.contents, inspected.center.x, inspected.center.y);
        }
        await this.dispatchKey(ctx.contents, input.key);
      }

      // Brief settle window for SPA state updates or navigation start.
      await new Promise((r) => setTimeout(r, 180));
      if (ctx.contents.isLoading()) {
        await this.waitForLoad(ctx.contents, 8_000, signal);
      }

      const postCheck = checkGrant();
      if (!postCheck.ok || signal?.aborted) {
        return {
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          dispatch: writeDispatched ? 'unknown' : 'notStarted',
          epoch: command.epoch,
          documentGeneration: ctx.documentGeneration(),
          result: writeDispatched
            ? {
                ok: false,
                error: {
                  code: signal?.aborted ? 'ABORTED' : 'DRIVER_UNAVAILABLE',
                  message: `${postCheck.ok ? 'Operation aborted' : postCheck.message} The write action was already dispatched and its outcome is unknown — do NOT automatically retry; ask the user to inspect the page first.`,
                },
              }
            : fail(signal?.aborted ? 'ABORTED' : 'DRIVER_UNAVAILABLE', postCheck.ok ? 'Operation aborted.' : postCheck.message),
        };
      }

      const observation = await this.observeInternal(ctx, command.grantId);
      if ('expect' in input && input.expect) {
        const exp = await this.runDom<{ ok: boolean; detail?: string }>(ctx.contents, {
          op: 'read_expectation',
          ...input.expect,
        });
        if (!exp?.ok) {
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            dispatch: 'completed',
            epoch: postCheck.epoch,
            documentGeneration: ctx.documentGeneration(),
            result: fail('EXPECTATION_FAILED', exp?.detail || 'Post-action expectation was not satisfied.', observation),
          };
        }
      }

      return {
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        dispatch: 'completed',
        epoch: postCheck.epoch,
        documentGeneration: ctx.documentGeneration(),
        result: {
          ok: true,
          receipt: {
            action: input.action,
            risk,
            durationMs: Date.now() - startedAt,
            verified: true,
            businessOutcome: 'verified',
            observation,
          },
        },
      };
    } catch (error) {
      const code = (error as { browserErrorCode?: Extract<BrowserControlResult, { ok: false }>['error']['code'] })?.browserErrorCode
        ?? (signal?.aborted ? 'ABORTED' : 'DRIVER_UNAVAILABLE');
      const message = error instanceof Error ? error.message : String(error);
      return {
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        dispatch: writeDispatched ? 'unknown' : 'notStarted',
        epoch: command.epoch,
        documentGeneration: ctx.documentGeneration(),
        result: fail(
          code,
          writeDispatched
            ? `${message} (Write action outcome is unknown; do not auto-retry without observing the page.)`
            : message,
        ),
      };
    } finally {
      this.locks.delete(ctx.tabId);
    }
  }
}
