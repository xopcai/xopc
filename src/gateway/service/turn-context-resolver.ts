import { buildBrowserTabAgentContext } from '../../agent/source-context/browser-tab.js';
import { buildFileAgentContext } from '../../agent/source-context/file-context.js';
import { buildResultAgentContext } from '../../agent/source-context/result-context.js';
import { buildSessionAgentContext } from '../../agent/source-context/session-context.js';
import { buildTaskAgentContext } from '../../agent/source-context/task-context.js';
import { buildUserAssertionAgentContext } from '../../agent/source-context/user-assertion-context.js';
import { RealtimeExtensionBrowserProvider } from '../../browser/providers/realtime-extension.js';
import type { Config } from '../../config/schema.js';
import type { NoteRecordingsService } from '../../notes/recordings/index.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import type { FileSpaceService } from '../../files/file-service.js';
import { buildNoteAgentContext, type NotesService } from '../../notes/index.js';
import type { SessionIndex } from '../../session/index.js';
import { workbookReferenceContext } from '../../space/workbook-turn.js';
import { getBrowserTabBindingById } from '../../storage/sqlite/browser-tab-binding-repository.js';
import { TaskRepository } from '../../tasks/index.js';
import type { GatewayAgentRunner } from './agent-runner.js';

export interface GatewayTurnContextResolverDeps {
  sessionIndex: SessionIndex;
  notesService: NotesService;
  noteRecordings: NoteRecordingsService;
  endpointTools: EndpointToolRuntime;
  getConfig: () => Config;
  getFileSpaces: () => FileSpaceService;
}

type ResolveTurnContextFn = NonNullable<ConstructorParameters<typeof GatewayAgentRunner>[0]['resolveTurnContext']>;

export function createGatewayTurnContextResolver(deps: GatewayTurnContextResolverDeps): ResolveTurnContextFn {
  return async (ref, conversationId) => {
    if (ref.kind === 'workbook') return workbookReferenceContext(ref.sourceId, ref.expectedVersion);
    if (ref.kind === 'result') return buildResultAgentContext(conversationId, ref.sourceId, ref.expectedVersion);
    if (ref.kind === 'task') return buildTaskAgentContext(new TaskRepository().get(ref.sourceId), ref.expectedVersion);
    if (ref.kind === 'user_assertion') {
      const metadata = await deps.sessionIndex.getSessionMetadata(conversationId);
      return buildUserAssertionAgentContext(ref.sourceId, ref.expectedVersion, metadata?.agentId);
    }
    if (ref.kind === 'file') {
      const files = deps.getFileSpaces();
      const space = await files.forContext('session', conversationId).catch(() => null);
      if (!space) return null;
      return buildFileAgentContext(
        files,
        ref.sourceId,
        ref.expectedVersion,
        space.id,
      );
    }
    if (ref.kind === 'session') {
      const [metadata, messages] = await Promise.all([
        deps.sessionIndex.getSessionMetadata(ref.sourceId),
        deps.sessionIndex.getStore().loadMessages(ref.sourceId),
      ]);
      return buildSessionAgentContext(metadata, messages, ref.expectedVersion);
    }
    if (ref.kind === 'browser_tab') {
      const binding = getBrowserTabBindingById(ref.sourceId);
      if (
        !binding
        || binding.conversationId !== conversationId
        || (ref.expectedVersion && ref.expectedVersion !== binding.documentId)
      ) {
        return null;
      }
      const wire = await new RealtimeExtensionBrowserProvider(deps.endpointTools).send({
        action: 'observe',
        sessionId: `context:${binding.conversationId}`,
        target: { kind: 'attached_tab', bindingId: binding.id },
        visual: 'never',
      }).catch(() => null);
      if (!wire?.result.ok || !wire.result.receipt.observation) return null;
      return buildBrowserTabAgentContext(ref.sourceId, wire.result.receipt.observation, ref.expectedVersion);
    }
    const note = await deps.notesService.getNote(ref.sourceId);
    if (!note || note.status === 'trashed') return null;
    if (ref.expectedVersion && ref.expectedVersion !== String(note.updatedAt)) return null;
    const context = await buildNoteAgentContext({
      note,
      notesService: deps.notesService,
      recordings: await deps.noteRecordings.list(note.id).catch(() => []),
      config: deps.getConfig(),
    });
    const { images: _images, ...snapshot } = context;
    return snapshot;
  };
}
