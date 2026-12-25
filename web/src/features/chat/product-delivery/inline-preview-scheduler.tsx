import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

const MAX_ACTIVE_PREVIEWS = 2;

type LeaseState = 'dormant' | 'queued' | 'active';

type Candidate = {
  id: string;
  element: HTMLElement;
  near: boolean;
  visible: boolean;
  manualPriority: number;
  distance: number;
};

type SchedulerContextValue = {
  getState: (id: string) => LeaseState;
  subscribe: (id: string, listener: () => void) => () => void;
  register: (id: string, element: HTMLElement | null) => void;
  activate: (id: string) => void;
};

const SchedulerContext = createContext<SchedulerContextValue | null>(null);
const noopSubscribe = () => () => {};

export function InlinePreviewSchedulerProvider({ children }: { children: ReactNode }) {
  const candidates = useRef(new Map<string, Candidate>());
  const byElement = useRef(new WeakMap<Element, Candidate>());
  const listeners = useRef(new Map<string, Set<() => void>>());
  const states = useRef(new Map<string, LeaseState>());
  const activationSequence = useRef(0);
  const observer = useRef<IntersectionObserver | null>(null);

  const notifyId = useCallback((id: string) => {
    const subs = listeners.current.get(id);
    if (!subs) return;
    for (const listener of subs) listener();
  }, []);

  const schedule = useCallback(() => {
    const nextStates = new Map<string, LeaseState>();
    if (document.visibilityState !== 'hidden') {
      const eligible = [...candidates.current.entries()]
        .filter(([, candidate]) => candidate.near || candidate.manualPriority > 0)
        .sort(([, left], [, right]) => (
          right.manualPriority - left.manualPriority
          || Number(right.visible) - Number(left.visible)
          || left.distance - right.distance
        ));
      eligible.forEach(([id], index) => {
        nextStates.set(id, index < MAX_ACTIVE_PREVIEWS ? 'active' : 'queued');
      });
    }

    const previous = states.current;
    const changed: string[] = [];
    for (const [id, prevState] of previous) {
      if ((nextStates.get(id) ?? 'dormant') !== prevState) changed.push(id);
    }
    for (const [id, nextState] of nextStates) {
      if (!previous.has(id) && nextState !== 'dormant') changed.push(id);
    }
    states.current = nextStates;
    for (const id of changed) notifyId(id);
  }, [notifyId]);

  const register = useCallback((id: string, element: HTMLElement | null) => {
    const previous = candidates.current.get(id);
    if (previous) {
      observer.current?.unobserve(previous.element);
      byElement.current.delete(previous.element);
    }
    if (!element) {
      candidates.current.delete(id);
      if (states.current.delete(id)) notifyId(id);
      schedule();
      return;
    }
    const candidate: Candidate = {
      id,
      element,
      near: false,
      visible: false,
      manualPriority: previous?.manualPriority ?? 0,
      distance: Number.POSITIVE_INFINITY,
    };
    candidates.current.set(id, candidate);
    byElement.current.set(element, candidate);
    observer.current?.observe(element);
  }, [notifyId, schedule]);

  const activate = useCallback((id: string) => {
    const candidate = candidates.current.get(id);
    if (!candidate) return;
    activationSequence.current += 1;
    candidate.manualPriority = activationSequence.current;
    candidate.near = true;
    candidate.visible = true;
    candidate.distance = 0;
    schedule();
  }, [schedule]);

  const getState = useCallback((id: string): LeaseState => states.current.get(id) ?? 'dormant', []);

  const subscribe = useCallback((id: string, listener: () => void) => {
    let subs = listeners.current.get(id);
    if (!subs) {
      subs = new Set();
      listeners.current.set(id, subs);
    }
    subs.add(listener);
    return () => {
      const current = listeners.current.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) listeners.current.delete(id);
    };
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    observer.current = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const candidate = byElement.current.get(entry.target);
        if (!candidate) continue;
        const rect = entry.boundingClientRect;
        candidate.near = entry.isIntersecting;
        candidate.visible = entry.isIntersecting && rect.bottom > 0 && rect.top < window.innerHeight;
        candidate.distance = Math.abs((rect.top + rect.bottom) / 2 - window.innerHeight / 2);
        if (!candidate.near) candidate.manualPriority = 0;
      }
      schedule();
    }, { rootMargin: '480px 0px', threshold: 0 });
    for (const candidate of candidates.current.values()) observer.current.observe(candidate.element);
    const onVisibilityChange = () => schedule();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      observer.current?.disconnect();
      observer.current = null;
    };
  }, [schedule]);

  const value = useMemo<SchedulerContextValue>(
    () => ({ getState, subscribe, register, activate }),
    [getState, subscribe, register, activate],
  );
  return <SchedulerContext.Provider value={value}>{children}</SchedulerContext.Provider>;
}

export function useInlinePreviewLease(id: string): {
  active: boolean;
  state: LeaseState;
  containerRef: (element: HTMLElement | null) => void;
  activate: () => void;
} {
  const scheduler = useContext(SchedulerContext);
  const register = scheduler?.register;
  const requestActivation = scheduler?.activate;
  const containerRef = useCallback((element: HTMLElement | null) => register?.(id, element), [id, register]);
  const state = useSyncExternalStore<LeaseState>(
    scheduler ? (listener) => scheduler.subscribe(id, listener) : noopSubscribe,
    () => (scheduler ? scheduler.getState(id) : 'active'),
    () => (scheduler ? scheduler.getState(id) : 'active'),
  );
  const activate = useCallback(() => requestActivation?.(id), [id, requestActivation]);
  return {
    active: state === 'active',
    state,
    containerRef,
    activate,
  };
}
