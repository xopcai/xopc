import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EndpointToolHostController,
  EndpointToolRegistry,
  type EndpointToolDefinition,
} from '@xopcai/endpoint-tools-client';
import {
  SANDBOX_MAX_COMMAND_TIMEOUT_MS,
  SANDBOX_MAX_TEXT_BYTES,
  deviceStateDescriptor,
  endpointArtifactExportDescriptor,
  endpointArtifactImportDescriptor,
  endpointHelloPayloadSchema,
  sandboxCommandDescriptor,
  sandboxWorkspaceDescriptor,
  type ClientEndpointMessage,
  type EndpointWorkspaceSummary,
  type ServerEndpointMessage,
} from '@xopcai/endpoint-tools-protocol';

import { runProcess } from '../process/run-process.js';
import type { EndpointInvocationService } from './invocation-service.js';
import type { EndpointRegistry, EndpointRegistration } from './registry.js';

const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.py': 'text/x-python',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
};

export interface SandboxDaemonOptions {
  workspaceRoot: string;
  /** Explicit non-secret environment variables exposed to sandbox commands (Zero-Secret default). */
  allowedEnv?: Readonly<Record<string, string>>;
  /** Allow `file://` presigned URLs for standalone local / test artifact transfers. */
  allowFileArtifactUrls?: boolean;
}

function sha256Hex(bytes: Uint8Array | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function inferMimeType(filePath: string): string {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function resolveConfinedPath(workspaceRoot: string, rawRelativePath: string): Promise<string | null> {
  if (rawRelativePath.includes('\0')) return null;
  const trimmed = rawRelativePath.trim();
  if (isAbsolute(trimmed)) return null;
  const canonicalRoot = await realpath(workspaceRoot);
  const lexicalTarget = resolve(canonicalRoot, trimmed || '.');
  if (!isWithinRoot(canonicalRoot, lexicalTarget)) return null;

  // Verify the nearest existing ancestor does not escape workspaceRoot via symlink.
  let probe = lexicalTarget;
  while (true) {
    try {
      const realProbe = await realpath(probe);
      if (!isWithinRoot(canonicalRoot, realProbe)) return null;
      const tail = relative(probe, lexicalTarget);
      return tail ? join(realProbe, tail) : realProbe;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return null;
      const parent = dirname(probe);
      if (parent === probe) return null;
      probe = parent;
    }
  }
}

function buildZeroSecretSandboxEnv(workspaceRoot: string, allowedEnv?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: workspaceRoot,
    TMPDIR: os.tmpdir(),
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    TERM: 'xterm-256color',
    CI: 'true',
    ...(allowedEnv ?? {}),
  };
}

async function atomicWriteBytes(targetPath: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, bytes, { mode: 0o600 });
    await rename(tempPath, targetPath);
  } catch (err) {
    await unlink(tempPath).catch(() => {});
    throw err;
  }
}

export async function collectSandboxWorkspaceSummary(workspaceRoot: string): Promise<EndpointWorkspaceSummary> {
  await mkdir(workspaceRoot, { recursive: true });
  const entries = await readdir(workspaceRoot).catch(() => [] as string[]);
  const rootLabels = entries
    .filter(name => !name.startsWith('.') && name !== 'node_modules')
    .sort()
    .slice(0, 32);

  let gitBranch: string | undefined;
  try {
    const head = (await readFile(join(workspaceRoot, '.git', 'HEAD'), 'utf8')).trim();
    gitBranch = head.startsWith('ref: refs/heads/') ? head.slice('ref: refs/heads/'.length) : head.slice(0, 12);
  } catch {
    // Not a git checkout.
  }

  let agentsMdExcerpt: string | undefined;
  try {
    const rawAgents = await readFile(join(workspaceRoot, 'AGENTS.md'), 'utf8');
    agentsMdExcerpt = rawAgents.slice(0, 8_192);
  } catch {
    // Optional repository guide.
  }

  return {
    rootLabels,
    ...(gitBranch ? { gitBranch } : {}),
    ...(agentsMdExcerpt ? { agentsMdExcerpt } : {}),
    updatedAt: Date.now(),
  };
}

export function createSandboxToolRegistry(options: SandboxDaemonOptions): EndpointToolRegistry {
  const definitions: EndpointToolDefinition[] = [
    {
      descriptor: sandboxWorkspaceDescriptor('list'),
      async execute(args) {
        await mkdir(options.workspaceRoot, { recursive: true });
        const rel = typeof args.relativePath === 'string' ? args.relativePath : '';
        const target = await resolveConfinedPath(options.workspaceRoot, rel);
        if (!target) {
          return { content: [{ type: 'json', value: { ok: false, error: 'WORKSPACE_PATH_DENIED' } }] };
        }
        try {
          const dirEntries = await readdir(target, { withFileTypes: true });
          const sorted = dirEntries.sort((a, b) => a.name.localeCompare(b.name));
          const truncated = sorted.length > 500;
          const entries = await Promise.all(sorted.slice(0, 500).map(async entry => {
            const kind = entry.isDirectory() ? 'directory' as const : 'file' as const;
            if (kind === 'file') {
              const info = await stat(join(target, entry.name)).catch(() => undefined);
              return { name: entry.name, kind, ...(info ? { size: info.size } : {}) };
            }
            return { name: entry.name, kind };
          }));
          return { content: [{ type: 'json', value: { ok: true, result: { entries, truncated } } }] };
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'WORKSPACE_NOT_FOUND' : 'WORKSPACE_READ_FAILED';
          return { content: [{ type: 'json', value: { ok: false, error: code } }] };
        }
      },
    },
    {
      descriptor: sandboxWorkspaceDescriptor('read'),
      async execute(args) {
        await mkdir(options.workspaceRoot, { recursive: true });
        const target = await resolveConfinedPath(options.workspaceRoot, String(args.relativePath ?? ''));
        if (!target) {
          return { content: [{ type: 'json', value: { ok: false, error: 'WORKSPACE_PATH_DENIED' } }] };
        }
        try {
          const info = await stat(target);
          if (!info.isFile()) {
            return { content: [{ type: 'json', value: { ok: false, error: 'WORKSPACE_NOT_A_FILE' } }] };
          }
          if (info.size > SANDBOX_MAX_TEXT_BYTES) {
            return { content: [{ type: 'json', value: { ok: false, error: 'WORKSPACE_FILE_TOO_LARGE' } }] };
          }
          const bytes = await readFile(target);
          return {
            content: [{
              type: 'json',
              value: {
                ok: true,
                result: {
                  version: sha256Hex(bytes),
                  bytes: bytes.byteLength,
                  text: bytes.toString('utf8'),
                },
              },
            }],
          };
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'WORKSPACE_FILE_NOT_FOUND' : 'WORKSPACE_READ_FAILED';
          return { content: [{ type: 'json', value: { ok: false, error: code } }] };
        }
      },
    },
    {
      descriptor: sandboxWorkspaceDescriptor('write'),
      async execute(args) {
        await mkdir(options.workspaceRoot, { recursive: true });
        const target = await resolveConfinedPath(options.workspaceRoot, String(args.relativePath ?? ''));
        if (!target) {
          return { content: [{ type: 'json', value: { ok: false, error: 'WORKSPACE_PATH_DENIED' } }] };
        }
        const text = String(args.text ?? '');
        const encoded = Buffer.from(text, 'utf8');
        if (encoded.byteLength > SANDBOX_MAX_TEXT_BYTES) {
          return { content: [{ type: 'json', value: { ok: false, error: 'WORKSPACE_FILE_TOO_LARGE' } }] };
        }
        if ('expectedVersion' in args && args.expectedVersion !== undefined) {
          const existing = await readFile(target).catch(() => null);
          if (args.expectedVersion === null && existing !== null) {
            return { content: [{ type: 'json', value: { ok: false, error: 'WORKSPACE_ALREADY_EXISTS' } }] };
          }
          if (typeof args.expectedVersion === 'string') {
            if (!existing || sha256Hex(existing) !== args.expectedVersion) {
              return { content: [{ type: 'json', value: { ok: false, error: 'WORKSPACE_VERSION_CONFLICT' } }] };
            }
          }
        }
        await atomicWriteBytes(target, encoded);
        return {
          content: [{
            type: 'json',
            value: {
              ok: true,
              result: {
                version: sha256Hex(encoded),
                bytes: encoded.byteLength,
              },
            },
          }],
        };
      },
    },
    {
      descriptor: sandboxCommandDescriptor(),
      async execute(args, context) {
        await mkdir(options.workspaceRoot, { recursive: true });
        const cwdRel = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd : '.';
        const cwd = await resolveConfinedPath(options.workspaceRoot, cwdRel);
        if (!cwd) {
          return {
            content: [{
              type: 'json',
              value: {
                exitCode: 126,
                stdout: '',
                stderr: 'Sandbox cwd must remain within the sandbox workspace root.',
                truncated: false,
                timedOut: false,
                durationMs: 0,
              },
            }],
          };
        }
        await mkdir(cwd, { recursive: true });
        const rawTimeout = typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_COMMAND_TIMEOUT_MS;
        const timeoutMs = Math.max(1_000, Math.min(SANDBOX_MAX_COMMAND_TIMEOUT_MS, Math.floor(rawTimeout)));
        const cmd = String(args.cmd ?? '');
        const startedAt = Date.now();
        const isWin = process.platform === 'win32';
        const result = await runProcess({
          program: isWin ? 'cmd.exe' : '/bin/sh',
          args: isWin ? ['/d', '/s', '/c', cmd] : ['-c', cmd],
          cwd,
          env: buildZeroSecretSandboxEnv(options.workspaceRoot, options.allowedEnv),
          timeoutMs,
          maxOutputBytes: SANDBOX_MAX_TEXT_BYTES,
          terminationPolicy: 'tree',
          signal: context.signal,
        });
        const durationMs = Math.max(0, Date.now() - startedAt);
        return {
          content: [{
            type: 'json',
            value: {
              exitCode: result.exitCode,
              stdout: result.stdout.slice(0, SANDBOX_MAX_TEXT_BYTES),
              stderr: result.stderr.slice(0, SANDBOX_MAX_TEXT_BYTES),
              truncated: result.outputTruncated,
              timedOut: result.timedOut,
              durationMs,
            },
          }],
        };
      },
    },
    {
      descriptor: endpointArtifactExportDescriptor('sandbox'),
      async execute(args, context) {
        await mkdir(options.workspaceRoot, { recursive: true });
        const target = await resolveConfinedPath(options.workspaceRoot, String(args.relativePath ?? ''));
        if (!target) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } }] };
        }
        let bytes: Buffer;
        try {
          bytes = await readFile(target);
        } catch {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_SOURCE_NOT_FOUND' } }] };
        }
        if (typeof args.maxBytes === 'number' && bytes.byteLength > args.maxBytes) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_TOO_LARGE' } }] };
        }
        const sha256 = sha256Hex(bytes);
        const mimeType = inferMimeType(target);
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(String(args.uploadUrl ?? ''));
        } catch {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_URL_INVALID' } }] };
        }

        if (parsedUrl.protocol === 'file:') {
          if (!options.allowFileArtifactUrls) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PROTOCOL_DENIED' } }] };
          }
          await atomicWriteBytes(fileURLToPath(parsedUrl), bytes);
        } else if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') {
          const response = await fetch(parsedUrl, {
            method: 'PUT',
            headers: { 'Content-Type': mimeType, 'Content-Length': String(bytes.byteLength) },
            body: new Uint8Array(bytes),
            redirect: 'error',
            signal: context.signal,
          });
          if (!response.ok) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_UPLOAD_FAILED' } }] };
          }
        } else {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PROTOCOL_DENIED' } }] };
        }

        return {
          content: [{
            type: 'json',
            value: {
              ok: true,
              result: {
                artifactUri: `artifact://sha256/${sha256}`,
                sha256,
                size: bytes.byteLength,
                mimeType,
              },
            },
          }],
        };
      },
    },
    {
      descriptor: endpointArtifactImportDescriptor('sandbox'),
      async execute(args, context) {
        await mkdir(options.workspaceRoot, { recursive: true });
        const relativePath = String(args.relativePath ?? '');
        const target = await resolveConfinedPath(options.workspaceRoot, relativePath);
        if (!target) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } }] };
        }
        const expectedSha256 = String(args.expectedSha256 ?? '');
        const artifactUri = String(args.artifactUri ?? '');
        if (artifactUri !== `artifact://sha256/${expectedSha256}`) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_URI_MISMATCH' } }] };
        }

        let parsedUrl: URL;
        try {
          parsedUrl = new URL(String(args.downloadUrl ?? ''));
        } catch {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_URL_INVALID' } }] };
        }

        let bytes: Uint8Array;
        if (parsedUrl.protocol === 'file:') {
          if (!options.allowFileArtifactUrls) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PROTOCOL_DENIED' } }] };
          }
          try {
            bytes = await readFile(fileURLToPath(parsedUrl));
          } catch {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_DOWNLOAD_FAILED' } }] };
          }
        } else if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') {
          const response = await fetch(parsedUrl, {
            method: 'GET',
            redirect: 'error',
            signal: context.signal,
          });
          if (!response.ok) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_DOWNLOAD_FAILED' } }] };
          }
          bytes = new Uint8Array(await response.arrayBuffer());
        } else {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PROTOCOL_DENIED' } }] };
        }

        if (typeof args.expectedSize === 'number' && bytes.byteLength !== args.expectedSize) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_SIZE_MISMATCH' } }] };
        }
        const actualSha256 = sha256Hex(bytes);
        if (actualSha256 !== expectedSha256) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INTEGRITY_FAILED' } }] };
        }

        await atomicWriteBytes(target, bytes);
        return {
          content: [{
            type: 'json',
            value: {
              ok: true,
              result: {
                relativePath,
                sha256: actualSha256,
                size: bytes.byteLength,
              },
            },
          }],
        };
      },
    },
    {
      descriptor: deviceStateDescriptor('sandbox', 'state'),
      async execute() {
        return {
          content: [{
            type: 'json',
            value: {
              capturedAt: Date.now(),
              platform: process.platform,
              systemVersion: os.release(),
              locale: Intl.DateTimeFormat().resolvedOptions().locale || 'en-US',
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
              online: true,
            },
          }],
        };
      },
    },
  ];

  return new EndpointToolRegistry(definitions);
}

export interface AttachLocalSandboxOptions extends SandboxDaemonOptions {
  endpointId?: string;
  principalId?: string;
  displayName?: string;
  appVersion?: string;
}

export interface AttachedLocalSandbox {
  endpointId: string;
  principalId: string;
  connectionId: string;
  registration: EndpointRegistration;
  toolRegistry: EndpointToolRegistry;
  refreshWorkspaceSummary(): Promise<EndpointWorkspaceSummary>;
  close(): void;
}

/**
 * Mounts a `SandboxEndpointDaemon` directly onto an `EndpointRegistry` + `EndpointInvocationService`
 * via an in-process `localTransport: true` bridge (used by standalone local mode and warm-sandbox tests).
 */
export async function attachLocalInProcessSandbox(
  registry: EndpointRegistry,
  invocations: EndpointInvocationService,
  options: AttachLocalSandboxOptions,
): Promise<AttachedLocalSandbox> {
  const endpointId = options.endpointId ?? 'sandbox:default';
  const principalId = options.principalId ?? 'local-sandbox-principal';
  const displayName = options.displayName ?? 'Cloud Workspace';
  const connectionId = `inproc:${randomUUID()}`;
  const toolRegistry = createSandboxToolRegistry(options);
  const workspaceSummary = await collectSandboxWorkspaceSummary(options.workspaceRoot);

  const controller = new EndpointToolHostController({
    registry: toolRegistry,
    getAvailability: () => 'background',
    confirm: async () => true,
    createMessageId: randomUUID,
    uploadFile: async () => {
      throw new Error('Sandbox artifacts use presigned artifact.export/import');
    },
  });

  let open = true;
  controller.connect((clientMsg: ClientEndpointMessage) => {
    if (!open) return;
    if (clientMsg.type === 'endpoint.availability_changed') {
      registry.heartbeat(endpointId, connectionId, clientMsg.payload.availability);
      return;
    }
    if (clientMsg.type === 'endpoint.workspace_summary') {
      registry.updateWorkspaceSummary(endpointId, connectionId, clientMsg.payload.workspaceSummary);
      return;
    }
    if (
      clientMsg.type === 'tool.received'
      || clientMsg.type === 'tool.progress'
      || clientMsg.type === 'tool.result'
      || clientMsg.type === 'tool.error'
      || clientMsg.type === 'tool.cancelled'
      || clientMsg.type === 'terminal.event'
    ) {
      invocations.handleMessage(endpointId, clientMsg);
    }
  });

  const hello = endpointHelloPayloadSchema.parse({
    principalId,
    endpointId,
    connectionInstanceId: randomUUID(),
    displayName,
    kind: 'sandbox',
    platform: process.platform,
    appVersion: options.appVersion ?? '0.0.0-inproc',
    availability: 'background',
    nonce: randomUUID(),
    signedAt: Date.now(),
    signature: 'inprocess-local-transport-signature',
    workspaceSummary,
    tools: toolRegistry.descriptors(),
  });

  const registration = registry.register(
    hello,
    connectionId,
    {
      get readyState() {
        return open ? 1 : 3;
      },
      send(raw: string) {
        if (!open) return;
        const msg = JSON.parse(raw) as ServerEndpointMessage;
        queueMicrotask(() => {
          void controller.handleMessage(msg);
        });
      },
      close() {
        open = false;
        controller.disconnect();
      },
    },
    Date.now(),
    undefined,
    false,
    true,
    true,
  );

  return {
    endpointId,
    principalId,
    connectionId,
    registration,
    toolRegistry,
    async refreshWorkspaceSummary() {
      const next = await collectSandboxWorkspaceSummary(options.workspaceRoot);
      if (open) {
        registry.updateWorkspaceSummary(endpointId, connectionId, next);
      }
      return next;
    },
    close() {
      if (!open) return;
      open = false;
      controller.disconnect();
      registry.remove(endpointId, connectionId);
    },
  };
}
