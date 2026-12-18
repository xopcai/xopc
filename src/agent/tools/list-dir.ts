// List Directory Tool
import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { readdir } from 'fs/promises';
import { checkedFilePath } from '../sandbox/fileAccess.js';
import { resolvePathUnderWorkspace } from './tool-paths.js';

const DEFAULT_LIST_DIR_LIMIT = 200;
const MAX_LIST_DIR_LIMIT = 1000;

const ListDirSchema = Type.Object({
  path: Type.String({ description: 'The directory path to list' }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_LIST_DIR_LIMIT, description: 'Maximum entries to return (default 200)' })),
  offset: Type.Optional(Type.Integer({ minimum: 0, description: 'Pagination offset (default 0)' })),
});

type ListDirParams = { path: string; limit?: number; offset?: number };

export function createListDirTool(workspace: string, allowOutsideWorkspace = false): AgentTool {
  return {
    name: 'list_dir',
    description: 'List the contents of a directory. Relative paths are under the current agent workspace.',
    parameters: ListDirSchema,
    label: '📁 List Directory',
    supportsParallel: true,
    idempotent: true,

    async execute(
      _toolCallId: string,
      params: any,
      _signal?: AbortSignal,
    ): Promise<AgentToolResult<{ total?: number; truncated?: boolean; nextOffset?: number }>> {
      try {
        const p = params as ListDirParams;
        const rawLimit = typeof p.limit === 'number' && Number.isFinite(p.limit) ? Math.trunc(p.limit) : DEFAULT_LIST_DIR_LIMIT;
        const rawOffset = typeof p.offset === 'number' && Number.isFinite(p.offset) ? Math.trunc(p.offset) : 0;
        const limit = Math.min(MAX_LIST_DIR_LIMIT, Math.max(1, rawLimit));
        const offset = Math.max(0, rawOffset);
        const target = checkedFilePath(workspace, resolvePathUnderWorkspace(p.path, workspace), 'read', allowOutsideWorkspace);
        const entries = await readdir(target, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));
        const slice = entries.slice(offset, offset + limit);
        const lines = slice.map((e) => {
          const type = e.isDirectory() ? 'd' : e.isFile() ? 'f' : '?';
          return `${type} ${e.name}`;
        });
        const truncated = offset + slice.length < entries.length;
        const nextOffset = truncated ? offset + slice.length : undefined;
        let text = lines.join('\n') || '(empty)';
        if (truncated) {
          text += `\n[Entries ${offset + 1}-${offset + slice.length} of ${entries.length}; continue with offset=${nextOffset} or use find/grep to narrow.]`;
        }
        return {
          content: [{ type: 'text', text }],
          details: { total: entries.length, truncated, ...(nextOffset !== undefined ? { nextOffset } : {}) },
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error listing directory: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          details: {},
        };
      }
    },
  } as any;
}

export const listDirTool: AgentTool = createListDirTool(process.cwd());
