import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

import type {
  BrowserActionInput, BrowserControlResult, BrowserNode, BrowserObservation, BrowserRiskLevel,
} from '@xopcai/browser-control-contract';

import { verifyBrowserExpectation } from '../verification/expectation.js';

const turns = new AsyncLocalStorage<BrowserWriteGuard>();

const standaloneDelegations = new WeakMap<object, BrowserWriteGuard>();

/** Children share their parent turn. Standalone delegates can resume the same in-memory transcript. */
export function withBrowserWriteGuard<T>(fn: () => T, transcript?: object): T {
  const existing = turns.getStore() ?? (transcript && standaloneDelegations.get(transcript));
  const guard = existing ?? new BrowserWriteGuard();
  if (transcript && existing) guard.beginDelegation();
  if (transcript && !existing) standaloneDelegations.set(transcript, guard);
  return turns.run(guard, fn);
}

export function currentBrowserWriteGuard() {
  return turns.getStore();
}

function fingerprint(input: BrowserActionInput, before: BrowserObservation, target?: BrowserNode) {
  let intent: unknown;
  if (input.action === 'webmcp_call') intent = [input.toolName, input.args];
  else if (input.action === 'upload') intent = input.paths;
  else if (input.action === 'fill' && input.submit) intent = input.value;
  else if (input.action === 'click_at') intent = [input.x, input.y];
  else if (input.action === 'click' || (input.action === 'press' && input.key === 'Enter')) {
    if (!target || target.states.includes('get-form')) return;
    intent = 'activate';
  } else return;

  const identity = target && [target.role, target.name, target.description, target.href,
    target.states.filter(state => ['pressed', 'not-pressed', 'mixed-pressed', 'checked', 'selected'].includes(state))];
  const ambiguous = target && (!target.name || before.nodes.some(n => n !== target && n.role === target.role
    && n.name === target.name && n.description === target.description && n.href === target.href));
  const fields = before.nodes.filter(n => n.value !== undefined || ['checkbox', 'radio', 'switch'].includes(n.role))
    .map(n => [n.role, n.name, input.action === 'fill' && n === target ? input.value : n.value,
      n.states.filter(s => s === 'checked' || s === 'selected')]);
  const scope = [before.sessionId, before.tabId, before.url, identity, ambiguous ? target.ref : null, intent];
  const exact = createHash('sha256').update(JSON.stringify([scope, fields])).digest('hex');
  // After an ambiguous activation, changing a form field cannot undo the earlier submission.
  const control = intent === 'activate' ? createHash('sha256').update(JSON.stringify(scope)).digest('hex') : exact;
  const form = intent === 'activate' && target?.role === 'button' && fields.length
    ? createHash('sha256').update(JSON.stringify([before.sessionId, before.tabId, before.url, fields])).digest('hex')
    : undefined;
  return { exact, control, form };
}

function outcomeSignals(page: BrowserObservation) {
  return JSON.stringify(page.nodes.filter(n => n.role === 'status' || n.role === 'alert')
    .map(n => [n.role, n.name, n.value, n.description]));
}

/** A request or a changed page is evidence of dispatch, never proof of business success. */
export class BrowserWriteGuard {
  private lastForm?: string;
  private retainedForm?: string;

  beginDelegation() {
    this.retainedForm = this.lastForm;
  }

  private readonly pending = new Set<string>();
  private readonly attempts = new Map<string, number>();

  async run(
    input: BrowserActionInput, before: BrowserObservation | undefined, target: BrowserNode | undefined,
    risk: BrowserRiskLevel, execute: (onMutation?: () => void) => Promise<BrowserControlResult>,
    refresh: () => Promise<BrowserObservation>,
  ): Promise<BrowserControlResult> {
    const key = before && risk !== 'read' && fingerprint(input, before, target);
    if (!key || !before) {
      const result = await execute();
      if (result.ok && (input.action === 'fill' || input.action === 'select' || input.action === 'check')) {
        this.retainedForm = undefined;
      }
      return result;
    }
    if (this.pending.has(key.control)) return { ok: false, error: { code: 'EXPECTATION_FAILED',
      message: 'An identical action is in progress. No second action sent. Wait for the first result.' } };
    const previous = this.attempts.get(key.control) ?? this.attempts.get(key.exact);
    if (previous !== undefined && (turns.getStore() === this || Date.now() - previous < 120_000)) {
      const observation = await refresh();
      return { ok: false, error: { code: 'EXPECTATION_FAILED', observation,
        message: 'Repeat write withheld. No action sent. Check the refreshed state or a read-only source. If another write is needed, ask the user to confirm in a new turn.' } };
    }

    if (key.form && key.form === this.retainedForm) {
      this.retainedForm = undefined;
      const observation = await refresh();
      return { ok: false, error: { code: 'EXPECTATION_FAILED', observation,
        message: 'No action sent. This form still has the values used by the previous write. Check all populated inputs against the new request. Set changed values first, or continue if every value is intentional.' } };
    }

    const remember = (uncertain: boolean) => {
      this.lastForm = key.form;
      if (this.attempts.size >= 64) this.attempts.delete(this.attempts.keys().next().value!);
      this.attempts.set(uncertain ? key.control : key.exact, Date.now());
    };
    let sent = false;
    let result: BrowserControlResult;
    this.pending.add(key.control);
    try {
      result = await execute(() => { sent = true; });
    } catch (error) {
      if (sent || risk === 'external_effect' || risk === 'destructive') remember(true);
      throw error;
    } finally {
      this.pending.delete(key.control);
    }
    if (!sent && risk !== 'external_effect' && risk !== 'destructive' && input.action !== 'upload') return result;
    if (!result.ok) {
      if (!sent && !['TIMEOUT', 'EXPECTATION_FAILED', 'ABORTED'].includes(result.error.code)) return result;
      remember(true);
      return { ok: false, error: { ...result.error,
        message: result.error.message + ' Write may have been sent. Verify with a read before continuing. Do not replay.' } };
    }
    const after = result.receipt.observation;
    const expect = 'expect' in input ? input.expect : undefined;
    const mismatch = expect && after ? verifyBrowserExpectation(expect, after) : undefined;
    remember(Boolean(mismatch || (expect && !after)));
    if (mismatch) return { ok: false, error: { code: 'EXPECTATION_FAILED', observation: after,
      message: mismatch + ' Write may have been sent. Verify without replaying.' } };
    const writeEvidence = after && expect && verifyBrowserExpectation(expect, before) ? 'expectation_met'
      : after && (before.url !== after.url || before.textExcerpt !== after.textExcerpt || before.title !== after.title
        || outcomeSignals(before) !== outcomeSignals(after))
        ? 'page_changed' : 'unconfirmed';
    return { ok: true, receipt: { ...result.receipt, writeEvidence } };
  }
}
