export type XopcSection = 'tasks' | 'projects' | 'automations';
export interface XopcWorkspaceItem {
  id: string; title: string; body: string; status: string; version: number;
  displayStatus?: string; statusReason?: string; needsAttention?: boolean;
  projectId?: string; priority?: string; dueAt?: number; updatedAt?: number; brief?: string; outcome?: string;
  cron?: string; automationTimeZone?: string; enabled?: boolean; editable: boolean; actions: string[]; automation?: XopcAutomation;
  taskDetail?: XopcMobileTaskDetail;
}
export interface XopcTask {
  id: string; title: string; body?: string; status: string; version: number; projectId?: string; priority: string;
  source?: string; ownerId?: string; delegateAgentId?: string;
  createdAt?: number; closedAt?: number; dueAt?: number; updatedAt?: number; latestContractVersion?: number; contract?: XopcTaskContract;
}
export interface XopcTaskResult {
  task: XopcTask; status?: string; allowedCommands?: string[];
  presentation?: XopcTaskPresentation; attention?: XopcMobileTaskAttention[]; activeConversationId?: string;
}
export interface XopcTaskList { items: XopcTaskResult[]; total?: number; }
export interface XopcTaskContract {
  objective: string; expectedOutputs: string[]; constraints: string[]; outputDestinations: Object[];
}
export interface XopcMobileTaskAttention { kind: string; summary: string; sourceId?: string; }
export interface XopcMobileTaskCheck { checkId?: string; criterion: string; status: string; evidenceTitles: string[]; }
export interface XopcMobileTaskEvidence {
  kind: string; title: string; summary?: string; strength: string; provenance?: string; verifies?: string[]; uri?: string;
}
export interface XopcMobileTaskDeliverableArtifact {
  title?: string; uri?: string; shareUrl?: string; workspaceRelativePath?: string; kind?: string;
}
export interface XopcMobileTaskDeliverableReference {
  title?: string; kind?: string; id?: string;
}
export interface XopcMobileTaskDeliverable {
  id: string; artifact?: XopcMobileTaskDeliverableArtifact; reference?: XopcMobileTaskDeliverableReference;
}
export interface XopcMobileTaskVerification { checks: XopcMobileTaskCheck[]; }
export interface XopcMobileTaskReceipt {
  runId: string; summary: string; status: string; finalizedAt: number; evidence: XopcMobileTaskEvidence[];
  verification: XopcMobileTaskVerification; remainingWork: string[];
}
export interface XopcMobileTaskContext { id: string; role: string; targetKind: string; targetId: string; title?: string; }
export interface XopcMobileTaskSession { id: string; conversationId: string; role: string; status: string; }
export interface XopcMobileTaskRun {
  id: string; contractVersion: number; version?: number; status?: string; parentRunId?: string;
  queuedAt?: number; executorKind?: string; executorRef?: XopcTaskExecutorRef;
}
export interface XopcTaskExecutorRef { agentId?: string; actorId?: string; provider?: string; config?: Object; }
export interface XopcMobileTaskWait { id: string; kind: string; status: string; reason: string; }
export interface XopcMobileTaskConversation { activeConversationId?: string; }
export interface XopcTaskPrimaryAction { type: string; waitId?: string; runId?: string; }
export interface XopcTaskPresentation { status?: string; reason?: string; primaryAction?: XopcTaskPrimaryAction; }
export interface XopcMobileTaskDetail {
  contract?: XopcTaskContract; latestContractVersion: number; waits?: XopcMobileTaskWait[];
  attention: XopcMobileTaskAttention[]; presentation?: XopcTaskPresentation;
  receipts: XopcMobileTaskReceipt[]; deliverables?: XopcMobileTaskDeliverable[]; context: XopcMobileTaskContext[];
  sessions: XopcMobileTaskSession[]; runs: XopcMobileTaskRun[]; activeConversationId?: string;
}
export interface XopcMobileTaskDetailResult extends XopcTaskResult {
  waits?: XopcMobileTaskWait[];
  attention: XopcMobileTaskAttention[]; presentation?: XopcTaskPresentation;
  receipts: XopcMobileTaskReceipt[]; deliverables?: XopcMobileTaskDeliverable[]; context: XopcMobileTaskContext[];
  sessions: XopcMobileTaskSession[]; runs: XopcMobileTaskRun[];
  conversation?: XopcMobileTaskConversation;
}
export interface XopcTaskActivation { mode: string; }
export interface XopcTaskCreate {
  idempotencyKey: string; title: string; body: string; projectId?: string; priority?: string; dueAt?: number; contract: XopcTaskContract; activation: XopcTaskActivation;
}
export interface XopcTaskPatch { expectedVersion: number; title: string; body: string; projectId: string | null; priority: string; dueAt: number | null; }
export interface XopcTaskWaitInput { kind: string; reason: string; condition: Object; }
export interface XopcTaskCommand {
  type: string; reason?: string; executor?: XopcExecutor;
  waitId?: string; wait?: XopcTaskWaitInput;
}
export interface XopcExecutor extends XopcTaskExecutorRef { kind: string; }
export interface XopcTaskCommandBody { source?: string; idempotencyKey: string; expectedVersion: number; command: XopcTaskCommand; }
export interface XopcTaskResumeBody { idempotencyKey?: string; reason?: string; instruction?: string; }
export interface XopcTaskCancelBody { idempotencyKey?: string; reason?: string; }
export interface XopcTaskWaitResolveBody { idempotencyKey?: string; resolution?: Object; }
export interface XopcProject {
  id: string; name: string; description?: string; status: string; brief?: string; outcome?: string;
  defaultAgentId?: string; workspaceRoot?: string; executionMode?: string;
}
export interface XopcProjectList { items: XopcProject[]; }
export interface XopcProjectResult { project: XopcProject; }
export interface XopcProjectWrite { name?: string; description?: string; brief?: string | null; status?: string; }
export interface XopcSchedule { kind: string; expr?: string; tz?: string; at?: string; everyMs?: number; }
export interface XopcTrigger { kind: string; schedule?: XopcSchedule; }
export interface XopcAutomationAction { kind: string; instruction?: string; agentId?: string; model?: string; }
export interface XopcAutomationDelivery { notificationPolicy?: string; }
export interface XopcAutomationState {
  nextRunAtMs?: number; runningRunId?: string; lastRunAtMs?: number; lastRunStatus?: string;
  lastError?: string; consecutiveFailures?: number;
}
export interface XopcAutomationManagement { owner?: string; editable: string[]; runnable: boolean; deletable: boolean; }
export interface XopcAutomation {
  id: string; name: string; description?: string; enabled: boolean; trigger: XopcTrigger; action: XopcAutomationAction;
  delivery?: XopcAutomationDelivery;
  conversationMode?: string; state?: XopcAutomationState; projectId?: string; updatedAtMs?: number;
  management?: XopcAutomationManagement;
}
export interface XopcAutomationWrite { name: string; trigger: XopcTrigger; action: XopcAutomationAction; expectedRevision?: number; }
export interface XopcAutomationList { automations: XopcAutomation[]; }
export interface XopcAutomationResult { automation: XopcAutomation; }
export interface XopcAutomationRun {
  id: string; status: string; automationId?: string; automationName?: string; manual?: boolean; conversationId?: string;
  createdAtMs?: number; startedAtMs?: number; endedAtMs?: number; durationMs?: number;
  summary?: string; error?: string;
}
export interface XopcAutomationRunResult { run: XopcAutomationRun; }
export interface XopcAutomationRuns { runs: XopcAutomationRun[]; }
export interface XopcAutomationRunEvent { id: string; message: string; createdAtMs?: number; }
export interface XopcAutomationRunEvents { events: XopcAutomationRunEvent[]; }
export interface XopcWorkspacePage { items: XopcWorkspaceItem[]; hasMore: boolean; }
