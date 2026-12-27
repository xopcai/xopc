import { createContext, useContext, type ReactNode } from 'react';

export interface VoiceCallTarget {
  conversationId: string;
  name: string;
  taskId?: string;
}

export interface VoiceCallContextValue {
  active: boolean;
  expanded: boolean;
  minimize: () => void;
  setMiniAnchor: (element: HTMLElement | null) => void;
  conversationId: string | null;
  open: (target: VoiceCallTarget, presentation?: { anchor: HTMLElement; avatar: ReactNode }) => void;
}

export const VoiceCallContext = createContext<VoiceCallContextValue | null>(null);

export function useVoiceCall(): VoiceCallContextValue {
  const context = useContext(VoiceCallContext);
  if (!context) throw new Error('VoiceCallProvider is required');
  return context;
}
