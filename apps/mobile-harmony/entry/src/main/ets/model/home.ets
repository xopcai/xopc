export interface XopcHomeAction {
  type: string; label: string; href?: string; taskId?: string; approvalId?: string;
  decision?: string; subjectKind?: string; runId?: string;
}
export interface XopcHomeItem {
  id: string; kind: string; title: string; summary: string; projectId?: string; statusLabel?: string; recommendation?: string;
  updatedAt?: number; reviewDetail?: string;
  openAction?: XopcHomeAction; primaryAction?: XopcHomeAction; secondaryActions: XopcHomeAction[];
}
export interface XopcHomeDecision { detail?: string; response?: XopcHomeDecisionResponse; }
export interface XopcHomeDecisionResponse { approvalId?: string; }
export interface XopcHomeDelivery { id: string; projectId?: string; title: string; summary: string; href: string; }
export interface XopcHomeResponse { needsUser: XopcHomeItem[]; background: XopcHomeItem[]; backgroundCount: number; decisions?: XopcHomeDecision[]; recentDeliveries?: XopcHomeDelivery[]; }
export interface XopcMobileRoute {
  page: string; itemId: string; projectId?: string; prompt?: string; title?: string; version?: string; assistantSchedule?: boolean;
  canShareConversation?: boolean; draftId?: string; agentId?: string; stackEntryId?: number;
}
export interface XopcHomeCommand { kind: string; runId?: string; approvalId?: string; decision?: string; }
