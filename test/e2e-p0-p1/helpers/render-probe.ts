import { JSDOM } from 'jsdom';
import type { ReactNode } from 'react';

export interface RenderProbeCount {
  readonly name: string;
  readonly count: number;
}

export interface RenderProbeSnapshot {
  readonly commits: number;
  readonly renders: number;
  readonly byComponent: Readonly<Record<string, number>>;
  readonly top: readonly RenderProbeCount[];
  readonly causes: readonly RenderProbeCount[];
}

export interface RenderProbeHandle {
  reset(): void;
  snapshot(): RenderProbeSnapshot;
  uninstall(): void;
}

interface HookStateLike {
  readonly memoizedState?: unknown;
  readonly next: HookStateLike | null;
}

interface FiberLike {
  readonly tag: number;
  readonly flags: number;
  readonly type: unknown;
  readonly child: FiberLike | null;
  readonly sibling: FiberLike | null;
  readonly alternate: FiberLike | null;
  readonly memoizedProps: Record<string, unknown> | null;
  readonly memoizedState: HookStateLike | null;
  readonly dependencies?: { readonly firstContext?: unknown } | null;
}

interface FiberRootLike {
  readonly current?: { readonly child?: FiberLike | null } | null;
}

interface DevToolsHookLike {
  supportsFiber: boolean;
  readonly renderers: Map<number, unknown>;
  inject(renderer: unknown): number;
  onCommitFiberRoot(id: number, root: FiberRootLike, priorityLevel?: unknown): void;
  onCommitFiberUnmount(id: number, fiber: unknown): void;
  onPostCommitFiberRoot?(id: number, root: FiberRootLike): void;
  onScheduleFiberRoot?(id: number, root: FiberRootLike, children: unknown): void;
  checkDCE?(fn: unknown): void;
  isDisabled?: boolean;
}

const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]);
const PERFORMED_WORK = 1;

function componentName(type: unknown): string | null {
  if (typeof type === 'function') {
    const fn = type as { displayName?: string; name?: string };
    return fn.displayName || fn.name || 'Anonymous';
  }
  if (type && typeof type === 'object') {
    const obj = type as {
      displayName?: string;
      render?: { displayName?: string; name?: string };
      type?: { displayName?: string; name?: string };
    };
    return (
      obj.displayName
      ?? obj.render?.displayName
      ?? obj.render?.name
      ?? obj.type?.displayName
      ?? obj.type?.name
      ?? null
    );
  }
  return null;
}

function isEffectHookState(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return 'create' in rec && 'deps' in rec && 'tag' in rec;
}

function findChangedStateSlot(current: FiberLike, previous: FiberLike): number | null {
  let a = current.memoizedState;
  let b = previous.memoizedState;
  let slot = 0;
  while (a && b) {
    if (!isEffectHookState(a.memoizedState) && !Object.is(a.memoizedState, b.memoizedState)) {
      return slot;
    }
    a = a.next;
    b = b.next;
    slot += 1;
  }
  return a || b ? slot : null;
}

function findChangedProps(current: FiberLike, previous: FiberLike): string[] {
  const nextProps = current.memoizedProps;
  const prevProps = previous.memoizedProps;
  if (!nextProps || !prevProps) return [];
  const keys = new Set([...Object.keys(nextProps), ...Object.keys(prevProps)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (!Object.is(nextProps[key], prevProps[key])) {
      changed.push(key);
    }
  }
  return changed;
}

function renderCause(node: FiberLike, parentName: string | null): string {
  const previous = node.alternate;
  if (!previous) return 'mount';
  const stateSlot = findChangedStateSlot(node, previous);
  if (stateSlot !== null) return `state#${stateSlot}`;
  const changedProps = findChangedProps(node, previous);
  if (changedProps.length > 0) return `props:${changedProps.slice(0, 4).join(',')}`;
  if (node.dependencies?.firstContext) return 'context';
  return parentName ? `parent-same-props<-${parentName}` : 'parent-same-props';
}

function incrementMap(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

export function installRenderProbe(): RenderProbeHandle {
  const globalTarget = globalThis as typeof globalThis & {
    __REACT_DEVTOOLS_GLOBAL_HOOK__?: DevToolsHookLike;
  };

  let active = true;
  let commits = 0;
  const counts = new Map<string, number>();
  const causes = new Map<string, number>();

  const existingHook = globalTarget.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  const createdHook = !existingHook;
  let nextRendererId = 1;

  const hook: DevToolsHookLike = existingHook ?? {
    supportsFiber: true,
    renderers: new Map<number, unknown>(),
    inject(renderer: unknown): number {
      const id = nextRendererId++;
      this.renderers.set(id, renderer);
      return id;
    },
    onCommitFiberRoot(): void {},
    onCommitFiberUnmount(): void {},
    onPostCommitFiberRoot(): void {},
    onScheduleFiberRoot(): void {},
    checkDCE(): void {},
    isDisabled: false,
  };

  const previousOnCommit = hook.onCommitFiberRoot.bind(hook);

  const visit = (first: FiberLike | null, parentName: string | null): void => {
    let node: FiberLike | null = first;
    while (node) {
      const name = COMPONENT_TAGS.has(node.tag) ? componentName(node.type) : null;
      const rendered = name !== null && (node.flags & PERFORMED_WORK) === PERFORMED_WORK;
      if (rendered && name) {
        incrementMap(counts, name);
        incrementMap(causes, `${name} ${renderCause(node, parentName)}`);
      }
      const previous = node.alternate;
      const skipped = previous !== null && node.child === previous.child && !rendered;
      if (node.child && !skipped) {
        visit(node.child, rendered ? name : parentName);
      }
      node = node.sibling;
    }
  };

  hook.onCommitFiberRoot = (id: number, root: FiberRootLike, priorityLevel?: unknown): void => {
    if (active) {
      commits += 1;
      const rootChild = root?.current?.child ?? null;
      if (rootChild) {
        visit(rootChild, null);
      }
    }
    previousOnCommit(id, root, priorityLevel);
  };

  if (createdHook) {
    globalTarget.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;
  }

  return {
    reset(): void {
      commits = 0;
      counts.clear();
      causes.clear();
    },
    snapshot(): RenderProbeSnapshot {
      let renders = 0;
      const byComponent: Record<string, number> = {};
      const top: RenderProbeCount[] = [];
      for (const [name, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
        renders += count;
        byComponent[name] = count;
        top.push({ name, count });
      }
      const causeEntries: RenderProbeCount[] = [...causes.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => ({ name, count }));

      return {
        commits,
        renders,
        byComponent,
        top,
        causes: causeEntries,
      };
    },
    uninstall(): void {
      active = false;
      hook.onCommitFiberRoot = previousOnCommit;
    },
  };
}

export interface JsdomEnvironmentHandle {
  readonly dom: JSDOM;
  readonly container: HTMLElement;
  cleanup(): void;
}

/**
 * Installs a deterministic JSDOM browser global environment inside Node Vitest
 * when `document` is not already present (preserving Gateway/SQLite Node APIs).
 */
export function setupJsdomGlobals(url = 'http://127.0.0.1/'): JsdomEnvironmentHandle {
  const existingDocument = (globalThis as { document?: unknown }).document;
  if (existingDocument && typeof window !== 'undefined') {
    const container = document.createElement('div');
    document.body.appendChild(container);
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    return {
      dom: null as unknown as JSDOM,
      container,
      cleanup(): void {
        container.remove();
      },
    };
  }

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url });
  const win = dom.window;
  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();

  const keysToBind: Array<readonly [string, unknown]> = [
    ['window', win],
    ['document', win.document],
    ['navigator', win.navigator],
    ['location', win.location],
    ['HTMLElement', win.HTMLElement],
    ['HTMLInputElement', win.HTMLInputElement],
    ['HTMLTextAreaElement', win.HTMLTextAreaElement],
    ['HTMLButtonElement', win.HTMLButtonElement],
    ['Element', win.Element],
    ['Node', win.Node],
    ['NodeFilter', win.NodeFilter],
    ['Event', win.Event],
    ['CustomEvent', win.CustomEvent],
    ['MouseEvent', win.MouseEvent],
    ['KeyboardEvent', win.KeyboardEvent],
    ['MutationObserver', win.MutationObserver],
    ['DOMParser', win.DOMParser],
    ['getComputedStyle', win.getComputedStyle.bind(win)],
    ['localStorage', win.localStorage],
    ['sessionStorage', win.sessionStorage],
    ['requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0)],
    ['cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id)],
    ['IS_REACT_ACT_ENVIRONMENT', true],
  ];

  for (const [key, value] of keysToBind) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }

  if (!win.HTMLElement.prototype.scrollIntoView) {
    win.HTMLElement.prototype.scrollIntoView = () => {};
  }
  if (!(globalThis as { matchMedia?: unknown }).matchMedia) {
    savedDescriptors.set('matchMedia', Object.getOwnPropertyDescriptor(globalThis, 'matchMedia'));
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      writable: true,
      value: () => ({
        matches: false,
        media: '',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
  if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
    savedDescriptors.set('ResizeObserver', Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver'));
    class JsdomResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: JsdomResizeObserver,
    });
  }

  const container = win.document.getElementById('root') ?? win.document.body.appendChild(win.document.createElement('div'));

  return {
    dom,
    container,
    cleanup(): void {
      for (const [key, descriptor] of savedDescriptors) {
        if (descriptor) {
          Object.defineProperty(globalThis, key, descriptor);
        } else {
          Reflect.deleteProperty(globalThis, key);
        }
      }
      dom.window.close();
    },
  };
}

export interface MountedRenderProbe {
  readonly container: HTMLElement;
  readonly probe: RenderProbeHandle;
  render(node: ReactNode): Promise<void>;
  act(fn: () => void | Promise<void>): Promise<void>;
  reset(): void;
  snapshot(): RenderProbeSnapshot;
  unmount(): Promise<void>;
}

/**
 * Sets up JSDOM if needed, installs the Fiber render probe BEFORE importing
 * `react-dom/client`, mounts the initial node, and exposes deterministic
 * `render`/`act`/`reset`/`snapshot`/`unmount` controls.
 */
export async function mountWithRenderProbe(
  initialNode: ReactNode,
): Promise<MountedRenderProbe> {
  const jsdom = setupJsdomGlobals();
  const probe = installRenderProbe();
  const ReactMod = await import('react');
  const ReactDomClient = await import('react-dom/client');
  const root = ReactDomClient.createRoot(jsdom.container);

  const runAct = async (fn: () => void | Promise<void>): Promise<void> => {
    await ReactMod.act(async () => {
      await fn();
    });
  };

  await runAct(() => {
    root.render(initialNode);
  });

  return {
    container: jsdom.container,
    probe,
    render(node: ReactNode): Promise<void> {
      return runAct(() => {
        root.render(node);
      });
    },
    act: runAct,
    reset(): void {
      probe.reset();
    },
    snapshot(): RenderProbeSnapshot {
      return probe.snapshot();
    },
    async unmount(): Promise<void> {
      await runAct(() => {
        root.unmount();
      });
      probe.uninstall();
      jsdom.cleanup();
    },
  };
}

/**
 * Sets a controlled `<input>` value in React 19 + JSDOM using the native
 * `HTMLInputElement.prototype` value setter so React's internal `_valueTracker`
 * sees a change and fires `onChange`.
 */
export function setControlledInputValue(input: HTMLInputElement, value: string): void {
  const view = input.ownerDocument.defaultView;
  const proto = view?.HTMLInputElement?.prototype ?? HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
  const EventCtor = view?.Event ?? Event;
  input.dispatchEvent(new EventCtor('input', { bubbles: true }));
  input.dispatchEvent(new EventCtor('change', { bubbles: true }));
}
