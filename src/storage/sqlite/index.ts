export { resolveXopcDatabasePath, XOPC_DB_FILENAME } from './paths.js';
export {
  XOPC_DB_SCHEMA_VERSION,
  XOPC_DB_BASELINE_SCHEMA_VERSION,
  SCHEMA_META_SCHEMA_VERSION_KEY,
  ensureXopcDatabaseSchema,
  readSchemaVersionForTest,
  readSchemaVersion,
} from './schema.js';
export { DatabaseSchemaTooNewError, DatabaseSchemaTooOldError } from './schema-errors.js';
export {
  closeXopcDatabase,
  getXopcDatabase,
  isXopcDatabaseOpen,
  openXopcDatabase,
  requireXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  type OpenXopcDatabaseOptions,
  type XopcDatabase,
} from './connection.js';
export { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';
export {
  deleteBrowserTabBinding,
  deleteBrowserTabBindingsByEndpoint,
  deleteBrowserTabBindingsByPrincipal,
  getBrowserTabBinding,
  getBrowserTabBindingById,
  setBrowserTabBinding,
} from './browser-tab-binding-repository.js';
export {
  authenticateDeviceAccessToken,
  buildRefreshProofMessage,
  createDevice,
  DeviceRefreshReuseError,
  getDevice,
  issueDeviceTokenPair,
  listDevices,
  revokeDevice,
  rotateDeviceRefreshToken,
  type DeviceAccessIdentity,
  type DevicePlatform,
  type DevicePublicKeyJwk,
  type DeviceRecord,
  type DeviceTokenPair,
} from './device-access-repository.js';
export {
  clearGatewayIdentityForTest,
  getOrCreateGatewayIdentity,
  signGatewayPayload,
  type GatewayIdentity,
} from './gateway-identity-repository.js';
export {
  createDevicePairingSetup,
  getMaxActiveMobilePairingExpiresAt,
  isDevicePairingSetupActive,
  type DevicePairingSetup,
  type DeviceRoute,
} from './device-pairing-repository.js';
export {
  claimContextExtractionRun,
  finishContextExtractionRun,
  getContextExtractionRun,
  listContextExtractionOutputs,
  listContextExtractionRuns,
  type ContextExtractionOutput,
  type ContextExtractionRun,
  type ContextExtractionStatus,
  type ContextObjectType,
} from './context-extraction-repository.js';
export {
  createCollaborationRule,
  getCollaborationRule,
  listCollaborationRules,
  setCollaborationRuleStatus,
  type CollaborationRule,
} from './collaboration-rule-repository.js';
export { createContextEvidence, type ContextEvidence } from './context-evidence-repository.js';
export {
  getUserPerson,
  getUserPeopleIndexState,
  listUserPeople,
  mergeUserPeople,
  replaceUserPeopleIndex,
  summarizeUserPeople,
  updateUserPerson,
} from './user-people-repository.js';
export {
  cancelQueuedSessionInput,
  claimNextSessionInput,
  findSessionInput,
  finishSessionInputRun,
  getSessionInputState,
  getSessionInputById,
  insertSessionInput,
  listActiveSessionInputExecutions,
  listActiveSessionInputRuns,
  listTaskUpdateRunIds,
  listTaskUpdateTriggers,
  mutateQueuedSessionInput,
  recoverSessionInputState,
  setSessionInputStatus,
  type SessionInput,
  type SessionInputDelivery,
  type SessionInputPayload,
  type SessionInputState,
  type TaskUpdateTrigger,
  type SessionInputStatus,
} from './session-input-repository.js';
export {
  consumeClarificationApproval,
  consumeClarificationResume,
  createClarificationWait,
  getActiveClarification,
  getClarification,
  getClarificationResumeInput,
  getClarificationSnapshot,
  isClarificationSuspended,
  resolveClarification,
  supersedeActiveClarification,
  type CreateClarificationInput,
  type ResolveClarificationInput,
  type ResolveClarificationResult,
} from './clarification-wait-repository.js';
export {
  cancelActiveSecretRequests,
  consumeSecretResume,
  createSecretRequest,
  getSecretRequest,
  getSecretResumeInput,
  isSecretRequestSuspended,
  listSecretRequests,
  resolveSecretRequest,
  type CreateSecretRequestInput,
  type ResolveSecretRequestInput,
  type ResolveSecretRequestResult,
  type SecretRequestRecord,
} from './secret-request-repository.js';
export {
  replaceLatestSessionTurnAndQueueInput,
  validateLatestSessionTurnTarget,
  type ReplaceLatestSessionTurnInput,
  type ReplaceLatestSessionTurnResult,
} from './session-turn-replace-repository.js';
export {
  acknowledgeHomeAttention,
  isHomeAttentionAcknowledged,
  type HomeAttentionSubjectKind,
} from './home-attention-repository.js';
export {
  claimNextConnectorLearningJob,
  enqueueConnectorLearningJob,
  listConnectorLearningJobs,
  recoverStaleConnectorLearningJobs,
  setConnectorLearningPaused,
  updateConnectorLearningJob,
  type ConnectorLearningJob,
  type ConnectorLearningMode,
  type ConnectorLearningPhase,
  type ConnectorLearningStatus,
} from './connector-learning-repository.js';
export {
  appendComposerInputHistory,
  clearComposerInputHistory,
  listComposerInputHistory,
  COMPOSER_INPUT_HISTORY_LIMIT,
  type ComposerInputHistoryItem,
} from './composer-input-history-repository.js';
export {
  bindEndpointPrincipal,
  createEndpointPrincipal,
  getEndpointPrincipal,
  listEndpointPrincipals,
  revokeEndpointPrincipal,
  touchEndpointPrincipal,
  type EndpointPrincipal,
} from './endpoint-principal-repository.js';
export {
  finishEndpointToolInvocationAudit,
  listEndpointToolInvocationAuditPage,
  startEndpointToolInvocationAudit,
  type EndpointToolInvocationAudit,
  type EndpointToolInvocationAuditPage,
} from './endpoint-tool-invocation-repository.js';
export {
  getInteractionState,
  setInteractionState,
  updateInteractionStateFromMessage,
  type InteractionState,
} from './interaction-state-repository.js';
export {
  getSessionTaskPlan,
  setSessionTaskPlan,
  type SessionTaskPlan,
  type SessionTaskPlanItem,
  type SessionTaskPlanItemStatus,
} from './session-task-plan-repository.js';
export {
  buildDefaultSessionMetadata,
  type SessionMetadataSeed,
} from './session-metadata.js';
export {
  buildGlobalSessionStats,
  classifyStoredRow,
  estimateTokensFromMessages,
  extractFtsContent,
  metadataToSessionInsert,
  sessionConfigRowToConfig,
  sessionRowToMetadata,
  transcriptEntryRowToStoredRow,
  type SessionConfigRow,
  type SessionRow,
  type TranscriptEntryRow,
} from './row-mappers.js';
export {
  archiveOldSessionRecords,
  deleteSessionRecord,
  ensureSessionRecord,
  findMainSessionRecord,
  getCurrentTranscriptId,
  getGlobalSessionStats,
  findConversationIdByTranscriptId,
  getSessionMetadata,
  incrementSessionStatsOnAppend,
  listSessionMetadata,
  listSessionsByAccount,
  listSessionsByAgent,
  listSessionsByPeer,
  patchSessionMetadata,
  resetSessionRecord,
  resolveSessionAgentId,
  updateSessionStats,
} from './session-repository.js';
export {
  getSidebarLayout,
  replaceSidebarLayout,
  sortBySidebarLayout,
  SidebarLayoutConflictError,
  type SidebarLayout,
} from './sidebar-layout-repository.js';
export {
  appendCompactionBoundaryIfUnchanged,
  appendMediaToAssistantTranscriptEntry,
  appendTranscriptEntry,
  findLatestAssistantTranscriptEntryId,
  getTranscriptSyncState,
  listCompactionBoundaries,
  loadLlmMessagesForSession,
  loadTranscriptDeltaMessages,
  loadTranscriptHistoryRowsForSession,
  loadTranscriptRows,
  loadTranscriptRowsForSession,
  loadCompactionSourceSnapshot,
  paginateTranscriptMessages,
  readSessionTranscriptEntries,
  replaceTranscriptRows,
  restoreBeforeCompactionBoundary,
  searchSessionTranscript,
  type CompactionSourceSnapshot,
  type SessionTranscriptReadOptions,
  type SessionTranscriptReadResult,
  type SessionTranscriptRecallMatch,
  type TranscriptSourceEntry,
} from './transcript-repository.js';
export {
  deleteNoteRecord,
  getNoteRecord,
  listNoteBacklinks,
  listNoteRecords,
  listNoteTagSummaries,
  syncNoteDiscussionIndex,
  upsertNoteRecord,
  type NoteBacklinkSummary,
  type NoteTagSummary,
} from './notes-repository.js';
export {
  deleteNoteAgentContextRecord,
  getNoteAgentContextRecord,
  upsertNoteAgentContextRecord,
  type NoteAgentContextRecord,
} from './note-agent-context-repository.js';
export {
  claimKnowledgeSourceItems,
  countKnowledgeSourceItems,
  completeKnowledgeSourceItemSynthesis,
  deleteKnowledgeSourceItems,
  finishKnowledgeSyncRun,
  getKnowledgeConsumerWatermark,
  getKnowledgeSourceCursor,
  getKnowledgeSourceItem,
  listKnowledgeSourceItems,
  listKnowledgeSourceChanges,
  listKnowledgeSyncRuns,
  pruneBoundedKnowledgeSourceItems,
  setKnowledgeSourceItemSynthesisStatus,
  setKnowledgeConsumerWatermark,
  setKnowledgeSourceCursor,
  startKnowledgeSyncRun,
  upsertKnowledgeSourceItems,
} from './knowledge-repository.js';
export {
  deleteSessionConfig,
  getSessionConfig,
  hasSessionConfig,
  setSessionConfig,
  updateSessionConfig,
} from './config-repository.js';
export {
  createObjectLinkRecord,
  deleteObjectLinkRecord,
  getActivityEventRecord,
  listActivityRecords,
  listObjectActivityRecords,
  listObjectLinkRecords,
  listProjectActivityRecords,
  recordActivityEvent,
} from './activity-repository.js';
export {
  appendConnectorExecutionAudit,
  claimConnectorWebhookDelivery,
  completeConnectorWebhookDelivery,
  consumeConnectorApproval,
  createConnectorApproval,
  decideConnectorApproval,
  deleteConnectorConnection,
  deleteConnectorInstallation,
  getConnectorConnection,
  getConnectorApproval,
  getConnectorInstallation,
  getCachedConnectorCatalogEntry,
  listCachedConnectorCatalogEntries,
  listConnectorActionMetadata,
  listConnectorApprovals,
  listConnectorConnections,
  listConnectorExecutionAudit,
  listConnectorInstallations,
  releaseConnectorWebhookDelivery,
  replaceConnectorCatalogEntries,
  upsertConnectorActionMetadata,
  upsertConnectorCatalogEntry,
  upsertConnectorConnection,
  upsertConnectorInstallation,
  type CachedConnectorCatalogEntry,
} from './connector-repository.js';
export {
  getConnectorAccount,
  listConnectorAccounts,
  refreshConnectorAccountCurrent,
  reconcileConnectorAccount,
} from './connector-account-repository.js';
export {
  getConnectorSyncPolicy,
  getConnectorSyncPolicyForConnection,
  listConnectorSyncPolicies,
  upsertConnectorSyncPolicy,
  type ConnectorSyncPolicy,
} from './connector-sync-policy-repository.js';
export {
  getUserTrustPolicy,
  setUserTrustPolicy,
} from './user-trust-repository.js';

export {
  createResearchCheckpoint,
  getResearchCheckpoint,
  claimResearchCheckpoint,
  saveResearchCheckpoint,
  recordResearchEvidence,
  recordResearchSearch,
  finishResearchCheckpoint,
  type StoredResearchCheckpoint,
} from './research-checkpoint-repository.js';
export {
  createUiSurface,
  getUiSurface,
  listUiSurfacesForTranscript,
  listUiSurfacesForConversation,
  appendUiSurfaceDataPatches,
  updateUiSurfaceState,
  transitionUiSurfaceStatus,
  deleteUiSurface,
  getUiSurfaceActionExecution,
  hasCompletedUiSurfaceComponentAction,
  listCompletedUiSurfaceComponentIds,
  recordUiSurfaceActionExecution,
  updateUiSurfaceActionExecutionResponse,
  supersedeUiSurface,
  supersedeOptInAgentTurnSurfacesForTranscript,
  type CreateUiSurfaceInput,
  type PersistedUiSurface,
  type PersistedUiSurfaceActionExecution,
} from './ui-surface-repository.js';
export {
  insertHiddenContext,
  listPendingHiddenContexts,
  listHiddenContextsForTranscript,
  markHiddenContextsConsumed,
  formatHiddenContextsForPrompt,
  type InsertHiddenContextInput,
} from './hidden-context-repository.js';
