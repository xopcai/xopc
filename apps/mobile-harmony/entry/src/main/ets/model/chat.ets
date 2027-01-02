import type { XopcTurnClaim } from './realtime';
import type { XopcChatScheduleMode, XopcChatScheduleRule } from './chatSchedule';
import type { XopcMemoryReceipt } from './userUnderstanding';

export interface XopcSessionActiveSchedule {
  id: string;
  mode: string;
  nextRunAtMs?: number | null;
}

export interface XopcSessionAutomationSetup {
  automationId?: string;
  focusedRunId?: string;
}

export interface XopcSessionItem {
  key: string; name?: string; title?: string; displayName?: string; messageCount: number;
  updatedAt: string; status?: string; projectId?: string; agentId?: string;
  transcriptId?: string; unreadCount?: number; lastSeq?: number; hasActiveRun?: boolean;
  lastMessagePreview?: string;
  sourceChannel?: string;
  sessionType?: string;
  activeSchedule?: XopcSessionActiveSchedule;
  customData?: XopcSessionCustomData;
}
export interface XopcSessionHandoffFromMeta {
  conversationId: string;
  agentId: string;
  agentName?: string;
  name?: string;
  contextPreview?: string;
  createdAt?: string;
  selectedCount?: number;
  omittedCount?: number;
}
export interface XopcSessionHandoffLinkMeta {
  conversationId: string;
  targetAgentId: string;
  targetAgentName?: string;
  createdAt?: string;
}
export interface XopcSessionHandoffRequest {
  targetAgentId: string;
  confirmRestrictedContext: boolean;
}
export interface XopcSessionHandoffResponse {
  ok: boolean;
  conversationId: string;
  sourceConversationId: string;
  sourceAgentId: string;
  targetAgentId: string;
  selectedCount: number;
  omittedCount: number;
}
export interface XopcSessionCustomData {
  origin?: string;
  createdSurface?: string;
  triggerSource?: string;
  automationId?: string;
  automationSetup?: XopcSessionAutomationSetup;
  agentSetup?: boolean;
  handoffFrom?: XopcSessionHandoffFromMeta;
  handoffs?: XopcSessionHandoffLinkMeta[];
}
export interface XopcSidebarTaskChild {
  taskId: string; title: string; status: string; runStatus?: string; activeConversationId?: string;
}
export interface XopcSidebarTaskGroup {
  total: number; activeCount: number; items: XopcSidebarTaskChild[];
}
export interface XopcSessionHistoryScope {
  projectId?: string; unassigned?: boolean; expertId?: string;
}
export interface XopcSessionList {
  items: XopcSessionItem[]; total: number; hasMore: boolean;
  childrenByConversationId?: Record<string, XopcSidebarTaskGroup>;
  view?: string;
  nextCursor?: string | null;
}
export interface XopcContentBlock { type: string; text?: string; thinking?: string; name?: string; id?: string; input?: Object; args?: Object; arguments?: Object;
  segmentId?: string; presentation?: string; status?: string; result?: Object; details?: Object;
  source?: XopcImageSource; data?: string; mimeType?: string; uri?: string; workspaceRelativePath?: string;
  target?: string; summary?: string; findings?: XopcReviewFinding[]; overallCorrectness?: string; overallExplanation?: string;
}
export interface XopcImageSource { data?: string; media_type?: string; }
export interface XopcAudioWire { uri?: string; url?: string; audioUri?: string; audio_url?: string;
  workspaceRelativePath?: string; workspace_relative_path?: string; path?: string;
  data?: string; mimeType?: string; mime_type?: string; name?: string;
}
export type XopcAudioCandidate = string | XopcAudioWire;
export interface XopcReviewFinding { title: string; body: string; priority: number; filePath?: string; lineStart?: number; lineEnd?: number; }
export interface XopcChatBlock { id: string; kind: string; text: string; segmentId?: string; presentation?: string; active?: boolean;
  conversationSurface?: boolean;
  call?: XopcChatTool; file?: XopcHistoryMedia; review?: XopcContentBlock; plan?: XopcPlanStep[];
}
export interface XopcPlanStep { step: string; status: string; }
export interface XopcArtifact { artifactId: string; sourceFileId?: string; title: string; kind: string; mimeType?: string; sizeBytes?: number;
  availability: string; location?: string; capabilities?: string[]; uri?: string; workspaceRelativePath?: string; shareUrl?: string;
}
export interface XopcTurnOutcome { version: number; outcomeId: string; runId: string; turnId: string; status: string; summary?: string; deliverables: XopcArtifact[]; }
export interface XopcProductReference { kind: string; id: string; title: string; summary?: string; status?: string; capabilities?: string[]; projectTitle?: string; }
export interface XopcUiSurfaceSubmissionReceipt {
  actionId: string;
  actionName: string;
  sourceComponentId: string;
  summaryText?: string;
  submittedAtMs: number;
  triggeredRunId?: string;
}
export interface XopcProductPresentation {
  kind: string;
  surfaceId?: string;
  title?: string;
  preferredDisplayMode?: string;
  preferredHeight?: number;
  status?: string;
  closeReason?: string | null;
  lastSubmission?: XopcUiSurfaceSubmissionReceipt | null;
  messagesV09?: XopcA2uiPacket[];
  fallbackMarkdown?: string;
  reference?: XopcProductReference;
  sourceHash?: string;
  serverName?: string;
  toolName?: string;
  resourceUri?: string;
  items?: XopcProductReference[];
  truncated?: boolean;
  query?: string;
  scheduleId?: string;
  conversationId?: string;
  mode?: XopcChatScheduleMode;
  prompt?: string;
  watchPrompt?: string;
  watcherAgentId?: string;
  watcherModel?: string;
  schedule?: XopcChatScheduleRule;
  stopCondition?: string;
  maxRuns?: number | null;
  expiresInHours?: number | null;
  missingDetails?: string[];
  hasBaseline?: boolean;
}
export interface XopcA2uiPacketSurface { surfaceId: string; }
export interface XopcA2uiDataPacketSurface extends XopcA2uiPacketSurface { path: string; }
export interface XopcA2uiCreatePacketSurface extends XopcA2uiPacketSurface {
  catalogId: string;
  sendDataModel?: boolean;
}
export interface XopcA2uiPacket {
  version: string;
  createSurface?: XopcA2uiCreatePacketSurface;
  updateComponents?: XopcA2uiPacketSurface;
  updateDataModel?: XopcA2uiDataPacketSurface;
  deleteSurface?: XopcA2uiPacketSurface;
}
export interface XopcA2uiUpdate {
  surfaceId: string;
  operation: string;
  revision: number;
  title?: string;
  status?: string;
  closeReason?: string | null;
  lastSubmission?: XopcUiSurfaceSubmissionReceipt | null;
  messagesV09?: XopcA2uiPacket[];
}
export interface XopcA2uiSurface {
  surfaceId: string;
  title: string;
  preferredDisplayMode: string;
  fallbackMarkdown: string;
  status: string;
  closeReason?: string | null;
  lastSubmission?: XopcUiSurfaceSubmissionReceipt | null;
  messages: XopcA2uiPacket[];
  update?: XopcA2uiUpdate;
}
export interface XopcChatPreviewSurface {
  id: string;
  title: string;
  sourceHash: string;
  preferredHeight: number;
}
export interface XopcMcpAppSurface {
  surfaceId: string;
  serverName: string;
  toolName: string;
  resourceUri: string;
  title: string;
  preferredDisplayMode: string;
  preferredHeight: number;
  status: string;
  fallbackMarkdown: string;
}
export interface XopcProductDelivery { version: number; operation: string; primary?: XopcProductReference; related?: XopcProductReference[]; presentation?: XopcProductPresentation; searchResult?: boolean; }
export interface XopcHistoryMedia { id: string; name: string; type: string; mimeType: string; size: number; uri: string; fileId?: string; workspaceRelativePath?: string; data?: string; extractedText?: string; duration?: number; }
export interface XopcHistorySource { kind: string; sourceId: string; version: string; title?: string; }
export interface XopcMessageReplyToInput {
  messageId?: string;
  clientMessageId?: string;
}
export interface XopcMessageReplyTo {
  messageId: string;
  role: 'user' | 'assistant';
  authorName?: string;
  preview: string;
  mediaSummary?: string;
  unavailable?: boolean;
}
export interface XopcComposerReplyTarget {
  messageId?: string;
  clientMessageId?: string;
  role: 'user' | 'assistant';
  authorName?: string;
  preview: string;
  mediaSummary?: string;
}
export interface XopcVoiceCallSummaryTask {
  taskId: string;
  title?: string;
  status: string;
  tools?: string[];
}
export interface XopcVoiceCallSummaryApproval {
  requestId: string;
  title: string;
  decision: string;
  riskLevel?: string;
}
export interface XopcVoiceCallSummaryArtifact {
  artifactId: string;
  kind: string;
  title: string;
}
export interface XopcVoiceCallSummary {
  callId: string;
  durationMs: number;
  language?: string;
  tasks: XopcVoiceCallSummaryTask[];
  approvals: XopcVoiceCallSummaryApproval[];
  artifacts: XopcVoiceCallSummaryArtifact[];
  attachmentsCount: number;
}
export interface XopcMessageMetadata { hiddenFromClient?: boolean; clientMessageId?: string; sourceContexts?: XopcHistorySource[]; turnOutcome?: XopcTurnOutcome; review?: XopcContentBlock; replyTo?: XopcMessageReplyTo; voiceCallSummary?: Object; }
export interface XopcHistoryToolCall { id?: string; name?: string; args?: Object; result?: Object; isError?: boolean; details?: Object; }
export interface XopcOpenAiToolCall { id: string; function: XopcToolFunction; }
export interface XopcToolFunction { name: string; arguments?: string; }
export interface XopcAgentReaction {
  conversationId: string; transcriptId: string; clientMessageId: string; entryId: string;
  runId: string; emoji: string; actorName: string; createdAtMs: number;
}
export interface XopcMessage { display?: boolean; id?: string; messageId?: string; role: string; content: string | XopcContentBlock[];
  timestamp?: number | string;
  transcriptEntryId?: string; agentReaction?: XopcAgentReaction;
  deliveries?: XopcProductDelivery[];
  generatedMediaIds?: string[];
  rawContent?: XopcContentBlock[]; media?: XopcHistoryMedia[]; attachments?: XopcHistoryMedia[]; metadata?: XopcMessageMetadata;
  toolCalls?: XopcHistoryToolCall[]; tool_calls?: XopcOpenAiToolCall[];
  toolCallId?: string; tool_call_id?: string; isError?: boolean; details?: Object; turnId?: string;
  ttsAudio?: XopcAudioCandidate | XopcAudioCandidate[]; tts_audio?: XopcAudioCandidate | XopcAudioCandidate[];
  tts?: XopcAudioCandidate | XopcAudioCandidate[]; audio?: XopcAudioCandidate | XopcAudioCandidate[];
  ttsAudioUri?: string; tts_audio_uri?: string; audioUri?: string; audio_url?: string;
  mimeType?: string; mime_type?: string; name?: string;
}
export interface XopcAgentReactionSettings { available: boolean; enabled: boolean; }
export interface XopcSessionDetail { key: string; transcriptId?: string; name?: string; status?: string; agentId?: string; projectId?: string; messages: XopcMessage[];
  agentReactions?: XopcAgentReactionSettings;
  customData?: XopcSessionCustomData;
}
export interface XopcHistoryPagination { hasMore: boolean; nextBeforeCursor?: string; revision?: number; syncMode?: string; syncToken?: string; }
export interface XopcHistory { session: XopcSessionDetail; pagination: XopcHistoryPagination; localDraft?: boolean; }
export interface XopcCreatedSession { session: XopcSessionDetail; }
export interface XopcCreateSession { channel: string; projectId?: string | null; agentId?: string; executionMode?: string; initialAgentConfig?: XopcAgentConfig; }
export interface XopcInput {
  clientMessageId: string; expectedTranscriptId?: string; delivery: string; content: string; origin: XopcTurnClaim;
  attachments?: XopcChatAttachment[];
  contextRefs?: XopcContextRef[];
  replyTo?: XopcMessageReplyToInput;
}
export interface XopcQueuedInput {
  id: string;
  taskId?: string;
  startsConversation?: boolean;
  conversationId: string;
  transcriptId: string;
  text: string;
  attachments: XopcChatAttachment[];
  refs: XopcContextRef[];
  replyTo?: XopcComposerReplyTarget;
  timestampMs?: number;
  attempted: boolean;
  failed: boolean;
}
export interface XopcChatAttachment { type: string; name: string; mimeType: string; size: number; data: string; workspaceRelativePath?: string; uri?: string; duration?: number; }
export interface XopcInputState { conversationId?: string; activeRunId?: string; preparation?: XopcSessionPreparation; }
export interface XopcInputResult { state: XopcInputState; }
export interface XopcRun { active: boolean; runId?: string; }
export interface XopcAbort { runId: string; }
export interface XopcRename { name: string; }
export interface XopcStreamToolActivity {
  id?: string;
  category?: string;
  action?: string;
  status?: string;
  label?: string;
  ambientLabel?: string;
  target?: string;
  detail?: string;
  durationMs?: number;
  internal?: boolean;
}
export interface XopcLiveExecutionStatus {
  seq: number;
  phase: string;
  source?: string;
  text: string;
  ambientText?: string;
  carouselHints?: string[];
  ambientHints?: string[];
  locale?: string;
}
export interface XopcStreamUserMessageMetadata { steered?: boolean; clientMessageId?: string; replyTo?: XopcMessageReplyTo; }
export interface XopcStreamUserMessage { role?: string; turnId?: string; content?: string | XopcContentBlock[]; attachments?: XopcHistoryMedia[]; media?: XopcHistoryMedia[]; metadata?: XopcStreamUserMessageMetadata; timestamp?: number; }
export interface XopcStreamPayload { delta?: string; messageId?: string; transcriptEntryId?: string; message?: string | XopcStreamUserMessage; toolName?: string; status?: string;
  kind?: string; surfaceId?: string; operation?: string; revision?: number; title?: string; preferredDisplayMode?: string;
  closeReason?: string | null; lastSubmission?: XopcUiSurfaceSubmissionReceipt | null; messagesV09?: XopcA2uiPacket[]; mcpAppState?: Object;
  stage?: string; toolCallId?: string; activity?: XopcStreamToolActivity; liveStatus?: XopcLiveExecutionStatus; textSurface?: string;
  offset?: number; deliveries?: XopcProductDelivery[]; generatedMediaId?: string;
  args?: Object; result?: Object; details?: Object; textDelta?: string; presentation?: string;
  command?: string; cwd?: string; exitCode?: number; timedOut?: boolean; diff?: string; review?: XopcContentBlock;
  plan?: XopcPlanStep[]; explanation?: string; uri?: string; mimeType?: string; name?: string;
}
export function streamErrorMessage(payload: XopcStreamPayload): string {
  return typeof payload.message === 'string' ? payload.message : '';
}
export function streamUserMessage(payload: XopcStreamPayload): XopcStreamUserMessage | undefined {
  return typeof payload.message === 'object' && payload.message !== null ? payload.message : undefined;
}
export function streamUserMessageText(msg: XopcStreamUserMessage): string {
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    const parts: string[] = [];
    for (let i = 0; i < msg.content.length; i++) {
      const block = msg.content[i];
      if (block.type === 'text' && block.text) parts.push(block.text);
    }
    return parts.join('\n');
  }
  return '';
}
export function streamUserMessageRawMedia(msg: XopcStreamUserMessage): XopcHistoryMedia[] {
  const merged: XopcHistoryMedia[] = [];
  if (Array.isArray(msg.media)) {
    for (let i = 0; i < msg.media.length; i++) merged.push(msg.media[i]);
  }
  if (Array.isArray(msg.attachments)) {
    for (let i = 0; i < msg.attachments.length; i++) merged.push(msg.attachments[i]);
  }
  return merged;
}
export interface XopcStreamEvent { type: string; status?: string; runId: string; conversationId: string; payload: XopcStreamPayload; }
export interface XopcChatTool { id: string; name: string; input?: Object; result?: string; isError?: boolean; status?: string; details?: Object; }
export interface XopcLiveActivityTool {
  id: string;
  kind: string;
  status: string;
  label?: string;
  ambientLabel?: string;
  target?: string;
  detail?: string;
  durationMs?: number;
  internal?: boolean;
}
export interface XopcLiveStepRow {
  id: string;
  kind: string;
  title: string;
  target?: string;
  count: number;
  meta?: string;
  status: string;
}
export interface XopcChatRow { id: string; role: string; text: string; thinking?: string; tools?: string; media?: XopcHistoryMedia[]; refs?: XopcContextRef[];
  a2uiUpdates?: XopcA2uiUpdate[];
  timestampMs?: number;
  transcriptEntryId?: string; agentReaction?: XopcAgentReaction;
  replyTo?: XopcMessageReplyTo;
  deliveries?: XopcProductDelivery[];
  generatedMediaIds?: string[];
  sendState?: string;
  toolCalls?: XopcChatTool[]; toolResultId?: string; toolResultError?: boolean; toolResultDetails?: Object;
  memoryReceipts?: XopcMemoryReceipt[];
  blocks?: XopcChatBlock[]; outcome?: XopcTurnOutcome; turnId?: string; live?: boolean; progress?: string; sourceIds?: string[];
  activityTools?: XopcLiveActivityTool[]; activityUpdatedAtMs?: number; executionActivity?: boolean; runStatus?: string;
  liveStatus?: XopcLiveExecutionStatus;
  textSurface?: string;
  voiceCallSummary?: XopcVoiceCallSummary;
}
export interface XopcDrawerProfile { profile?: XopcProfileFields; suggestedCallName?: string; }
export interface XopcProfileFields { callName?: string; role?: string; }
export interface XopcSessionGroup { id: string; label: string; items: XopcSessionItem[]; }
export interface XopcModelThinking { mode: string; initialValue: string; options: string[]; }
export interface XopcModelServiceTier { id: string; label: string; description?: string; isDefault?: boolean; }
export interface XopcChatModel { id: string; name?: string; description?: string; displayNames?: Record<string, string>; thinking?: XopcModelThinking; serviceTiers?: XopcModelServiceTier[]; }
export interface XopcChatModels { defaultId?: string; models?: XopcChatModel[]; items?: XopcChatModel[]; }
export interface XopcAgentSkillConfig { mode?: string; include?: string[]; }
export interface XopcAgentEffective { skills?: XopcAgentSkillConfig; }
export interface XopcChatAgentExecution { kind?: string; }
export interface XopcChatAgentOverride { purpose?: string; execution?: XopcChatAgentExecution; }
export interface XopcChatAgent { override?: XopcChatAgentOverride; execution?: XopcChatAgentExecution; id: string; name?: string; description?: string; avatar?: string; effective?: XopcAgentEffective; }
export interface XopcChatAgents { defaultId: string; agents: XopcChatAgent[]; }
export interface XopcActivityDetail { default: string; override: string | null; effective: string; source: string; }
export interface XopcAgentConfig { model?: string; thinkingLevel?: string; serviceTier?: string; activityDetail?: XopcActivityDetail; effectiveWorkspacePath?: string; workingDirectoryLocked?: boolean; configVersion?: number; transcriptId?: string; }
export interface XopcSessionApprovalGrant { id: string; signature: string; label: string; grantedAt?: number; toolName?: string; }
export interface XopcSessionInteractionPolicyDetail { mode: string; access: string; approvalTier?: string; }
export interface XopcSessionInteractionPolicyPayload { policy?: XopcSessionInteractionPolicyDetail; approvalTier: string; nativeSandboxAvailable?: boolean; grants?: XopcSessionApprovalGrant[]; }
export interface XopcSessionInteractionPolicyPatch { approvalTier?: string; mode?: string; }
export interface XopcSessionApprovalRevokePayload { revoked: boolean; grants?: XopcSessionApprovalGrant[]; }
export interface XopcTrustPolicyPayload { defaultActionLevel?: string; defaultApprovalTier?: string; nativeSandboxAvailable?: boolean; }
export interface XopcTrustPolicyPatch { defaultApprovalTier?: string; }
export interface XopcSessionPreparation { operationId: string; revision: number; state: string; lastError?: string; executionMode?: string; }
export interface XopcContextRef { kind: string; sourceId: string; expectedVersion: string; title?: string; }
export interface XopcContextWorkItem { id: string; title: string; status?: string; }
export interface XopcContextDelegatedTask { id: string; title: string; status: string; runStatus?: string; latestUpdate?: string; }
export interface XopcContextWork {
  project?: XopcContextWorkItem;
  task?: XopcContextWorkItem;
  delegatedTasks?: XopcContextDelegatedTask[];
  delegatedTaskCount?: number;
}
export interface XopcContextSource { kind?: string; id: string; title?: string; unavailable?: boolean; }
export interface XopcChatEnvironment { kind: string; rootPath: string; available: boolean; branch?: string; headSha?: string; }
export interface XopcContextSummary { conversationId: string; work: XopcContextWork; sources: XopcContextSource[]; sourcesHasMore: boolean; environment?: XopcChatEnvironment; unavailableSections: string[]; }
export interface XopcContextResult { summary: XopcContextSummary; }
export interface XopcEnvironmentOptions { localAvailable: boolean; worktreeUnavailableReason?: string; }
export interface XopcEnvironmentResult { options: XopcEnvironmentOptions; }
export interface XopcHostDirectory { name: string; absolutePath: string; isDirectory: boolean; }
export interface XopcHostDirectories { currentPath: string; parentPath?: string; entries: XopcHostDirectory[]; }
export interface XopcWorkingDirectory { workingDirectory: string; }
export interface XopcReferenceItem { kind: string; id: string; title: string; description: string; version: string; relativePath?: string; directory?: boolean; mimeType?: string; size?: number; }


export interface XopcNextTurnSuggestion {
  id: string;
  conversationId: string;
  transcriptId: string;
  agentId: string;
  locale: string;
  prompt: string;
  expiresAt: number;
}

export interface XopcNextTurnSuggestionResponse {
  status: string;
  suggestion?: XopcNextTurnSuggestion;
}

export interface XopcSecretRequestField {
  id: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  secret?: boolean;
}

export interface XopcSecretRequestView {
  requestId: string;
  conversationId: string;
  runId: string;
  toolCallId: string;
  label: string;
  reason: string;
  url?: string;
  placeholder?: string;
  delivery: string;
  fields?: XopcSecretRequestField[];
  status: string;
  supportsReference: boolean;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
}

export interface XopcSecretReference {
  provider: string;
  reference: string;
}

export interface XopcSecretSubmission {
  action: string;
  value?: string;
  values?: Record<string, string>;
  reference?: XopcSecretReference;
}

export interface XopcSecretRequestsListResponse {
  requests: XopcSecretRequestView[];
}

export interface XopcSecretRequestErrorBody {
  code: string;
  message: string;
}

export interface XopcSecretRequestResponseResult {
  ok?: boolean;
  request?: XopcSecretRequestView;
  error?: XopcSecretRequestErrorBody;
}

export interface XopcValidatedSecretUrl {
  href: string;
  host: string;
}

export interface XopcSecretStreamPayload extends XopcStreamPayload {
  requestId?: string;
  conversationId?: string;
  runId?: string;
  label?: string;
  reason?: string;
  url?: string;
  placeholder?: string;
  delivery?: string;
  fields?: XopcSecretRequestField[];
  supportsReference?: boolean;
  createdAt?: number;
  updatedAt?: number;
  expiresAt?: number;
}

interface XopcSecretHttpErrorLike {
  status?: number;
  body?: string;
  message?: string;
}

export const SECRET_REQUEST_SINGLE_KEY: string = '__single__';
export const SECRET_REQUEST_MAX_VALUE_LENGTH: number = 32768;
export const SECRET_REQUEST_MAX_REFERENCE_LENGTH: number = 1024;
export const ONE_PASSWORD_PROVIDER_ID: string = 'one_password';

const ONE_PASSWORD_REF_PATTERN: RegExp = new RegExp('^op://[^/\\r\\n]+(?:/[^/\\r\\n]+){2,3}(?:\\?[a-z-]+=[A-Za-z0-9_-]+)?$');
const IPV4_OR_HOSTNAME_PATTERN: RegExp = new RegExp('^[A-Za-z0-9.-]+$');
const DIGITS_PATTERN: RegExp = new RegExp('^\\d{1,5}$');
const IPV6_CHARS_PATTERN: RegExp = new RegExp('^[0-9A-Fa-f:]+$');

export function validateSecretPageUrl(raw?: string): XopcValidatedSecretUrl | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\r\n\u0000-\u001f]/.test(trimmed)) return undefined;
  const lower = trimmed.toLowerCase();
  let prefixLength = 0;
  if (lower.startsWith('https://')) prefixLength = 8;
  else if (lower.startsWith('http://')) prefixLength = 7;
  else return undefined;

  let authority = trimmed.slice(prefixLength);
  const slashIndex = authority.indexOf('/');
  const queryIndex = authority.indexOf('?');
  const hashIndex = authority.indexOf('#');
  let cutIndex = authority.length;
  if (slashIndex >= 0 && slashIndex < cutIndex) cutIndex = slashIndex;
  if (queryIndex >= 0 && queryIndex < cutIndex) cutIndex = queryIndex;
  if (hashIndex >= 0 && hashIndex < cutIndex) cutIndex = hashIndex;
  authority = authority.slice(0, cutIndex);

  if (!authority || authority.includes('@')) return undefined;

  let hostname = '';
  if (authority.startsWith('[')) {
    const closeIndex = authority.indexOf(']');
    if (closeIndex <= 1) return undefined;
    const inner = authority.slice(1, closeIndex);
    if (!IPV6_CHARS_PATTERN.test(inner) || !inner.includes(':')) return undefined;
    const remainder = authority.slice(closeIndex + 1);
    if (remainder.length > 0) {
      if (!remainder.startsWith(':')) return undefined;
      const portText = remainder.slice(1);
      if (!DIGITS_PATTERN.test(portText)) return undefined;
      const port = Number.parseInt(portText, 10);
      if (port < 1 || port > 65535) return undefined;
    }
    hostname = '[' + inner.toLowerCase() + ']';
  } else {
    const firstColon = authority.indexOf(':');
    const lastColon = authority.lastIndexOf(':');
    if (firstColon !== lastColon) return undefined;
    const hostPart = firstColon >= 0 ? authority.slice(0, firstColon) : authority;
    if (firstColon >= 0) {
      const portText = authority.slice(firstColon + 1);
      if (!DIGITS_PATTERN.test(portText)) return undefined;
      const port = Number.parseInt(portText, 10);
      if (port < 1 || port > 65535) return undefined;
    }
    if (!hostPart || hostPart.startsWith('.') || hostPart.endsWith('.') || hostPart.includes('..')
      || hostPart.startsWith('-') || hostPart.endsWith('-') || !IPV4_OR_HOSTNAME_PATTERN.test(hostPart)) {
      return undefined;
    }
    hostname = hostPart.toLowerCase();
  }

  return { href: trimmed, host: hostname };
}

export function canUseSecretReference(request: XopcSecretRequestView): boolean {
  return request.supportsReference === true && (!request.fields || request.fields.length === 0);
}

export function validateSecretReference(reference: string): boolean {
  const trimmed = reference.trim();
  if (!trimmed || trimmed.length > SECRET_REQUEST_MAX_REFERENCE_LENGTH) return false;
  if (trimmed.includes('\r') || trimmed.includes('\n')) return false;
  return ONE_PASSWORD_REF_PATTERN.test(trimmed);
}

export function hasOwnSecretValue(values: Record<string, string>, key: string): boolean {
  return Object.keys(values).includes(key);
}

export function readOwnSecretValue(values: Record<string, string>, key: string): string {
  const keys = Object.keys(values);
  const index = keys.indexOf(key);
  if (index < 0) return '';
  const allValues = Object.values(values);
  return index < allValues.length ? (allValues[index] ?? '') : '';
}

export function secretValuesFromMap(source: Map<string, string>): Record<string, string> {
  const pairs: string[] = [];
  source.forEach((value: string, key: string): void => {
    pairs.push(JSON.stringify(key) + ':' + JSON.stringify(value));
  });
  if (pairs.length === 0) return {};
  return JSON.parse('{' + pairs.join(',') + '}') as Record<string, string>;
}

export function withOwnSecretValue(target: Record<string, string>, key: string, value: string): Record<string, string> {
  const next = new Map<string, string>();
  const keys = Object.keys(target);
  const vals = Object.values(target);
  for (let i = 0; i < keys.length; i++) {
    next.set(keys[i], vals[i] ?? '');
  }
  next.set(key, value);
  return secretValuesFromMap(next);
}

export function canSaveSecretRequest(
  request: XopcSecretRequestView,
  useReference: boolean,
  values: Record<string, string>,
  reference: string,
): boolean {
  if (request.status !== 'pending') return false;
  if (useReference && canUseSecretReference(request)) {
    return validateSecretReference(reference);
  }
  if (request.fields && request.fields.length > 0) {
    let nonBlankCount = 0;
    for (let i = 0; i < request.fields.length; i++) {
      const field = request.fields[i];
      const raw = readOwnSecretValue(values, field.id);
      if (raw.length > SECRET_REQUEST_MAX_VALUE_LENGTH) return false;
      if (raw.trim().length === 0) {
        if (field.required !== false) return false;
      } else {
        nonBlankCount++;
      }
    }
    return nonBlankCount > 0;
  }
  const single = readOwnSecretValue(values, SECRET_REQUEST_SINGLE_KEY);
  return single.trim().length > 0 && single.length <= SECRET_REQUEST_MAX_VALUE_LENGTH;
}

export function buildSecretSubmission(
  request: XopcSecretRequestView,
  useReference: boolean,
  values: Record<string, string>,
  reference: string,
): XopcSecretSubmission | undefined {
  if (!canSaveSecretRequest(request, useReference, values, reference)) return undefined;
  if (useReference && canUseSecretReference(request)) {
    const refObj: XopcSecretReference = {
      provider: ONE_PASSWORD_PROVIDER_ID,
      reference: reference.trim(),
    };
    return { action: 'save', reference: refObj };
  }
  if (request.fields && request.fields.length > 0) {
    const mapped = new Map<string, string>();
    for (let i = 0; i < request.fields.length; i++) {
      const field = request.fields[i];
      const raw = readOwnSecretValue(values, field.id);
      if (raw.trim().length > 0) {
        mapped.set(field.id, raw);
      }
    }
    return { action: 'save', values: secretValuesFromMap(mapped) };
  }
  return { action: 'save', value: readOwnSecretValue(values, SECRET_REQUEST_SINGLE_KEY) };
}

export function extractSecretRequestErrorMessage(error: Error, zh: boolean = false): string {
  const failure = error as XopcSecretHttpErrorLike;
  if (typeof failure.body === 'string' && failure.body.trim().length > 0) {
    try {
      const parsed = JSON.parse(failure.body) as XopcSecretRequestResponseResult;
      const serverMessage = parsed.error?.message?.trim() ?? '';
      if (serverMessage.length > 0) return serverMessage;
    } catch (_) {
      // Ignore non-JSON error body and fall through to status mapping.
    }
  }
  if (failure.status === 422) {
    return zh
      ? '无法从密码管理器读取该密钥，请解锁后重试或改用直接输入。'
      : 'Could not read the secret from the secret provider. Unlock it and try again, or enter the value.';
  }
  if (failure.status === 403) {
    return zh
      ? '当前设备没有使用密码管理器引用的权限，请改用直接输入。'
      : 'This device does not have permission to use password manager references.';
  }
  if (failure.status === 409) {
    return zh
      ? '该密钥请求已处理或已取消。'
      : 'This secret request is no longer pending.';
  }
  if (failure.status === 400) {
    return zh
      ? '输入内容无效，请检查后重试。'
      : 'Invalid secret input. Please check and try again.';
  }
  const msg = failure.message?.trim() ?? '';
  if (msg && !msg.startsWith('HTTP_')) return msg;
  return zh ? '安全保存失败，请重试。' : 'Failed to save secret. Please try again.';
}

export function sanitizeSecretRequestView(item: XopcSecretRequestView, forcedSupportsReference?: boolean): XopcSecretRequestView {
  const safeUrl = validateSecretPageUrl(item.url);
  return {
    requestId: item.requestId,
    conversationId: item.conversationId,
    runId: item.runId,
    toolCallId: item.toolCallId,
    label: item.label,
    reason: item.reason,
    url: safeUrl ? safeUrl.href : undefined,
    placeholder: item.placeholder,
    delivery: item.delivery === 'file' ? 'file' : 'tool',
    fields: item.fields ? item.fields.map((field: XopcSecretRequestField): XopcSecretRequestField => ({
      id: field.id,
      label: field.label,
      placeholder: field.placeholder,
      required: field.required,
      secret: field.secret,
    })) : undefined,
    status: item.status,
    supportsReference: forcedSupportsReference !== undefined ? forcedSupportsReference : item.supportsReference === true,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    expiresAt: item.expiresAt,
  };
}

export function upsertSecretRequest(
  current: XopcSecretRequestView[],
  incoming: XopcSecretRequestView,
  fromRealtime: boolean,
): XopcSecretRequestView[] {
  const index = current.findIndex((entry: XopcSecretRequestView): boolean => entry.requestId === incoming.requestId);
  const existing = index >= 0 ? current[index] : undefined;
  const authoritativeSupportsRef = fromRealtime
    ? (existing ? existing.supportsReference : false)
    : incoming.supportsReference === true;
  const sanitized = sanitizeSecretRequestView(incoming, authoritativeSupportsRef);
  if (index < 0) {
    return current.concat([sanitized]);
  }
  return current.map((entry: XopcSecretRequestView, i: number): XopcSecretRequestView => i === index ? sanitized : entry);
}
