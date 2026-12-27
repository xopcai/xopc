import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type, type Static } from '@sinclair/typebox';

import type { Config } from '../../config/schema.js';
import {
  configuredImageGenerationModelRef,
  enqueueImageJob,
  getImageJob,
  listImageJobs,
  publicImageJob,
} from '../../image-generation/repository.js';
import { getCurrentTranscriptId } from '../../storage/sqlite/session-repository.js';
import { buildSharedImageGenerationProperties } from './image-generation-contract.js';

const schema = Type.Object({
  action: Type.Optional(Type.Union([Type.Literal('generate'), Type.Literal('inspect'), Type.Literal('list')])),
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 100, description: 'Short card title.' })),
  ...buildSharedImageGenerationProperties(4),
  parentId: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$', description: 'Completed job ID to revise.' })),
  imageUri: Type.Optional(Type.String({ maxLength: 512, description: 'Uploaded media:// URI for reference editing.' })),
  inputImages: Type.Optional(
    Type.Array(
      Type.Object({ source: Type.String({ minLength: 1, maxLength: 512 }) }),
      { maxItems: 4, description: 'Optional reference image sources (compatible alias for imageUri).' },
    ),
  ),
}, { additionalProperties: false });

type ImageGenerationToolInput = Static<typeof schema>;

export interface ImageGenerationToolDeps {
  getConversationId: () => string | undefined;
  getConfig: () => Config | undefined;
  getAgentId: () => string | undefined;
}

export function createImageGenerationTool(deps: ImageGenerationToolDeps): AgentTool<typeof schema> {
  return {
    name: 'image_generation',
    label: 'Generate image',
    description:
      'Generate or revise images asynchronously in this chat, or inspect prior jobs (`action="inspect"`). Pass `title` + `prompt` for new images, `parentId` to revise a prior job, or `imageUri` (`media://`) to edit an upload. Enqueues immediately without waiting—do not poll by regenerating.',
    parameters: schema,
    async execute(toolCallId, rawParams, signal) {
      const params = rawParams as ImageGenerationToolInput;
      signal?.throwIfAborted();
      const conversationId = deps.getConversationId();
      if (!conversationId) throw new Error('Image generation is available in interactive chat conversations.');
      const transcriptId = getCurrentTranscriptId(conversationId);
      if (!transcriptId) throw new Error('The current chat is unavailable.');

      const cfg = deps.getConfig();
      const agentId = deps.getAgentId();
      const { action: rawAction, inputImages, ...request } = params;
      const action = rawAction ?? 'generate';

      if (action === 'inspect' || action === 'list') {
        const modelRef = configuredImageGenerationModelRef(cfg, agentId);
        const selected = request.parentId ? getImageJob(conversationId, request.parentId) : undefined;
        const result = request.parentId
          ? { job: selected?.transcript_id === transcriptId ? publicImageJob(selected) : null }
          : {
              configured: Boolean(modelRef),
              modelRef,
              jobs: listImageJobs(conversationId, transcriptId).slice(0, 12),
            };
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result };
      }

      const resolvedImageUri = request.imageUri ?? inputImages?.[0]?.source;
      const result = enqueueImageJob(conversationId, transcriptId, toolCallId, {
        ...request,
        ...(resolvedImageUri ? { imageUri: resolvedImageUri } : {}),
        agentId,
      }, cfg);
      const receipt = result.job
        ? { id: result.job.id, workId: result.job.workId, versionNumber: result.job.versionNumber, state: result.job.state }
        : result;
      return { content: [{ type: 'text', text: JSON.stringify(receipt) }], details: receipt };
    },
  };
}
