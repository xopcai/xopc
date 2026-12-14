import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { computerUseManual, computerUseManualTopics } from '../../agent/tool-manuals/computer.js';
import { ComputerBatchSchema } from '../batch.js';
import { ComputerOperationError, type ComputerDiagnosticSchema } from '../errors.js';
import { parseComputerProgramArguments } from '../program-arguments.js';
import { executeComputerProgram } from '../program-runtime.js';

describe('UI-only QuickJS runtime', () => {
  it('runs sequential UI calls and keeps JSON state without a transcript store', async () => {
    const calls: string[] = [];
    const store = Object.create(null);
    const result = await executeComputerProgram(`
      const state = await ui.observe({});
      const target = await ui.resolve({snapshotId: state.snapshotId, role: 'AXButton', label: 'Test'});
      text(await ui.act({snapshotId: state.snapshotId, action: {kind: 'activate', ref: target.ref}}));
      store('counter', (load('counter') || 0) + 1);
      text(typeof process + '/' + typeof fetch + '/' + typeof require);
    `, async method => { calls.push(method); return method === 'observe' ? { snapshotId: 'one' } : { ref: 'current' }; }, store, new AbortController().signal);
    expect(result.status).toBe('program_completed');
    expect(result.output).toContain('undefined/undefined/undefined');
    expect(calls).toEqual(['observe', 'resolve', 'act']);
    expect(store.counter).toBe(1);
  });
  it('returns a bounded script error so the main model can correct its program', async () => {
    const result = await executeComputerProgram('missingVariable()', async () => ({}), {}, new AbortController().signal);
    expect(result).toMatchObject({ status: 'program_error', errorCode: 'COMPUTER_PROGRAM_FAILED' });
    expect(result.scriptErrorMessage).toContain('missingVariable');
    expect(result.scriptErrorMessage.length).toBeLessThanOrEqual(1000);
  });
  it('reports allowlisted UI fields and the accepted shape without echoing private keys or values', async () => {
    const schema = z.object({ snapshotId: z.string(), action: z.object({ keys: z.array(z.string()).min(1) }).strict() }).strict();
    let calls = 0;
    const result = await executeComputerProgram(`
      try { await ui.act({snapshotId:'private-snapshot', action:{keys:[]},
        target:'private-target', 'private-field-name':'private-value'}); } catch {}
      await ui.act({snapshotId:'fresh', action:{keys:['return']}});
    `, async (method, args) => {
      calls++;
      return parseComputerProgramArguments(method, schema, args);
    }, {}, new AbortController().signal);
    expect(result).toMatchObject({ status: 'program_error', errorCode: 'COMPUTER_INVALID_INPUT', scriptError: 'invalid_arguments' });
    expect(result.scriptErrorMessage).toContain('ui.act');
    expect(result.scriptErrorMessage).toContain('action.keys');
    expect(result.scriptErrorMessage).toContain('target is not supported');
    expect(result.scriptErrorMessage).toContain('{snapshotId, action, expect?, visualTransition?}');
    expect(JSON.stringify(result)).not.toContain('private-');
    expect(calls).toBe(1);
  });
  it('runs the documented worksheet address example with the current batch schema', async () => {
    const code = computerUseManual.match(/```js\n([\s\S]*?)\n```/)?.[1];
    expect(code).toBeDefined();
    const result = await executeComputerProgram(code!, async (method, args) => {
      if (method === 'observe') return { snapshotId: 'current' };
      expect(method).toBe('batch');
      expect(ComputerBatchSchema.parse(args)).toMatchObject({ snapshotId: 'current', steps: [
        { kind: 'action', action: { kind: 'typeText', text: 'B2:B30' }, target: { role: 'AXTextField', label: 'Worksheet address' } },
        { kind: 'action', action: { kind: 'pressKeys', keys: ['return'] } },
        { kind: 'observe', expect: { kind: 'text', text: 'Selected range B2:B30' } },
      ] });
      return { status: 'batch_completed' };
    }, {}, new AbortController().signal);
    expect(result).toMatchObject({ status: 'program_completed' });
    expect(result.output).toContain('batch_completed');
  });
  it('runs the compact exec topic manual example with the current batch schema', async () => {
    const code = computerUseManualTopics.exec.match(/```js\n([\s\S]*?)\n```/)?.[1];
    expect(code).toBeDefined();
    const result = await executeComputerProgram(code!, async (method, args) => {
      if (method === 'observe') return { snapshotId: 'current' };
      expect(method).toBe('batch');
      expect(ComputerBatchSchema.parse(args)).toMatchObject({ snapshotId: 'current', steps: [
        { kind: 'action', action: { kind: 'setValue', text: 'Q4 Report' }, target: { role: 'AXTextField', label: 'Title' } },
        { kind: 'action', action: { kind: 'activate' }, target: { role: 'AXButton', label: 'Save' } },
        { kind: 'observe', expect: { kind: 'text', text: 'Saved' } },
      ] });
      return { status: 'batch_completed' };
    }, {}, new AbortController().signal);
    expect(result).toMatchObject({ status: 'program_completed' });
    expect(result.output).toContain('batch_completed');
  });
  it('preserves a bounded native diagnostic for a failed UI call', async () => {
    const diagnostic: z.infer<typeof ComputerDiagnosticSchema> = { errorCode: 'COMPUTER_OBSERVATION_CHANGED', phase: 'dispatch',
      diagnosticId: 'f2e53b2d-19c2-4274-9e08-70a82d0694e7',
      stability: { stage: 'pre_dispatch', samples: 1, action: 'batch', changes: ['window_geometry'], changedElementIndices: [] } };
    const result = await executeComputerProgram('await ui.act({});', async () => {
      throw new ComputerOperationError(diagnostic);
    }, {}, new AbortController().signal);
    expect(result).toMatchObject({ status: 'program_error', errorCode: diagnostic.errorCode, diagnostic });
  });
  it('rejects parallel UI input before starting a second host operation', async () => {
    let calls = 0;
    const result = await executeComputerProgram(`await Promise.all([ui.observe({}), ui.act({})]);`,
      async (_method, _args, signal) => {
        calls++;
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        return {};
      }, {}, new AbortController().signal);
    expect(result.status).toBe('program_error');
    expect(calls).toBe(1);
  });
  it('does not let a script catch a native refusal and issue another input', async () => {
    let calls = 0;
    const result = await executeComputerProgram(`try { await ui.act({}); } catch {} await ui.act({});`,
      async () => { calls++; throw new Error('COMPUTER_DRIVER_CLICK_REFUSED'); }, {}, new AbortController().signal);
    expect(result.status).toBe('program_error');
    expect(calls).toBe(1);
  });
  it('interrupts CPU loops in the worker without blocking the Gateway', async () => {
    const result = await executeComputerProgram('while (true) {}', async () => ({}), {}, new AbortController().signal, 100);
    expect(result).toMatchObject({ status: 'program_error', scriptError: 'timeout' });
  });
  it('waits for cancellation of an unawaited host call and reports an incomplete program', async () => {
    let settled = false;
    const result = await executeComputerProgram('ui.observe({});', async (_method, _args, signal) => {
      await new Promise<void>(resolve => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', () => resolve(), { once: true });
      });
      settled = true;
      return {};
    }, {}, new AbortController().signal);
    expect(settled).toBe(true);
    expect(result.status).toBe('program_error');
  });
  it('preserves a real timeout while an awaited UI call is cancelled and waits for its cleanup', async () => {
    let settled = false;
    const store = { value: 'original' };
    const result = await executeComputerProgram(`store('value', 'changed'); await ui.observe({});`, async (_method, _args, signal) => {
      await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });
      settled = true; return {};
    }, store, new AbortController().signal, 500);
    expect(settled).toBe(true);
    expect(result).toMatchObject({ status: 'program_error', errorCode: 'COMPUTER_PROGRAM_FAILED', scriptError: 'timeout' });
    expect(store.value).toBe('original');
  });

});
