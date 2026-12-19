import { basename } from 'node:path';

import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import { extractDocumentText, isSupportedDocumentFormat } from '../../document-understanding/extract.js';
import { readMediaReference } from '../../media/media-reference.js';
import { MEDIA_MAX_BYTES, mimeTypeFromMediaPath } from '../../media/store.js';

const DEFAULT_MAX_BYTES = MEDIA_MAX_BYTES;
const HARD_MAX_BYTES = MEDIA_MAX_BYTES;
const DEFAULT_DOC_PAGE_CHARS = 24_000;

const ReadMediaSchema = Type.Object({
  uri: Type.String({
    description: 'The media:// URI from an xopc-media-uri line in the user message.',
  }),
  maxBytes: Type.Optional(Type.Number({
    description: 'Maximum bytes to read, capped at 5 MiB.',
  })),
  offset: Type.Optional(Type.Integer({
    minimum: 0,
    description: 'Character offset for reading subsequent pages of long text or extracted documents (PDF/DOCX/PPTX/XLSX).',
  })),
  maxChars: Type.Optional(Type.Integer({
    minimum: 500,
    maximum: 100_000,
    description: 'Maximum characters to return from text or extracted documents (default: 24000).',
  })),
});

function isLikelyText(mimeType: string): boolean {
  return (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    mimeType === 'application/xml' ||
    mimeType === 'application/javascript' ||
    mimeType === 'application/typescript'
  );
}

function clampMaxBytes(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_MAX_BYTES;
  }
  return Math.min(Math.floor(raw), HARD_MAX_BYTES);
}

export function createReadMediaTool(options?: { textOnly?: boolean; maxChars?: number; maxReadBytes?: number }): AgentTool {
  return {
    name: 'read_media',
    label: 'Read Media Attachment',
    description:
      'Read an attachment by media:// URI. Automatically extracts structured text and tables from PDF, DOCX, PPTX, XLSX, CSV, JSON, and plain text files with offset pagination.',
    parameters: ReadMediaSchema,
    supportsParallel: true,
    idempotent: true,

    async execute(
      _toolCallId: string,
      params: { uri?: string; maxBytes?: number; offset?: number; maxChars?: number },
      _signal?: AbortSignal,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      const uri = typeof params.uri === 'string' ? params.uri.trim() : '';
      if (!uri) {
        return {
          content: [{ type: 'text', text: 'Missing media URI.' }],
          details: { ok: false, error: 'missing_uri' },
        };
      }

      try {
        const maxBytes = Math.min(clampMaxBytes(params.maxBytes), options?.maxReadBytes ?? HARD_MAX_BYTES);
        const { buffer, path } = await readMediaReference(uri, maxBytes);
        const mimeType = mimeTypeFromMediaPath(path);
        const fileName = basename(path);
        const offset = Math.max(0, Math.floor(params.offset ?? 0));
        const metadata = {
          ok: true,
          uri,
          mimeType,
          size: buffer.byteLength,
          path,
        };

        if (isLikelyText(mimeType)) {
          const fullText = buffer.toString('utf8');
          const limit = params.maxChars ?? options?.maxChars ?? fullText.length;
          const truncated = offset + limit < fullText.length;
          const preliminaryNext = Math.min(fullText.length, offset + limit);
          const notice = truncated
            ? `\n[Truncated at char ${preliminaryNext}/${fullText.length}; pass offset=${preliminaryNext} to continue.]`
            : '';
          const sliceLen = truncated ? Math.max(0, limit - notice.length) : limit;
          const slice = fullText.slice(offset, offset + sliceLen);
          const nextOffset = offset + slice.length;
          const finalNotice = truncated
            ? `\n[Truncated at char ${nextOffset}/${fullText.length}; pass offset=${nextOffset} to continue.]`
            : '';
          return {
            content: [{ type: 'text', text: slice + finalNotice }],
            details: {
              ...metadata,
              kind: 'text',
              offset,
              totalChars: fullText.length,
              truncated,
              ...(truncated ? { nextOffset } : {}),
              ...(truncated && options?.textOnly ? { requiresSpecialist: true, reason: 'large_attachment' } : {}),
            },
          };
        }

        if (isSupportedDocumentFormat(fileName, mimeType)) {
          const extracted = await extractDocumentText({
            buffer,
            fileName,
            mimeType,
            maxChars: 240_000,
          });
          if (extracted.ok) {
            const limit = params.maxChars ?? options?.maxChars ?? DEFAULT_DOC_PAGE_CHARS;
            const slice = extracted.text.slice(offset, offset + limit);
            const nextOffset = offset + slice.length;
            const truncated = nextOffset < extracted.text.length;
            const notice = truncated
              ? `\n[Document excerpt ${offset}..${nextOffset} of ${extracted.text.length} chars. Call read_media(uri=${JSON.stringify(uri)}, offset=${nextOffset}) to continue.]`
              : '';
            return {
              content: [{ type: 'text', text: slice + notice }],
              details: {
                ...metadata,
                kind: extracted.kind,
                offset,
                totalChars: extracted.text.length,
                truncated,
                ...(truncated ? { nextOffset } : {}),
              },
            };
          }
          if (options?.textOnly) {
            return {
              content: [{ type: 'text', text: 'Document extraction found no readable text; delegate or run a script/OCR pass.' }],
              details: { ...metadata, kind: 'binary', requiresSpecialist: true, error: extracted.reason },
            };
          }
        }

        if (options?.textOnly) {
          return {
            content: [{ type: 'text', text: 'Binary attachment: use dedicated media or script analysis tools.' }],
            details: { ...metadata, kind: 'binary', requiresSpecialist: true },
          };
        }

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ...metadata,
                kind: 'binary',
                base64: buffer.toString('base64'),
              }, null, 2),
            },
          ],
          details: { ...metadata, kind: 'binary' },
        };
      } catch (err) {
        if (options?.textOnly && (err as { code?: string })?.code === 'MEDIA_READ_LIMIT') {
          const size = (err as { size: number }).size;
          return {
            content: [{ type: 'text', text: `Attachment is large (${size} bytes; local read limit ${options.maxReadBytes ?? HARD_MAX_BYTES} bytes). Tell the user briefly, then delegate reading and processing with this URI: ${uri}` }],
            details: { ok: true, uri, size, requiresSpecialist: true, reason: 'large_attachment' },
          };
        }
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text', text: `Media read error: ${message}` }],
          details: { ok: false, error: message },
        };
      }
    },
  } as AgentTool;
}
