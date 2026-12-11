import { create } from 'zustand';

import type { ActivityTone } from '@/stores/activity-store';

export type ActionFeedbackItem = {
  id: string;
  tone: ActivityTone;
  message: string;
  href?: string;
  actionLabel?: string;
  duration: number;
  createdAt: number;
  dedupeKey: string;
};

export type ActionFeedbackInput = {
  tone: ActivityTone;
  message: string;
  href?: string;
  actionLabel?: string;
  duration?: number;
};

type ActionFeedbackState = {
  items: ActionFeedbackItem[];
  show: (input: ActionFeedbackInput) => string;
  dismiss: (id: string) => void;
  clear: () => void;
};

const MAX_TOASTS = 3;

function defaultDuration(tone: ActivityTone, hasHref: boolean): number {
  if (tone === 'error') return 5_500;
  if (tone === 'warning') return 4_500;
  if (hasHref) return 5_000;
  return 3_200;
}

function createId(now: number): string {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export const useActionFeedbackStore = create<ActionFeedbackState>((set) => ({
  items: [],
  show: (input) => {
    const message = input.message.trim();
    if (!message) return '';
    const now = Date.now();
    const id = createId(now);
    const dedupeKey = `${input.tone}:${message}:${input.href ?? ''}`;
    const item: ActionFeedbackItem = {
      id,
      tone: input.tone,
      message,
      href: input.href,
      actionLabel: input.actionLabel?.trim() || undefined,
      duration: input.duration ?? defaultDuration(input.tone, Boolean(input.href)),
      createdAt: now,
      dedupeKey,
    };
    set((state) => {
      const remaining = state.items.filter((existing) => existing.dedupeKey !== dedupeKey);
      return { items: [...remaining, item].slice(-MAX_TOASTS) };
    });
    return id;
  },
  dismiss: (id) =>
    set((state) => ({
      items: state.items.filter((item) => item.id !== id),
    })),
  clear: () => set({ items: [] }),
}));

export function showActionFeedback(input: ActionFeedbackInput): string {
  return useActionFeedbackStore.getState().show(input);
}

export function dismissActionFeedback(id: string): void {
  useActionFeedbackStore.getState().dismiss(id);
}

export function clearActionFeedback(): void {
  useActionFeedbackStore.getState().clear();
}
