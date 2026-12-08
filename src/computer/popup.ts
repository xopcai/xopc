import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

import type { ComputerProgramHost } from './program-runtime.js';
import { parseComputerProgramArguments } from './program-arguments.js';

const Input = z.object({ snapshotId: z.string().min(1).max(200), ref: z.string().min(1).max(200),
  label: z.string().min(1).max(300) }).strict();
const Element = z.object({ ref: z.string(), role: z.string(), label: z.string().optional(), value: z.unknown().optional(),
  enabled: z.boolean().optional(), in_web_content: z.boolean().optional(), parent_index: z.string().optional(),
  element_index: z.string().optional(), semanticActions: z.array(z.string()).optional() });
const State = z.object({ snapshotId: z.string(), truncated: z.literal(false), elements: z.array(Element) }).passthrough();

function unique<T>(items: T[]): T | undefined { return items.length === 1 ? items[0] : undefined; }
function nativeActivation(e: z.infer<typeof Element>): boolean {
  return e.enabled !== false && e.in_web_content !== true && e.semanticActions?.includes('activate') === true;
}

/** Reuses the normal action and observation paths, including each dispatch's policy checks. */
export async function selectNativeOption(args: unknown, host: ComputerProgramHost, options: {
  signal: AbortSignal; remainingInputs: number; state: (id: string) => unknown;
}) {
  const input = parseComputerProgramArguments('selectOption', Input, args);
  let observed = options.state(input.snapshotId);
  const finish = (status: 'selected' | 'observation_required') => ({ ...observed as object, status });
  const initial = State.safeParse(observed);
  if (!initial.success) return finish('observation_required');
  const popup = unique(initial.data.elements.filter(e => e.ref === input.ref && e.role === 'AXPopUpButton'));
  if (!popup?.label || !popup.element_index || !nativeActivation(popup) ||
    initial.data.elements.filter(e => e.role === 'AXPopUpButton' && e.label === popup.label).length !== 1) {
    return finish('observation_required');
  }
  const inspect = () => {
    const state = State.safeParse(observed);
    if (!state.success) return;
    const control = unique(state.data.elements.filter(e => e.role === 'AXPopUpButton' && e.label === popup.label));
    if (!control?.element_index || !nativeActivation(control)) return;
    const menus = state.data.elements.filter(e => e.role === 'AXMenu' && e.parent_index === control.element_index);
    return { state: state.data, control, menus };
  };
  const activate = async (snapshotId: string, ref: string) => {
    observed = await host('act', { snapshotId, action: { kind: 'activate', ref } }, options.signal);
  };
  const waitUntil = async <T>(read: () => T | undefined): Promise<T | undefined> => {
    const deadline = Date.now() + 2000;
    for (let sample = 0; sample < 8; sample++) {
      options.signal.throwIfAborted();
      const result = read();
      if (result !== undefined || !inspect() || Date.now() >= deadline || sample === 7) return result;
      await delay(Math.min(25 * 2 ** Math.min(sample, 3), Math.max(0, deadline - Date.now())), undefined, { signal: options.signal });
      observed = await host('observe', {}, options.signal);
    }
  };

  const start = inspect();
  if (!start || start.menus.length > 1) return finish('observation_required');
  if (!start.menus.length && popup.value === input.label) return finish('selected');
  if (options.remainingInputs < (start.menus.length ? 1 : 2)) throw new Error('COMPUTER_ACTION_BUDGET');
  if (!start.menus.length) await activate(input.snapshotId, input.ref);
  const open = start.menus.length ? start : await waitUntil(() => {
    const state = inspect();
    return state?.menus.length ? state : undefined;
  });
  if (!open) return finish('observation_required');
  const menu = unique(open.menus);
  if (!menu?.element_index || menu.in_web_content === true || menu.enabled === false) return finish('observation_required');
  const choice = unique(open.state.elements.filter(e => e.role === 'AXMenuItem' && e.label === input.label && e.parent_index === menu.element_index));
  if (!choice || !nativeActivation(choice)) return finish('observation_required');
  await activate(open.state.snapshotId, choice.ref);
  const selected = await waitUntil(() => {
    const state = inspect();
    return state?.control.value === input.label && !state.menus.length ? state : undefined;
  });
  return finish(selected ? 'selected' : 'observation_required');
}
