// Unified file, document, image, and media:// reader tool
import { basename } from 'node:path';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import type { Config } from '../../config/schema.js';
import { extractDocumentText } from '../../media/document-understanding/extract.js';
import { readMediaReference } from '../../media/media-reference.js';
import { MEDIA_MAX_BYTES, mimeTypeFromMediaPath } from '../../media/store.js';
import { runWithImageModelFallback } from '../image/image-model-fallback.js';
import { MODEL_IMAGE_MAX_BYTES, prepareImageForModel } from '../image/prepare-image-for-model.js';
import { resolveImageModelConfigForTool } from '../image/tool-model-config.js';
import { inspectInboundAigcMetadata } from '../../compliance/inbound-inspection.js';
import { resolveCompliancePolicy } from '../../compliance/profiles.js';
import { describeImages } from '../image/understanding/runtime.js';
import { checkFileSafety } from '../prompt/safety.js';
import { checkedFilePath, readWorkspaceFileAsync } from '../sandbox/fileAccess.js';
import { dataScheduler } from './data-scheduler.js';
import { detectToolMediaMimeType } from './tool-media.js';
import {
  isBareProfileMarkdownFileName,
  resolvePathUnderWorkspace,
  resolveProfileMarkdownPathIfBareName,
} from './tool-paths.js';
import { DEFAULT_MAX_BYTES, formatSize, truncateHead } from './truncate.js';

const MAX_FILE_SIZE = 20 * 1024 * 1024;
const DEFAULT_MAX_LINES = 500;
const DEFAULT_DOC_PAGE_CHARS = 24_000;
const SUPPORTED_VISION_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const ReadFileSchema = Type.Object({
  path: Type.String({
    description: 'Workspace/local file path, bare profile filename (e.g. SOUL.md), or media:// URI to read.',
  }),
  offset: Type.Optional(Type.Integer({
    minimum: 0,
    description: '1-based starting line for text files (default: 1), or 0-based char offset for extracted documents/media.',
  })),
  limit: Type.Optional(Type.Integer({
    minimum: 1,
    maximum: 2000,
    description: 'Max lines for text files (default: 500).',
  })),
  maxChars: Type.Optional(Type.Integer({
    minimum: 500,
    maximum: 100_000,
    description: 'Max characters to return for extracted documents (PDF/DOCX/PPTX/XLSX) or media text (default: 24000).',
  })),
  prompt: Type.Optional(Type.String({
    description: 'Optional focus prompt when reading an image on a non-vision model.',
  })),
});

export interface CreateReadFileToolOptions {
  /** When set and the path is a bare profile filename (e.g. SOUL.md), try this root if not in workspace. */
  profileMarkdownRoot?: string;
  defaultMaxLines?: number;
  maxOutputBytes?: number;
  maxReadBytes?: number;
  allowOutsideWorkspace?: boolean;
  /** Session app config (for non-vision image fallback). */
  config?: Config;
  /** Active agent ID (for non-vision image fallback). */
  agentId?: string;
  /** When true, return image blocks natively to the session model without an extra LLM call. */
  modelHasVision?: boolean;
}

type ReadFileParams = {
  path: string;
  offset?: number;
  limit?: number;
  maxChars?: number;
  prompt?: string;
};

function isBinaryDocumentFormat(fileName: string, mimeType: string): boolean {
  const lowerName = fileName.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  return (
    lowerMime === 'application/pdf' ||
    lowerName.endsWith('.pdf') ||
    lowerName.endsWith('.docx') ||
    lowerName.endsWith('.pptx') ||
    lowerName.endsWith('.xlsx') ||
    lowerName.endsWith('.xls') ||
    lowerMime.includes('officedocument') ||
    lowerMime === 'application/vnd.ms-excel'
  );
}

function isLikelyTextMime(mimeType: string): boolean {
  return (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    mimeType === 'application/xml' ||
    mimeType === 'application/javascript' ||
    mimeType === 'application/typescript' ||
    mimeType === 'image/svg+xml' ||
    mimeType.endsWith('+xml') ||
    mimeType.endsWith('+json')
  );
}

export function createReadFileTool(
  workspace: string,
  options?: CreateReadFileToolOptions,
): AgentTool {
  return {
    name: 'read_file',
    description:
      'Read files and media:// attachments. Supports source/text files (line offset/limit), PDF/DOCX/PPTX/XLSX documents (extracted text with char offset/maxChars), and images (returned visually to vision models or analyzed via fallback vision model). Bare profile filenames (SOUL.md, etc.) resolve automatically.',
    parameters: ReadFileSchema,
    label: '📄 Read',
    supportsParallel: true,
    idempotent: true,

    async execute(
      _toolCallId: string,
      params: any,
      signal?: AbortSignal,
    ): Promise<AgentToolResult<{}>> {
      return dataScheduler.run(workspace, signal, () => executeReadFile(workspace, options, params as ReadFileParams, signal));
    },
  } as any;
}

async function renderImageBuffer(
  buffer: Buffer,
  mimeType: string,
  label: string,
  params: ReadFileParams,
  options: CreateReadFileToolOptions | undefined,
  extraDetails: Record<string, unknown>,
): Promise<AgentToolResult<Record<string, unknown>>> {
  const compliancePolicy = resolveCompliancePolicy(options?.config);
  const inboundAigc = inspectInboundAigcMetadata(buffer, mimeType, compliancePolicy);
  const prepared = await prepareImageForModel(buffer, mimeType, MODEL_IMAGE_MAX_BYTES);
  const metadata = {
    ...extraDetails,
    kind: 'image',
    mimeType: prepared.mimeType,
    size: prepared.buffer.byteLength,
    originalBytes: prepared.originalBytes,
    ...(inboundAigc.detected && inboundAigc.metadata ? { aigcMetadata: inboundAigc.metadata } : {}),
  };

  if (options?.modelHasVision !== false) {
    const baseText = `Image loaded: ${label} (${prepared.mimeType}, ${formatSize(prepared.buffer.byteLength)})`;
    return {
      content: [
        { type: 'text', text: inboundAigc.provenanceHint ? `${baseText}\n${inboundAigc.provenanceHint}` : baseText },
        { type: 'image', data: prepared.buffer.toString('base64'), mimeType: prepared.mimeType },
      ],
      details: metadata,
    };
  }

  const imageModelConfig = resolveImageModelConfigForTool({
    cfg: options?.config,
    agentId: options?.agentId,
  });
  if (!imageModelConfig) {
    return {
      content: [{
        type: 'text',
        text: `Image file (${label}, ${prepared.mimeType}, ${formatSize(prepared.buffer.byteLength)}). Current model has no native vision and no fallback image understanding model is configured.`,
      }],
      details: { ...metadata, visionUnavailable: true },
    };
  }

  const { result } = await runWithImageModelFallback({
    toolConfig: imageModelConfig,
    run: async (modelRef) => describeImages({
      modelRef,
      prompt: params.prompt?.trim() || 'Describe the image.',
      images: [{ buffer: prepared.buffer, mimeType: prepared.mimeType }],
      timeoutMs: 60_000,
    }),
  });
  return {
    content: [{
      type: 'text',
      text: inboundAigc.provenanceHint ? `${result.text}\n${inboundAigc.provenanceHint}` : result.text,
    }],
    details: { ...metadata, provider: result.provider, model: result.model },
  };
}

async function renderDocumentBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType: string,
  sourceRef: string,
  params: ReadFileParams,
  options: CreateReadFileToolOptions | undefined,
  extraDetails: Record<string, unknown>,
): Promise<AgentToolResult<Record<string, unknown>> | null> {
  const extracted = await extractDocumentText({
    buffer,
    fileName,
    mimeType,
    maxChars: 240_000,
  });
  if (!extracted.ok) {
    return {
      content: [{ type: 'text', text: `Document extraction found no readable text (${extracted.reason}); consider a script or OCR pass.` }],
      details: { ...extraDetails, kind: 'binary', error: extracted.reason, ...(options?.maxReadBytes ? { requiresSpecialist: true } : {}) },
    };
  }
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const limit = params.maxChars ?? (options?.maxOutputBytes ?? DEFAULT_DOC_PAGE_CHARS);
  const truncated = offset + limit < extracted.text.length;
  const preliminaryNext = Math.min(extracted.text.length, offset + limit);
  const preliminaryNotice = truncated
    ? `\n[Document excerpt ${offset}..${preliminaryNext} of ${extracted.text.length} chars. Call read_file(path=${JSON.stringify(sourceRef)}, offset=${preliminaryNext}) to continue.]`
    : '';
  const sliceLen = truncated ? Math.max(0, limit - preliminaryNotice.length) : limit;
  const slice = extracted.text.slice(offset, offset + sliceLen);
  const nextOffset = offset + slice.length;
  const notice = truncated
    ? `\n[Document excerpt ${offset}..${nextOffset} of ${extracted.text.length} chars. Call read_file(path=${JSON.stringify(sourceRef)}, offset=${nextOffset}) to continue.]`
    : '';
  return {
    content: [{ type: 'text', text: slice + notice }],
    details: {
      ...extraDetails,
      kind: extracted.kind,
      offset,
      totalChars: extracted.text.length,
      truncated,
      ...(truncated ? { nextOffset } : {}),
    },
  };
}

async function executeMediaUriRead(
  uri: string,
  options: CreateReadFileToolOptions | undefined,
  params: ReadFileParams,
): Promise<AgentToolResult<Record<string, unknown>>> {
  try {
    const maxBytes = Math.min(MEDIA_MAX_BYTES, options?.maxReadBytes ?? MEDIA_MAX_BYTES);
    const { buffer, path } = await readMediaReference(uri, maxBytes);
    const detectedMime = detectToolMediaMimeType(buffer, path);
    const mimeType = detectedMime !== 'application/octet-stream' ? detectedMime : mimeTypeFromMediaPath(path);
    const fileName = basename(path);
    const metadata = { ok: true, uri, path, mimeType, size: buffer.byteLength };

    if (SUPPORTED_VISION_MIMES.has(mimeType)) {
      return renderImageBuffer(buffer, mimeType, uri, params, options, metadata);
    }

    if (isBinaryDocumentFormat(fileName, mimeType)) {
      const doc = await renderDocumentBuffer(buffer, fileName, mimeType, uri, params, options, metadata);
      if (doc) return doc;
    }

    if (isLikelyTextMime(mimeType)) {
      const fullText = buffer.toString('utf8');
      const offset = Math.max(0, Math.floor(params.offset ?? 0));
      const limit = params.maxChars ?? (options?.maxOutputBytes ?? DEFAULT_MAX_BYTES);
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
          ...(truncated && options?.maxReadBytes ? { requiresSpecialist: true, reason: 'large_attachment' } : {}),
        },
      };
    }

    return {
      content: [{
        type: 'text',
        text: `Binary attachment (${fileName}, ${mimeType}, ${formatSize(buffer.byteLength)}, uri=${uri}). Use exec_command or a specialized script to inspect non-text binary content.`,
      }],
      details: { ...metadata, kind: 'binary', ...(options?.maxReadBytes ? { requiresSpecialist: true } : {}) },
    };
  } catch (err) {
    if (options?.maxReadBytes && (err as { code?: string })?.code === 'MEDIA_READ_LIMIT') {
      const size = (err as { size: number }).size;
      return {
        content: [{
          type: 'text',
          text: `Attachment is large (${size} bytes; local read limit ${options.maxReadBytes} bytes). Tell the user briefly, then delegate reading and processing with this URI: ${uri}`,
        }],
        details: { ok: true, uri, size, requiresSpecialist: true, reason: 'large_attachment' },
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      content: [{ type: 'text', text: `Media read error: ${message}` }],
      details: { ok: false, status: 'failed', error: message },
    };
  }
}

async function executeReadFile(
  workspace: string,
  options: CreateReadFileToolOptions | undefined,
  params: ReadFileParams,
  signal?: AbortSignal,
): Promise<AgentToolResult<{}>> {
  const rawPath = typeof params.path === 'string' ? params.path.trim() : '';
  if (!rawPath) {
    return { content: [{ type: 'text', text: 'Error: path is required' }], details: { status: 'failed' } };
  }

  if (rawPath.startsWith('media://')) {
    return executeMediaUriRead(rawPath, options, params);
  }

  const profileMarkdownRoot = options?.profileMarkdownRoot;
  const maxOutputBytes = options?.maxOutputBytes ?? DEFAULT_MAX_BYTES;
  try {
    const targetPath = rawPath.startsWith('file://') ? fileURLToPath(rawPath) : rawPath;
    const safety = checkFileSafety('read', targetPath);
    if (!safety.allowed) {
      return { content: [{ type: 'text', text: `🚫 ${safety.message}` }], details: { status: 'failed' } };
    }

    let activeRoot = workspace;
    let allowOutsideWorkspace = options?.allowOutsideWorkspace;
    let normalized = checkedFilePath(activeRoot, resolvePathUnderWorkspace(targetPath, workspace), 'read', allowOutsideWorkspace);
    let stats;
    try {
      stats = await stat(normalized);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (
        code === 'ENOENT' &&
        profileMarkdownRoot &&
        isBareProfileMarkdownFileName(targetPath)
      ) {
        const alt = resolveProfileMarkdownPathIfBareName(targetPath, profileMarkdownRoot);
        try {
          normalized = checkedFilePath(profileMarkdownRoot, alt, 'read');
          stats = await stat(normalized);
          activeRoot = profileMarkdownRoot;
          allowOutsideWorkspace = false;
        } catch {
          throw e;
        }
      } else {
        throw e;
      }
    }

    if (options?.maxReadBytes && stats.size > options.maxReadBytes) {
      return {
        content: [{ type: 'text', text: `File is large (${formatSize(stats.size)}; local read limit ${formatSize(options.maxReadBytes)}). Tell the user briefly, then delegate reading and processing. Path: ${normalized}` }],
        details: { path: normalized, size: stats.size, requiresSpecialist: true, reason: 'large_file' },
      };
    }

    if (stats.size > MAX_FILE_SIZE) {
      return { content: [{ type: 'text', text: `🚫 File too large: ${formatSize(stats.size)}` }], details: { status: 'failed' } };
    }

    const buffer = await readWorkspaceFileAsync(activeRoot, normalized, signal, MAX_FILE_SIZE, allowOutsideWorkspace);
    const fileName = basename(normalized);
    const mimeType = detectToolMediaMimeType(buffer, normalized);

    if (SUPPORTED_VISION_MIMES.has(mimeType)) {
      return renderImageBuffer(buffer, mimeType, fileName, params, options, { path: normalized });
    }

    if (isBinaryDocumentFormat(fileName, mimeType)) {
      const doc = await renderDocumentBuffer(buffer, fileName, mimeType, targetPath, params, options, { path: normalized, mimeType, size: buffer.byteLength });
      if (doc) return doc;
    }

    const content = buffer.toString('utf8');
    const offset = Math.max(1, params.offset ?? 1);
    const lines = content.split('\n');
    if (offset > lines.length) throw new Error(`Offset ${offset} exceeds ${lines.length} lines`);
    const selected = lines.slice(offset - 1).join('\n');
    const truncation = truncateHead(selected, { maxLines: params.limit || options?.defaultMaxLines || DEFAULT_MAX_LINES, maxBytes: maxOutputBytes });

    let outputText = truncation.content;
    if (truncation.truncated) {
      if (truncation.firstLineExceedsLimit) {
        outputText = `(Line exceeds ${formatSize(maxOutputBytes)})`;
      } else {
        outputText += options?.maxReadBytes
          ? `\n\n[File excerpt only. Tell the user briefly and delegate full reading and processing. Path: ${normalized}]`
          : `\n\n[Lines ${offset}-${offset + truncation.outputLines - 1} of ${lines.length}; continue with offset=${offset + truncation.outputLines}]`;
      }
    }

    const bounded = Boolean(options?.maxReadBytes && outputText.length > maxOutputBytes);
    if (bounded) {
      const notice = '\n[File excerpt only; delegate full analysis to a specialist.]';
      outputText = outputText.slice(0, Math.max(0, maxOutputBytes - notice.length)) + notice;
    }
    const truncated = truncation.truncated || bounded;
    return {
      content: [{ type: 'text', text: outputText }],
      details: {
        path: normalized,
        offset,
        totalLines: lines.length,
        truncated,
        ...(options?.maxReadBytes && truncated ? { requiresSpecialist: true, reason: 'large_file' } : {}),
      },
    };
  } catch (error) {
    signal?.throwIfAborted();
    return { content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : String(error)}` }], details: { status: 'failed' } };
  }
}
