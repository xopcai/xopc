import { XopcArtifact, XopcProductReference } from './chat';

export interface XopcAssistantWorkPresentation { status: string; }
export interface XopcAssistantWorkPrompt { id: string; }
export interface XopcAssistantWorkAttention { kind: string; }
export interface XopcAssistantWorkItem {
  id: string;
  title: string;
  phase: string;
  operationalState?: string;
  presentation?: XopcAssistantWorkPresentation;
  attention?: XopcAssistantWorkAttention;
  prompt?: XopcAssistantWorkPrompt;
  updatedAt: number;
}

export interface XopcAssistantWorkPage {
  current: XopcAssistantWorkItem[];
  items: XopcAssistantWorkItem[];
  total: number;
}

export interface XopcAssistantWorkGroup { id: string; items: XopcAssistantWorkItem[]; }
export interface XopcAssistantDeliveryTask { id: string; title: string; conversationId?: string; }
export interface XopcAssistantDelivery {
  id: string;
  createdAt: number;
  task?: XopcAssistantDeliveryTask;
  artifact?: XopcArtifact;
  reference?: XopcProductReference;
}
export interface XopcAssistantDeliveriesPage { items: XopcAssistantDelivery[]; nextOffset: number | null; }

export function assistantWorkStatus(item: XopcAssistantWorkItem): string {
  return item.presentation?.status ?? item.operationalState ?? item.phase;
}

export function assistantWorkNeedsAttention(item: XopcAssistantWorkItem): boolean {
  return !!item.attention || item.presentation?.status === 'needsUser' || item.presentation?.status === 'review';
}

export function assistantPromptNeedsAttention(promptId: string, attention: XopcAssistantWorkItem[]): boolean {
  return !!promptId && !attention.some((item: XopcAssistantWorkItem): boolean => item.prompt?.id === promptId);
}
