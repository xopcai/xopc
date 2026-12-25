import { create } from 'zustand';

interface LiveBrowserCardRegistryState {
  cards: Record<string, HTMLElement[]>;
  register: (conversationId: string, element: HTMLElement) => void;
  unregister: (conversationId: string, element: HTMLElement) => void;
}

export const useLiveBrowserCardRegistry = create<LiveBrowserCardRegistryState>((set) => ({
  cards: {},
  register: (conversationId, element) => set((state) => {
    const existing = state.cards[conversationId] ?? [];
    if (existing.includes(element)) return state;
    return { cards: { ...state.cards, [conversationId]: [...existing, element] } };
  }),
  unregister: (conversationId, element) => set((state) => {
    const existing = state.cards[conversationId];
    if (!existing || !existing.includes(element)) return state;
    const next = existing.filter((candidate) => candidate !== element);
    if (next.length === 0) {
      const rest = { ...state.cards };
      delete rest[conversationId];
      return { cards: rest };
    }
    return { cards: { ...state.cards, [conversationId]: next } };
  }),
}));
