import { readMcpConnectionGrant } from '../../../mcp/connection-grants.js';
import { registerMcpProductTools } from '../../../mcp/product-tools.js';
import { findRemoteMcpGrantByConnectionId } from '../../../mcp/remote-grants.js';
import { getUiSurface } from '../../../storage/sqlite/ui-surface-repository.js';
import { buildUiSurfaceStateSnapshot } from '../../../ui-surface/surface-service.js';
import { getGatewayFileSpaceService } from '../../files/file-space-service.js';
import type { GatewayService } from '../../service.js';
import { createGatewayProductDispatcher } from '../routes/capability-operations.js';
import { createDefaultMcpAppRuntimeBridge } from '../routes/mcp-apps.js';

export function createGatewayMcpDispatcher(service: GatewayService) {
  const dispatcher = createGatewayProductDispatcher({ service });
  const mcpAppBridge = createDefaultMcpAppRuntimeBridge({ service } as never);
  registerMcpProductTools(dispatcher, {
    getConfig: () => service.currentConfig,
    getProjects: () => service.projects,
    getFiles: () => getGatewayFileSpaceService(service),
    deleteSession: conversationId => service.sessions.delete(conversationId),
    onSessionChanged: conversationId => service.emit('session.updated', { key: conversationId }),
    getChatSchedules: () => service.chatScheduleServiceInstance,
    getChatPreviews: () => service.chatPreviews,
    getMcpAppBridge: () => mcpAppBridge,
    getMessageBus: () => service.messageBusInstance,
    resolveEndpointFile: (fileId, scope) => {
      const endpointTools = service.agentService.getEndpointTools?.();
      if (!endpointTools) return undefined;
      const file = endpointTools.uploads.getScopedFile(fileId, scope);
      if (!file) return undefined;
      const bytes = endpointTools.uploads.readFile(file.fileId);
      return bytes ? { file, bytes } : undefined;
    },
    onUiSurfaceEvent: (payload) => {
      const latest = getUiSurface(payload.surfaceId);
      if (latest) {
        service.emit('ui_surface.updated', buildUiSurfaceStateSnapshot(latest));
      }
    },
    getBrowserRuntime: () => service.agentService.getBrowserRuntime(),
    getBrowserVault: () => service.browserVault,
    checkBrowserReadiness: (preferredTarget, conversationId) => service.agentService.checkBrowserReadiness(preferredTarget, conversationId),
    getActiveRunId: conversationId => service.getActiveWebchatRunId(conversationId),
    emitBrowserInputForm: (view) => service.publishBrowserInteractionEvent(view.conversationId, 'browser_input_form', view),
    emitBrowserTakeover: (view) => service.publishBrowserInteractionEvent(view.conversationId, 'browser_takeover', view),
    notifyBrowserNeedsUser: (conversationId) => service.managedBrowserLive.notifyNeedsUser(conversationId),
    wake: () => service.dispatchTaskRuns(),
    stop: runId => service.stopDelegatedTaskRun(runId),
    deliverSteer: (conversationId, inputId) => service.deliverDelegatedTaskSteer(conversationId, inputId),
    resumeClarification: wait => service.resumeDelegatedRunClarification(wait),
    getGrantPolicy: principalId => {
      if (!principalId.startsWith('mcp:')) return undefined;
      const connectionId = principalId.slice('mcp:'.length);
      const remote = findRemoteMcpGrantByConnectionId(connectionId);
      if (remote) {
        return {
          maxConcurrentRuns: remote.maxConcurrentRuns,
          callback: remote.callback,
        };
      }
      const local = readMcpConnectionGrant(connectionId);
      if (local) {
        return {
          maxConcurrentRuns: local.maxConcurrentRuns,
          callback: local.callback,
        };
      }
      return undefined;
    },
  });
  return dispatcher;
}
