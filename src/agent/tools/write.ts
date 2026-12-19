// Write file tool
import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import {
  appendProductDeliveryText,
  PRODUCT_DELIVERY_VERSION,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';
import { realpath } from 'fs/promises';
import { basename, isAbsolute, relative, sep } from 'path';
import { fileResourceId, fileSpaceId } from '../../files/file-service.js';
import { checkFileSafety } from '../prompt/safety.js';
import {
  isBareProfileMarkdownFileName,
  resolveProfileMarkdownPathIfBareName,
  resolvePathUnderWorkspace,
} from './tool-paths.js';
import { writeWorkspaceFile } from '../sandbox/fileAccess.js';
import { collectPostEditFeedback } from './post-edit-diagnostics.js';

const MAX_FILE_SIZE = 10 * 1024 * 1024;

const WriteFileSchema = Type.Object({
  path: Type.String({ description: 'File path to write' }),
  content: Type.String({ description: 'Content to write' }),
});

type WriteFileParams = { path: string; content: string };

export interface CreateWriteFileToolOptions {
  /** When set and the path is a bare profile filename (e.g. SOUL.md), write to this root. */
  profileMarkdownRoot?: string;
  allowOutsideWorkspace?: boolean;
  isWorkspaceTrusted?: (path: string) => boolean | null | undefined;
}

export function createWriteFileTool(
  workspace: string,
  options?: CreateWriteFileToolOptions,
): AgentTool {
  return {
    name: 'write_file',
    description:
      'Create or overwrite a file. Relative paths are under the current agent workspace; profile Markdown (SOUL.md, etc.) is written automatically when given by filename.',
    parameters: WriteFileSchema,
    label: '📝 Write',
    mutatesWorkspace: true,
    mutationScope: 'workspace',
    supportsParallel: false,
    idempotent: false,
    requiresExclusiveWorkspaceLock: true,
    finalGuardRelevant: true,

    async execute(
      _toolCallId: string,
      params: any,
      _signal?: AbortSignal,
    ): Promise<AgentToolResult<{}>> {
      try {
        const p = params as WriteFileParams;
        const safety = checkFileSafety('write', p.path);
        if (!safety.allowed) {
          return { content: [{ type: 'text', text: `🚫 ${safety.message}` }], details: { status: 'failed' } };
        }

        const writesProfileFile = Boolean(
          options?.profileMarkdownRoot && isBareProfileMarkdownFileName(p.path),
        );
        const workspaceRoot = writesProfileFile ? options!.profileMarkdownRoot! : workspace;

        const contentBytes = Buffer.byteLength(p.content, 'utf-8');
        if (contentBytes > MAX_FILE_SIZE) {
          return { content: [{ type: 'text', text: `🚫 File too large: ${contentBytes} bytes` }], details: { status: 'failed' } };
        }

        const target = writesProfileFile
          ? resolveProfileMarkdownPathIfBareName(p.path, options!.profileMarkdownRoot!)
          : resolvePathUnderWorkspace(p.path, workspace);
        writeWorkspaceFile(workspaceRoot, target, p.content, !writesProfileFile && options?.allowOutsideWorkspace);
        let delivery: ProductDeliveryEnvelope | undefined;
        let postEditText = '';
        let postEditDiagnosticsCount = 0;
        let postEditDiagnostics: Awaited<ReturnType<typeof collectPostEditFeedback>>['diagnostics'] | undefined;
        if (!writesProfileFile) {
          const [root, canonicalTarget] = await Promise.all([realpath(workspace).catch(() => null), realpath(target)]);
          const relativePath = root ? relative(root, canonicalTarget) : canonicalTarget;
          if (root && !isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith(`..${sep}`)) {
            delivery = {
              version: PRODUCT_DELIVERY_VERSION,
              operation: 'updated',
              primary: {
                kind: 'file',
                id: fileResourceId(fileSpaceId(root), relativePath.split(sep).join('/')),
                title: basename(target),
                summary: `${contentBytes} bytes written`,
                capabilities: ['preview', 'share'],
              },
            };
            const feedback = await collectPostEditFeedback(root, [relativePath], {
              trust: { isWorkspaceTrusted: options?.isWorkspaceTrusted },
            });
            if (feedback.diagnostics.length > 0) {
              postEditText = feedback.text;
              postEditDiagnosticsCount = feedback.diagnostics.length;
              postEditDiagnostics = feedback.diagnostics;
            }
          }
        }
        const baseText = delivery
          ? appendProductDeliveryText(`File written: ${target}`, delivery)
          : `File written: ${target}`;
        return {
          content: [{
            type: 'text',
            text: `${baseText}${postEditText}`,
          }],
          details: {
            size: contentBytes,
            path: target,
            ...(delivery ? { delivery } : {}),
            ...(postEditDiagnosticsCount > 0 ? { postEditDiagnostics } : {}),
          },
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : String(error)}` }], details: { status: 'failed' } };
      }
    },
  } as any;
}

export const writeFileTool: AgentTool = createWriteFileTool(process.cwd());
