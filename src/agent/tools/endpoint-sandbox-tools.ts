import { posix as pathPosix } from 'node:path';

import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { selectExecutionEndpoint } from '../../endpoint-tools/execution-router.js';
import type { AgentToolWithMetadata } from './metadata.js';

import {
  EndpointToolExecutionError,
  endpointToolRevision,
  type ArtifactBroker,
  type EndpointToolRuntime,
} from '../../endpoint-tools/index.js';

export interface EndpointSandboxToolsDeps {
  runtime: EndpointToolRuntime;
  getConversationId: () => string;
  artifactBroker?: ArtifactBroker;
  includeSandboxWorkspaceTools?: boolean;
}

function resolveStepEndpointId(
  runtime: EndpointToolRuntime,
  conversationId: string,
  explicitEndpointId?: string,
): string {
  const endpoints = [...runtime.registry.list(), ...(runtime.wakeProvider?.listWakeable() ?? [])];
  const explicit = explicitEndpointId?.trim();
  const pinned = runtime.targets.get(conversationId);
  const preferred = explicit || (!pinned ? runtime.targets.getDefaultEndpoint(conversationId) : undefined);
  const candidates = endpoints.filter(ep => ep.kind === 'sandbox' || (preferred ?? pinned?.endpointId) === ep.endpointId);
  const target = selectExecutionEndpoint(runtime, conversationId, candidates.map(ep => ep.endpointId), preferred);
  if (target) return target;
  throw new Error('NO_EXECUTION_ENDPOINT: Configure a default sandbox endpoint or select a target endpoint first');
}

function resolveDescriptorRevision(
  runtime: EndpointToolRuntime,
  endpointId: string,
  toolName: string,
): string {
  const activeTool = runtime.registry.getTool(endpointId, toolName);
  if (activeTool) return activeTool.revision;
  const wakeable = runtime.wakeProvider?.getWakeable(endpointId);
  const wakeableDescriptor = wakeable?.tools.find(t => t.name === toolName);
  if (wakeableDescriptor) return endpointToolRevision(wakeableDescriptor);
  return 'unknown';
}

function endpointKindPrefix(runtime: EndpointToolRuntime, endpointId: string): string {
  const active = runtime.registry.get(endpointId);
  if (active) return active.kind;
  const wakeable = runtime.wakeProvider?.getWakeable(endpointId);
  if (wakeable) return wakeable.kind;
  const colonIdx = endpointId.indexOf(':');
  if (colonIdx > 0) {
    const suffix = endpointId.slice(colonIdx + 1);
    if (['desktop', 'mobile', 'sandbox', 'bridge'].includes(suffix)) return suffix;
    const prefix = endpointId.slice(0, colonIdx);
    if (['desktop', 'mobile', 'sandbox', 'bridge'].includes(prefix)) return prefix;
  }
  return 'sandbox';
}

function extractJsonPayload(result: { content: Array<{ type: string; value?: unknown; text?: string }> }): unknown {
  const first = result.content[0];
  if (!first) return undefined;
  return first.type === 'json' ? first.value : first.text;
}

function resolveBroker(deps: EndpointSandboxToolsDeps): ArtifactBroker {
  const broker = deps.artifactBroker ?? deps.runtime.artifactBroker;
  if (!broker) {
    throw new Error('ARTIFACT_BROKER_UNAVAILABLE: No ArtifactBroker configured on Brain runtime');
  }
  return broker;
}

const SandboxListSchema = Type.Object({
  relativePath: Type.Optional(Type.String({ description: 'Relative directory inside the workspace. Defaults to root.' })),
  endpointId: Type.Optional(Type.String({ description: 'Optional explicit target endpoint ID override.' })),
});

const SandboxReadSchema = Type.Object({
  relativePath: Type.String({ minLength: 1, description: 'Relative file path inside the workspace.' }),
  endpointId: Type.Optional(Type.String({ description: 'Optional explicit target endpoint ID override.' })),
});

const SandboxWriteSchema = Type.Object({
  relativePath: Type.String({ minLength: 1, description: 'Relative file path inside the workspace.' }),
  text: Type.String({ description: 'UTF-8 file contents to write.' }),
  expectedVersion: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  endpointId: Type.Optional(Type.String({ description: 'Optional explicit target endpoint ID override.' })),
});

const SandboxExecSchema = Type.Object({
  cmd: Type.String({ minLength: 1, description: 'Shell command to execute inside the sandbox workspace.' }),
  cwd: Type.Optional(Type.String({ description: 'Optional relative working directory inside the workspace.' })),
  timeoutMs: Type.Optional(Type.Number({ minimum: 1000, maximum: 14_400_000 })),
  endpointId: Type.Optional(Type.String({ description: 'Optional explicit target endpoint ID override.' })),
});

const ArtifactExportSchema = Type.Object({
  relativePath: Type.String({ minLength: 1, description: 'Relative file path on the source endpoint to export.' }),
  endpointId: Type.Optional(Type.String({ description: 'Optional source endpoint ID override.' })),
  workspaceId: Type.Optional(Type.String({ description: 'Optional authorized folder UUID when exporting from a desktop endpoint with multiple folders.' })),
});

const ArtifactImportSchema = Type.Object({
  artifactUri: Type.String({ minLength: 16, description: 'Immutable artifact://sha256/<hex> URI returned by endpoint_export_artifact.' }),
  relativePath: Type.String({ minLength: 1, description: 'Destination relative path on the target endpoint.' }),
  endpointId: Type.Optional(Type.String({ description: 'Optional destination endpoint ID override.' })),
  workspaceId: Type.Optional(Type.String({ description: 'Optional authorized folder UUID when importing onto a desktop endpoint with multiple folders.' })),
});

function sanitizeArtifactFileName(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/').trim();
  const base = pathPosix.basename(normalized).replace(/[\u0000-\u001f\u007f"\\/]/g, '_').trim();
  return base || 'artifact.bin';
}

export interface EndpointExportedArtifactDetail {
  artifactUri: string;
  sha256: string;
  size: number;
  mimeType: string;
  fileName: string;
}

export interface EndpointSandboxToolDetails {
  endpointId: string;
  endpointKind: string;
  jobId?: string;
  artifact?: EndpointExportedArtifactDetail;
}

export function createEndpointSandboxTools(deps: EndpointSandboxToolsDeps): AgentTool[] {
  const invokeStep = async (
    toolCallId: string,
    explicitEndpointId: string | undefined,
    resolveToolName: (kindPrefix: string) => string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => {
    const conversationId = deps.getConversationId();
    const endpointId = resolveStepEndpointId(deps.runtime, conversationId, explicitEndpointId);
    const kindPrefix = endpointKindPrefix(deps.runtime, endpointId);
    const toolName = resolveToolName(kindPrefix);
    const descriptorRevision = resolveDescriptorRevision(deps.runtime, endpointId, toolName);
    const ep = deps.runtime.registry.get(endpointId) ?? deps.runtime.wakeProvider?.getWakeable(endpointId);
    const job = toolName === 'sandbox.command.run' && ep ? deps.runtime.jobs.create({
      conversationId, endpointId, deviceId: ep.principalId, deviceName: ep.displayName,
      kind: 'command', title: 'Sandbox command', initialStatus: 'running',
    }) : undefined;
    try {
      const result = await deps.runtime.invocations.invoke({
        endpointId,
        toolCallId,
        toolName,
        arguments: args,
        descriptorRevision,
        signal,
      });
      const payload = extractJsonPayload(result);
      if (job) {
        const code = (payload as { exitCode?: number } | undefined)?.exitCode;
        deps.runtime.jobs.transition(job.jobId, code === 0 ? 'succeeded' : 'failed',
          code === 0 ? undefined : { error: 'COMMAND_EXIT_' + (code ?? 'UNKNOWN') });
      }
      return { endpointId, endpointKind: kindPrefix, payload, jobId: job?.jobId };
    } catch (error) {
      if (job) deps.runtime.jobs.transition(job.jobId, 'unknown');
      if (error instanceof EndpointToolExecutionError && error.code === 'ENDPOINT_OFFLINE') {
        const active = deps.runtime.registry.get(endpointId);
        const wakeable = deps.runtime.wakeProvider?.getWakeable(endpointId);
        const displayName = active?.displayName ?? wakeable?.displayName ?? endpointId;
        const safeName = encodeURIComponent(displayName);
        throw new EndpointToolExecutionError(
          'ENDPOINT_OFFLINE',
          `[ENDPOINT_OFFLINE endpointId=${endpointId} kind=${kindPrefix} displayName=${safeName}] ${error.message}`,
          true,
        );
      }
      throw error;
    }
  };

  const listTool: AgentToolWithMetadata = {
    name: 'sandbox_list_dir',
    label: 'List Sandbox Directory',
    description: 'List files and directories in the execution endpoint workspace.',
    parameters: SandboxListSchema,
    supportsParallel: true,
    idempotent: true,
    async execute(toolCallId, raw, signal): Promise<AgentToolResult<EndpointSandboxToolDetails>> {
      const params = raw as Static<typeof SandboxListSchema>;
      const { endpointId, endpointKind, payload } = await invokeStep(
        toolCallId,
        params.endpointId,
        () => 'sandbox.workspace.list',
        params.relativePath ? { relativePath: params.relativePath } : {},
        signal,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        details: { endpointId, endpointKind },
      };
    },
  };

  const readTool: AgentToolWithMetadata = {
    name: 'sandbox_read_file',
    label: 'Read Sandbox File',
    description: 'Read a UTF-8 file from the execution endpoint workspace.',
    parameters: SandboxReadSchema,
    supportsParallel: true,
    idempotent: true,
    async execute(toolCallId, raw, signal): Promise<AgentToolResult<EndpointSandboxToolDetails>> {
      const params = raw as Static<typeof SandboxReadSchema>;
      const { endpointId, endpointKind, payload } = await invokeStep(
        toolCallId,
        params.endpointId,
        () => 'sandbox.workspace.read',
        { relativePath: params.relativePath },
        signal,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        details: { endpointId, endpointKind },
      };
    },
  };

  const writeTool: AgentTool = {
    name: 'sandbox_write_file',
    label: 'Write Sandbox File',
    description: 'Write a UTF-8 file inside the execution endpoint workspace.',
    parameters: SandboxWriteSchema,
    async execute(toolCallId, raw, signal): Promise<AgentToolResult<EndpointSandboxToolDetails>> {
      const params = raw as Static<typeof SandboxWriteSchema>;
      const { endpointId, endpointKind, payload } = await invokeStep(
        toolCallId,
        params.endpointId,
        () => 'sandbox.workspace.write',
        {
          relativePath: params.relativePath,
          text: params.text,
          ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
        },
        signal,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        details: { endpointId, endpointKind },
      };
    },
  };

  const execTool: AgentTool = {
    name: 'sandbox_exec_command',
    label: 'Execute Sandbox Command',
    description: 'Run a shell command inside the execution endpoint sandbox workspace.',
    parameters: SandboxExecSchema,
    async execute(toolCallId, raw, signal): Promise<AgentToolResult<EndpointSandboxToolDetails>> {
      const params = raw as Static<typeof SandboxExecSchema>;
      const { endpointId, endpointKind, payload, jobId } = await invokeStep(
        toolCallId,
        params.endpointId,
        () => 'sandbox.command.run',
        {
          cmd: params.cmd,
          ...(params.cwd ? { cwd: params.cwd } : {}),
          ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}),
        },
        signal,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        details: { endpointId, endpointKind, jobId },
      };
    },
  };

  const exportTool: AgentTool = {
    name: 'endpoint_export_artifact',
    label: 'Export Endpoint Artifact',
    description: 'Export a file from an endpoint into an immutable artifact://sha256/<hex> handle managed by the Brain ArtifactBroker.',
    parameters: ArtifactExportSchema,
    async execute(toolCallId, raw, signal): Promise<AgentToolResult<EndpointSandboxToolDetails>> {
      const params = raw as Static<typeof ArtifactExportSchema>;
      const broker = resolveBroker(deps);
      const targetEndpointId = resolveStepEndpointId(deps.runtime, deps.getConversationId(), params.endpointId);
      const slot = await broker.createUploadSlot({ endpointId: targetEndpointId });
      const { endpointId, endpointKind, payload } = await invokeStep(
        toolCallId,
        targetEndpointId,
        (kindPrefix) => `${kindPrefix}.artifact.export`,
        {
          ...(params.workspaceId?.trim() ? { workspaceId: params.workspaceId.trim() } : {}),
          relativePath: params.relativePath,
          uploadUrl: slot.uploadUrl,
          maxBytes: slot.maxBytes,
        },
        signal,
      );
      const report = payload as {
        ok?: boolean;
        error?: string;
        result?: { artifactUri: string; sha256: string; size: number; mimeType: string };
      } | undefined;
      if (!report?.ok || !report.result) {
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          details: { endpointId, endpointKind },
        };
      }
      const verified = await broker.finalizeUpload(slot.slotId, report.result);
      const fileName = sanitizeArtifactFileName(params.relativePath);
      const artifact: EndpointExportedArtifactDetail = {
        artifactUri: verified.artifactUri,
        sha256: verified.sha256,
        size: verified.size,
        mimeType: verified.mimeType,
        fileName,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, result: { ...verified, fileName } }) }],
        details: { endpointId, endpointKind, artifact },
      };
    },
  };

  const importTool: AgentTool = {
    name: 'endpoint_import_artifact',
    label: 'Import Endpoint Artifact',
    description: 'Import an immutable artifact://sha256/<hex> handle onto a target endpoint with server-verified SHA-256 integrity.',
    parameters: ArtifactImportSchema,
    async execute(toolCallId, raw, signal): Promise<AgentToolResult<EndpointSandboxToolDetails>> {
      const params = raw as Static<typeof ArtifactImportSchema>;
      const broker = resolveBroker(deps);
      const targetEndpointId = resolveStepEndpointId(deps.runtime, deps.getConversationId(), params.endpointId);
      const grant = await broker.createDownloadGrant(params.artifactUri, { endpointId: targetEndpointId });
      const { endpointId, endpointKind, payload } = await invokeStep(
        toolCallId,
        targetEndpointId,
        (kindPrefix) => `${kindPrefix}.artifact.import`,
        {
          ...(params.workspaceId?.trim() ? { workspaceId: params.workspaceId.trim() } : {}),
          artifactUri: grant.artifactUri,
          downloadUrl: grant.downloadUrl,
          expectedSha256: grant.expectedSha256,
          expectedSize: grant.expectedSize,
          relativePath: params.relativePath,
        },
        signal,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        details: { endpointId, endpointKind },
      };
    },
  };

  if (deps.includeSandboxWorkspaceTools === false) {
    return [exportTool, importTool];
  }

  return [
    listTool,
    readTool,
    writeTool,
    execTool,
    exportTool,
    importTool,
  ];
}
