import { z } from 'zod';
import type { ComputerAction, ComputerObservation, ComputerReceipt } from '@xopcai/computer-control-contract';

export const ComputerExpectationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string().min(1).max(1000) }).strict(),
  z.object({ kind: z.literal('field'), label: z.string().min(1).max(300), value: z.string().max(4000) }).strict(),
  z.object({ kind: z.literal('fieldRef'), ref: z.string().min(1).max(200), value: z.string().max(4000),
    focused: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('selected'), label: z.string().min(1).max(300) }).strict(),
  z.object({ kind: z.literal('elementExists'), role: z.string().min(1).max(100), label: z.string().min(1).max(300) }).strict(),
]);
export type ComputerExpectation = z.infer<typeof ComputerExpectationSchema>;
export type ComputerVerification = { status: 'satisfied' | 'not_met' | 'unavailable'; source: 'accessibility'; scope: 'expectation'; preexisting?: boolean };

export function verifyComputerFieldRef(expectation: Extract<ComputerExpectation, { kind: 'fieldRef' }>,
  elements: Array<Record<string, unknown>>): ComputerVerification {
  const matches = elements.filter(element => element.ref === expectation.ref);
  const field = matches.length === 1 ? matches[0] : undefined;
  const status = !field || !['AXTextField', 'AXTextArea', 'AXComboBox'].includes(String(field.role))
    || field.inputAllowed !== true || field.enabled !== true || field.password !== false
    || field.readOnly !== false || field.inWebContent !== false || field.offscreen !== false
    || typeof field.value !== 'string' || (expectation.focused !== undefined && typeof field.focused !== 'boolean')
    ? 'unavailable'
    : field.value === expectation.value && (expectation.focused === undefined || field.focused === expectation.focused)
      ? 'satisfied' : 'not_met';
  return { status, source: 'accessibility', scope: 'expectation' };
}

/** Verify only caller-specified conditions against scoped native evidence, never model prose. */
export function verifyComputerExpectation(expectation: ComputerExpectation | undefined, observation?: ComputerObservation, before?: ComputerObservation): ComputerVerification | undefined {
  if (!expectation) return;
  const result = (status: ComputerVerification['status']): ComputerVerification => ({ status, source: 'accessibility', scope: 'expectation' });
  if (expectation.kind === 'fieldRef') return result('unavailable');
  if (!observation) return result('unavailable');
  try {
    const data = JSON.parse(observation.summary);
    if (!Array.isArray(data.elements) || !data.elements.some((e: Record<string, unknown>) => e.role === 'AXWindow')) return result('unavailable');
    if (expectation.kind === 'text') {
      const evidence = [data.text, ...data.elements.filter((e: Record<string, unknown>) =>
        ['AXTextField', 'AXTextArea'].includes(String(e.role)) && e.in_web_content !== true).map((e: Record<string, unknown>) => e.value)]
        .filter((text): text is string => typeof text === 'string' && text.length > 0);
      if (!evidence.length) return result('unavailable');
      const verification = result(evidence.some(text => text.includes(expectation.text)) ? 'satisfied' : data.truncated ? 'unavailable' : 'not_met');
      if (verification.status === 'satisfied' && before && verifyComputerExpectation(expectation, before)?.status === 'satisfied') verification.preexisting = true;
      return verification;
    }
    if (expectation.kind === 'selected') {
      if (data.truncated === true) return result('unavailable');
      const candidates = data.elements.filter((e: Record<string, unknown>) => e.label === expectation.label && typeof e.selected === 'boolean');
      if (candidates.length !== 1) return result('unavailable');
      return result(candidates[0].selected ? 'satisfied' : 'not_met');
    }
    if (expectation.kind === 'elementExists') {
      const found = data.elements.some((e: Record<string, unknown>) =>
        e.role === expectation.role && e.label === expectation.label && e.enabled !== false);
      return result(found ? 'satisfied' : data.truncated ? 'unavailable' : 'not_met');
    }
    const fields = data.elements.filter((e: Record<string, unknown>) => ['AXTextField', 'AXTextArea'].includes(String(e.role)) && e.label === expectation.label);
    if (fields.length !== 1 || typeof fields[0].value !== 'string' || fields[0].in_web_content === true) return result('unavailable');
    if (data.truncated === true && !(data.platform === 'win32' && fields[0].inputAllowed === true && fields[0].fieldLabelUnique === true)) return result('unavailable');
    if (fields[0].inputAllowed === false || fields[0].enabled === false) return result('unavailable');
    return result(fields[0].value === expectation.value ? 'satisfied' : 'not_met');
  } catch { return result('unavailable'); }
}

export interface ComputerHistoryEntry {
  goal: string;
  action: ComputerAction['kind'];
  actionPreview: string;
  dispatch: ComputerReceipt['dispatch'];
  outcome: ComputerReceipt['outcome'];
  after: string;
  afterStateDigest?: string;
  verification?: ComputerVerification;
}

export interface ComputerObservationNote {
  kind: 'requirement' | 'progress';
  text: string;
  step: number;
}

/**
 * Session-local bounded state:
 * - Detects both consecutive identical no-progress actions AND N-step (2..6) oscillation cycles (A->B->A->B).
 * - Retains bounded cross-window observation memory (max 6 notes: 3 requirement + 3 progress).
 */
export class ComputerTaskState {
  readonly history: ComputerHistoryEntry[] = [];
  readonly notes: ComputerObservationNote[] = [];
  private repeated?: { key: string; count: number };
  private stepCount = 0;
  private readonly trajectory: Array<{ stateDigest: string; actionSignature: string }> = [];

  private signature(action: ComputerAction): string {
    return JSON.stringify(action);
  }

  assertProgress(action: ComputerAction, observation: ComputerObservation): void {
    if (action.kind === 'wait') return;
    const digest = observation.layoutDigest ?? observation.stateDigest;
    const actionSig = this.signature(action);
    const key = JSON.stringify([actionSig, digest]);
    if (this.repeated?.key === key && this.repeated.count >= 2) throw new Error('COMPUTER_NO_PROGRESS');

    // N-step oscillation cycle detection (periods 2..6): if the exact (state, action) pair
    // has already been executed twice within the last 12 transitions, stop and force replanning.
    const recent = this.trajectory.slice(-12);
    const hits = recent.filter((entry) => entry.stateDigest === digest && entry.actionSignature === actionSig).length;
    if (hits >= 2) {
      throw new Error('COMPUTER_NO_PROGRESS');
    }
  }

  addNote(kind: 'requirement' | 'progress', text: string): void {
    const trimmed = text.trim().slice(0, 600);
    if (!trimmed) return;
    if (this.notes.some((n) => n.kind === kind && n.text === trimmed)) return;
    const sameKind = this.notes.filter((n) => n.kind === kind);
    if (sameKind.length >= 3) {
      const oldestIdx = this.notes.findIndex((n) => n.kind === kind);
      if (oldestIdx >= 0) this.notes.splice(oldestIdx, 1);
    }
    this.notes.push({ kind, text: trimmed, step: this.stepCount });
  }

  record(goal: string, action: ComputerAction, before: ComputerObservation, receipt: ComputerReceipt,
    after?: ComputerObservation, verification?: ComputerVerification): void {
    if (receipt.dispatch !== 'completed') return;
    this.stepCount++;
    const beforeDigest = before.layoutDigest ?? before.stateDigest;
    const afterDigest = after?.layoutDigest ?? after?.stateDigest;
    const actionSig = this.signature(action);
    const key = JSON.stringify([actionSig, beforeDigest]);
    if (action.kind !== 'wait') {
      this.trajectory.push({ stateDigest: beforeDigest, actionSignature: actionSig });
      if (this.trajectory.length > 24) this.trajectory.shift();
      if (afterDigest === beforeDigest) {
        this.repeated = { key, count: this.repeated?.key === key ? this.repeated.count + 1 : 1 };
      } else {
        this.repeated = undefined;
      }
    }
    this.history.push({
      goal: goal.slice(0, 1000), action: action.kind, actionPreview: JSON.stringify(action).slice(0, 1000),
      dispatch: receipt.dispatch, outcome: receipt.outcome, after: (after?.summary ?? '').slice(0, 2000),
      ...(after ? { afterStateDigest: afterDigest } : {}), verification,
    });
    if (this.history.length > 6) this.history.shift();
  }

  clear(): void {
    this.history.length = 0;
    this.notes.length = 0;
    this.trajectory.length = 0;
    this.repeated = undefined;
    this.stepCount = 0;
  }
}
