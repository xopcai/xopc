/**
 * Deterministic React Fiber commit & render probe for Vitest/jsdom regression gates.
 *
 * IMPORTANT: This module MUST NOT have any runtime imports from `react` or `react-dom`.
 * Import it BEFORE `'react'` and `'react-dom/client'` in test files so React 19
 * captures `globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__` at module evaluation time.
 */

export const COMMIT_FLOOR = 1;
export const RENDER_FLOOR = 5;

const PERFORMED_WORK_FLAG = 1;
const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]);
const PROBE_INSTALLED = Symbol.for('xopc.reactRenderProbeInstalled');
const HOOK_STATE_KEY = Symbol.for('xopc.reactRenderProbeState');

export interface FiberTypeLike {
  displayName?: string;
  name?: string;
  type?: FiberTypeLike;
  render?: FiberTypeLike;
}

export interface FiberHookLike {
  memoizedState: unknown;
  queue: unknown;
  next: FiberHookLike | null;
}

export interface FiberNodeLike {
  tag: number;
  flags: number;
  type: FiberTypeLike | string | null;
  child: FiberNodeLike | null;
  sibling: FiberNodeLike | null;
  alternate: FiberNodeLike | null;
  memoizedProps: Record<string, unknown> | null;
  memoizedState: FiberHookLike | null;
}

export interface FiberRootLike {
  current: FiberNodeLike | null;
}

export interface ReactDevToolsHookLike {
  supportsFiber: boolean;
  isDisabled: boolean;
  renderers: Map<number, unknown>;
  inject: (renderer: unknown) => number;
  onCommitFiberRoot: (id: number, root: FiberRootLike, ...rest: unknown[]) => void;
  onCommitFiberUnmount: (...args: unknown[]) => void;
  onPostCommitFiberRoot: (...args: unknown[]) => void;
  onScheduleFiberRoot: (...args: unknown[]) => void;
  checkDCE: (...args: unknown[]) => void;
  [PROBE_INSTALLED]?: boolean;
  [HOOK_STATE_KEY]?: ProbeSharedState;
}

export interface NamedCount {
  name: string;
  count: number;
}

export interface RenderProbeReading {
  commits: number;
  renders: number;
  top: NamedCount[];
  causes: NamedCount[];
  slots: string[];
  countsByName: Record<string, number>;
  causesByKey: Record<string, number>;
}

export interface RenderBudget {
  maxCommits: number;
  maxRenders: number;
  maxByComponent?: Record<string, number>;
  forbiddenCauses?: ReadonlyArray<string | RegExp>;
}

export interface RenderBudgetEvaluation {
  ok: boolean;
  label: string;
  reading: RenderProbeReading;
  violations: string[];
}

export interface ReactRenderProbe {
  start: (slotNames?: readonly string[]) => void;
  stop: () => RenderProbeReading;
  measure: <T>(fn: () => T, slotNames?: readonly string[]) => { result: T; reading: RenderProbeReading };
  measureAsync: <T>(
    fn: () => Promise<T>,
    slotNames?: readonly string[],
  ) => Promise<{ result: T; reading: RenderProbeReading }>;
}

interface ActiveRunState {
  on: boolean;
  commits: number;
  counts: Map<string, number>;
  causes: Map<string, number>;
  slotNames: readonly string[];
  slots: string[];
}

interface ProbeSharedState {
  active: ActiveRunState | null;
}

const DEVTOOLS_HOOK_KEY = '__REACT_DEVTOOLS_GLOBAL_HOOK__';

function nameOf(fiber: FiberNodeLike): string | null {
  const type = fiber.type;
  if (!type || typeof type === 'string') return null;
  const inner = type.type ?? type.render ?? type;
  const raw = type.displayName || inner.displayName || inner.name || '';
  const cleaned = raw.replace(/^(Forget\(|Memo\()+|\)+$/g, '');
  return cleaned || null;
}

function isEffectValue(value: unknown): boolean {
  return (
    value !== null
    && typeof value === 'object'
    && 'create' in value
    && 'deps' in value
    && 'tag' in value
  );
}

function changedStateSlot(previous: FiberNodeLike, next: FiberNodeLike): number {
  let a = previous.memoizedState;
  let b = next.memoizedState;
  for (let slot = 0; a && b && slot < 800; slot += 1, a = a.next, b = b.next) {
    if (b.queue !== null && !isEffectValue(b.memoizedState) && !Object.is(a.memoizedState, b.memoizedState)) {
      return slot;
    }
  }
  return -1;
}

function diffHookValue(a: unknown, b: unknown, path: string, out: string[], depth: number): void {
  if (Object.is(a, b) || out.length > 20) return;
  if (depth > 4 || !a || !b || typeof a !== 'object' || typeof b !== 'object') {
    out.push(path + (b && typeof b === 'object' ? '(object)' : `=${String(b).slice(0, 40)}`));
    return;
  }
  if (a instanceof Map && b instanceof Map) {
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      const at = `${path}<${String(key).slice(0, 20)}>`;
      if (!b.has(key)) out.push(`${at}(deleted)`);
      else diffHookValue(a.get(key), b.get(key), at, out, depth + 1);
    }
    return;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  let any = false;
  for (const key of new Set([...Object.keys(recA), ...Object.keys(recB)])) {
    if (!Object.is(recA[key], recB[key])) {
      any = true;
      diffHookValue(recA[key], recB[key], `${path}.${key}`, out, depth + 1);
    }
  }
  if (!any) out.push(`${path}(identity only)`);
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function visitFiberTree(first: FiberNodeLike | null, parentName: string, state: ActiveRunState): void {
  for (let node: FiberNodeLike | null = first; node; node = node.sibling) {
    const previous = node.alternate;
    const name = COMPONENT_TAGS.has(node.tag) ? (nameOf(node) ?? '(anonymous)') : null;
    const rendered = name !== null && (node.flags & PERFORMED_WORK_FLAG) === PERFORMED_WORK_FLAG;
    if (rendered) {
      bump(state.counts, name);
      let cause: string;
      if (!previous) {
        cause = 'mount';
      } else {
        const slot = changedStateSlot(previous, node);
        if (slot >= 0) {
          cause = `state#${slot}`;
        } else if (previous.memoizedProps !== node.memoizedProps) {
          const nextProps = node.memoizedProps ?? {};
          const prevProps = previous.memoizedProps;
          const keys = Object.keys(nextProps).filter((key) => !Object.is(prevProps?.[key], nextProps[key]));
          cause = keys.length > 0 ? `props:${keys.slice(0, 4).join(',')}` : `parent-same-props<-${parentName}`;
        } else {
          cause = 'context';
        }
        if (state.slotNames.includes(name)) {
          let a = previous.memoizedState;
          let b = node.memoizedState;
          for (let slot = 0; a && b && slot < 600; slot += 1, a = a.next, b = b.next) {
            if (Object.is(a.memoizedState, b.memoizedState) || isEffectValue(b.memoizedState)) continue;
            const out: string[] = [];
            diffHookValue(a.memoizedState, b.memoizedState, `#${slot}`, out, 0);
            if (state.slots.length < 200) state.slots.push(`${name} ${out.join(' ')}`);
          }
        }
      }
      bump(state.causes, `${name} ${cause}`);
    }
    const skipped = previous !== null && node.child === previous.child && !rendered;
    if (node.child && !skipped) {
      visitFiberTree(node.child, rendered ? name : parentName, state);
    }
  }
}

function sortedCounts(map: Map<string, number>, limit: number): NamedCount[] {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

export function ensureReactDevToolsHook(): ReactDevToolsHookLike {
  const existing = Reflect.get(globalThis, DEVTOOLS_HOOK_KEY) as ReactDevToolsHookLike | undefined;
  const hook: ReactDevToolsHookLike = existing ?? {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map<number, unknown>(),
    inject(renderer: unknown) {
      const id = this.renderers.size + 1;
      this.renderers.set(id, renderer);
      return id;
    },
    onCommitFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onScheduleFiberRoot() {},
    checkDCE() {},
  };

  if (!existing) {
    Reflect.set(globalThis, DEVTOOLS_HOOK_KEY, hook);
  }
  if (!(hook.renderers instanceof Map)) {
    hook.renderers = new Map<number, unknown>();
  }
  if (typeof hook.inject !== 'function') {
    hook.inject = (renderer: unknown) => {
      const id = hook.renderers.size + 1;
      hook.renderers.set(id, renderer);
      return id;
    };
  }
  if (hook.supportsFiber !== true) {
    hook.supportsFiber = true;
  }
  if (hook.isDisabled !== false) {
    hook.isDisabled = false;
  }

  if (!hook[PROBE_INSTALLED]) {
    const shared: ProbeSharedState = hook[HOOK_STATE_KEY] ?? { active: null };
    hook[HOOK_STATE_KEY] = shared;
    const originalOnCommit = typeof hook.onCommitFiberRoot === 'function'
      ? hook.onCommitFiberRoot.bind(hook)
      : undefined;

    hook.onCommitFiberRoot = function (id: number, root: FiberRootLike, ...rest: unknown[]) {
      const active = shared.active;
      if (active?.on && root?.current) {
        active.commits += 1;
        visitFiberTree(root.current.child, 'root', active);
      }
      if (originalOnCommit) {
        return originalOnCommit(id, root, ...rest);
      }
    };
    hook[PROBE_INSTALLED] = true;
  }

  return hook;
}

if (typeof globalThis !== 'undefined') {
  ensureReactDevToolsHook();
}

export function createReactRenderProbe(): ReactRenderProbe {
  const hook = ensureReactDevToolsHook();
  const shared = hook[HOOK_STATE_KEY] ?? (hook[HOOK_STATE_KEY] = { active: null });
  let localRun: ActiveRunState | null = null;

  const start = (slotNames: readonly string[] = []) => {
    localRun = {
      on: true,
      commits: 0,
      counts: new Map(),
      causes: new Map(),
      slotNames: [...slotNames],
      slots: [],
    };
    shared.active = localRun;
  };

  const stop = (): RenderProbeReading => {
    const run = localRun ?? {
      on: false,
      commits: 0,
      counts: new Map<string, number>(),
      causes: new Map<string, number>(),
      slotNames: [],
      slots: [],
    };
    run.on = false;
    if (shared.active === run) {
      shared.active = null;
    }
    localRun = null;

    if (hook.renderers.size === 0 && run.commits === 0) {
      throw new Error(
        'React render probe observed 0 registered renderers. Ensure `@/test-utils/react-render-probe` is imported BEFORE `react` and `react-dom/client`.',
      );
    }

    let renders = 0;
    const countsByName: Record<string, number> = {};
    for (const [name, count] of run.counts.entries()) {
      renders += count;
      countsByName[name] = count;
    }

    const causesByKey: Record<string, number> = {};
    for (const [cause, count] of run.causes.entries()) {
      causesByKey[cause] = count;
    }

    return {
      commits: run.commits,
      renders,
      top: sortedCounts(run.counts, 40),
      causes: sortedCounts(run.causes, 400),
      slots: run.slots,
      countsByName,
      causesByKey,
    };
  };

  const measure = <T>(fn: () => T, slotNames?: readonly string[]) => {
    start(slotNames);
    let result: T;
    try {
      result = fn();
    } catch (error) {
      try {
        stop();
      } catch {
        // Preserve original error from measured callback.
      }
      throw error;
    }
    return { result, reading: stop() };
  };

  const measureAsync = async <T>(fn: () => Promise<T>, slotNames?: readonly string[]) => {
    start(slotNames);
    let result: T;
    try {
      result = await fn();
    } catch (error) {
      try {
        stop();
      } catch {
        // Preserve original error from measured callback.
      }
      throw error;
    }
    return { result, reading: stop() };
  };

  return { start, stop, measure, measureAsync };
}

export function budgetCeiling(baseline: number, floor: number, relativePct = 10): number {
  const deltaAllowance = Math.max(floor, Math.ceil((Math.abs(baseline) * relativePct) / 100));
  return baseline + deltaAllowance;
}

export function evaluateRenderBudget(
  label: string,
  reading: RenderProbeReading,
  budget: RenderBudget,
): RenderBudgetEvaluation {
  const violations: string[] = [];

  if (reading.commits > budget.maxCommits) {
    violations.push(`commits ${reading.commits} > maxCommits ${budget.maxCommits}`);
  }
  if (reading.renders > budget.maxRenders) {
    violations.push(`renders ${reading.renders} > maxRenders ${budget.maxRenders}`);
  }
  if (budget.maxByComponent) {
    for (const [componentName, maxCount] of Object.entries(budget.maxByComponent)) {
      const actual = reading.countsByName[componentName] ?? 0;
      if (actual > maxCount) {
        violations.push(`${componentName} rendered ${actual} times > max ${maxCount}`);
      }
    }
  }
  if (budget.forbiddenCauses) {
    for (const rule of budget.forbiddenCauses) {
      for (const entry of reading.causes) {
        const matched = typeof rule === 'string' ? entry.name.includes(rule) : rule.test(entry.name);
        if (matched) {
          violations.push(`forbidden render cause "${entry.name}" (${entry.count}x) matched ${String(rule)}`);
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    label,
    reading,
    violations,
  };
}

export function assertRenderBudget(label: string, reading: RenderProbeReading, budget: RenderBudget): void {
  const evaluation = evaluateRenderBudget(label, reading, budget);
  if (evaluation.ok) return;

  const topSummary = reading.top
    .slice(0, 10)
    .map((item) => `${item.name}=${item.count}`)
    .join(', ');
  const causesSummary = reading.causes
    .slice(0, 10)
    .map((item) => `${item.name}(${item.count})`)
    .join(', ');

  throw new Error(
    [
      `Render budget exceeded for [${label}]:`,
      ...evaluation.violations.map((v) => `  - ${v}`),
      `  summary: commits=${reading.commits}, renders=${reading.renders}`,
      ...(topSummary ? [`  top: ${topSummary}`] : []),
      ...(causesSummary ? [`  causes: ${causesSummary}`] : []),
    ].join('\n'),
  );
}
