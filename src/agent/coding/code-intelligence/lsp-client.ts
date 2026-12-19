import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { spawnStdioProcess } from '../../../process/run-process.js';
import { prepareSafeToolEnv } from '../../sandbox/sanitize-env-vars.js';
import { resolvePositionInText } from './outline-fallback.js';
import type {
  CodeDiagnostic,
  CodeHover,
  CodeIntelligenceRequest,
  CodeIntelligenceResult,
  CodeLocation,
  CodeSymbol,
} from './types.js';

interface LspServerSpec {
  language: 'python' | 'go' | 'rust';
  languageId: string;
  extensions: readonly string[];
  candidates: ReadonlyArray<{ command: string; args: readonly string[] }>;
}

const LSP_SERVER_SPECS: readonly LspServerSpec[] = [
  {
    language: 'python',
    languageId: 'python',
    extensions: ['.py', '.pyi'],
    candidates: [
      { command: 'basedpyright-langserver', args: ['--stdio'] },
      { command: 'pyright-langserver', args: ['--stdio'] },
    ],
  },
  {
    language: 'go',
    languageId: 'go',
    extensions: ['.go'],
    candidates: [
      { command: 'gopls', args: ['serve'] },
    ],
  },
  {
    language: 'rust',
    languageId: 'rust',
    extensions: ['.rs'],
    candidates: [
      { command: 'rust-analyzer', args: [] },
    ],
  },
];

const LSP_SYMBOL_KIND: Record<number, string> = {
  1: 'file', 2: 'module', 3: 'namespace', 4: 'package', 5: 'class',
  6: 'method', 7: 'property', 8: 'field', 9: 'constructor', 10: 'enum',
  11: 'interface', 12: 'function', 13: 'variable', 14: 'constant',
  22: 'enumMember', 23: 'struct', 24: 'event', 25: 'operator', 26: 'typeParameter',
};

function findExecutableOnPath(command: string): string | undefined {
  const pathEnv = process.env.PATH ?? '';
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const suffix of suffixes) {
      const full = join(dir, `${command}${suffix}`);
      try {
        accessSync(full, constants.X_OK);
        return full;
      } catch {
        // Keep scanning PATH.
      }
    }
  }
  return undefined;
}

export function detectLspServerForFile(filePath: string): {
  spec: LspServerSpec;
  executable: string;
  args: readonly string[];
} | undefined {
  const ext = extname(filePath).toLowerCase();
  const spec = LSP_SERVER_SPECS.find(item => item.extensions.includes(ext));
  if (!spec) return undefined;
  for (const candidate of spec.candidates) {
    const executable = findExecutableOnPath(candidate.command);
    if (executable) return { spec, executable, args: candidate.args };
  }
  return undefined;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const IDLE_TTL_MS = 3 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

class StdioLspSession {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, PendingRpc>();
  private readonly openDocs = new Map<string, { version: number; text: string }>();
  private readonly diagnosticsByUri = new Map<string, CodeDiagnostic[]>();
  private nextId = 1;
  private buffer = Buffer.alloc(0);
  private initialized = false;
  private closed = false;
  private idleTimer?: ReturnType<typeof setTimeout>;

  constructor(
    readonly key: string,
    readonly workspace: string,
    readonly languageId: string,
    executable: string,
    args: readonly string[],
    private readonly onClose: () => void,
  ) {
    this.proc = spawnStdioProcess({
      program: executable,
      args,
      cwd: workspace,
      env: prepareSafeToolEnv(process.env),
    });
    this.proc.unref();
    this.proc.stdout.on('data', (chunk: Buffer) => this.handleData(chunk));
    this.proc.on('exit', () => this.dispose());
    this.proc.on('error', () => this.dispose());
    this.touch();
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.dispose(), IDLE_TTL_MS);
    this.idleTimer.unref?.();
  }

  private writeMessage(payload: Record<string, unknown>): void {
    if (this.closed || !this.proc.stdin.writable) return;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8');
    this.proc.stdin.write(Buffer.concat([header, body]));
  }

  private handleData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const headerText = this.buffer.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const frameEnd = headerEnd + 4 + length;
      if (this.buffer.length < frameEnd) return;
      const jsonBuf = this.buffer.subarray(headerEnd + 4, frameEnd);
      this.buffer = this.buffer.subarray(frameEnd);
      try {
        const msg = JSON.parse(jsonBuf.toString('utf8')) as Record<string, unknown>;
        this.dispatch(msg);
      } catch {
        // Ignore malformed frame.
      }
    }
  }

  private dispatch(msg: Record<string, unknown>): void {
    if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === 'object') {
        entry.reject(new Error(String((msg.error as { message?: unknown }).message ?? 'LSP error')));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (msg.method === 'textDocument/publishDiagnostics' && msg.params && typeof msg.params === 'object') {
      const params = msg.params as { uri?: string; diagnostics?: Array<Record<string, unknown>> };
      if (typeof params.uri !== 'string' || !Array.isArray(params.diagnostics)) return;
      const filePath = uriToDisplayPath(this.workspace, params.uri);
      const parsed: CodeDiagnostic[] = [];
      for (const d of params.diagnostics) {
        const severityNum = Number(d.severity ?? 1);
        if (severityNum !== 1 && severityNum !== 2) continue;
        const start = (d.range as { start?: { line?: number; character?: number } } | undefined)?.start;
        parsed.push({
          file: filePath,
          line: (start?.line ?? 0) + 1,
          column: (start?.character ?? 0) + 1,
          code: d.code !== undefined ? String(d.code) : 'LSP',
          severity: severityNum === 1 ? 'error' : 'warning',
          message: String(d.message ?? '').trim(),
        });
      }
      this.diagnosticsByUri.set(params.uri, parsed);
    }
  }

  request<T>(method: string, params: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    if (this.closed) return Promise.reject(new Error('LSP session is closed'));
    this.touch();
    const id = this.nextId++;
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`LSP request timed out: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: value => resolvePromise(value as T),
        reject: rejectPromise,
        timer,
      });
      this.writeMessage({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.touch();
    this.writeMessage({ jsonrpc: '2.0', method, params });
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    const rootUri = pathToFileURL(this.workspace).href;
    await this.request('initialize', {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
      capabilities: {
        textDocument: {
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          definition: {},
          references: {},
          publishDiagnostics: {},
        },
        workspace: { symbol: {} },
      },
    });
    this.notify('initialized', {});
    this.initialized = true;
  }

  syncDocument(absPath: string): { uri: string; text: string } {
    const uri = pathToFileURL(absPath).href;
    const text = readFileSync(absPath, 'utf8');
    const prev = this.openDocs.get(uri);
    if (!prev) {
      this.openDocs.set(uri, { version: 1, text });
      this.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: this.languageId, version: 1, text },
      });
    } else if (prev.text !== text) {
      const version = prev.version + 1;
      this.openDocs.set(uri, { version, text });
      this.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    }
    return { uri, text };
  }

  getPublishedDiagnostics(uri: string): CodeDiagnostic[] {
    return this.diagnosticsByUri.get(uri) ?? [];
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('LSP session closed'));
    }
    this.pending.clear();
    try {
      this.proc.kill('SIGTERM');
    } catch {
      // Ignore already exited.
    }
    this.onClose();
  }
}

const lspSessions = new Map<string, StdioLspSession>();

function uriToDisplayPath(workspace: string, uri: string): string {
  try {
    const abs = fileURLToPath(uri);
    const rel = relative(workspace, abs);
    if (!rel || isAbsolute(rel) || rel.startsWith(`..${sep}`)) return abs;
    return rel.split(sep).join('/');
  } catch {
    return uri;
  }
}

function previewLineFromUri(uri: string, line1Based: number): string | undefined {
  try {
    const abs = fileURLToPath(uri);
    const text = readFileSync(abs, 'utf8');
    return text.split(/\r?\n/)[line1Based - 1]?.trim().slice(0, 160);
  } catch {
    return undefined;
  }
}

function getOrCreateLspSession(
  workspace: string,
  targetPath: string,
): StdioLspSession | undefined {
  const detected = detectLspServerForFile(targetPath);
  if (!detected) return undefined;
  const key = `${workspace}::${detected.spec.language}`;
  const existing = lspSessions.get(key);
  if (existing) return existing;
  const session = new StdioLspSession(
    key,
    workspace,
    detected.spec.languageId,
    detected.executable,
    detected.args,
    () => lspSessions.delete(key),
  );
  lspSessions.set(key, session);
  return session;
}

export async function runLspIntelligence(
  workspace: string,
  request: CodeIntelligenceRequest,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<CodeIntelligenceResult | undefined> {
  const samplePath = request.path ?? request.paths?.[0];
  if (!samplePath) return undefined;
  const session = getOrCreateLspSession(workspace, samplePath);
  if (!session) return undefined;
  const limit = Math.max(1, Math.min(200, request.limit ?? 80));

  await session.ensureInitialized();

  if (request.action === 'diagnostics') {
    const targets = (request.paths?.length ? request.paths : request.path ? [request.path] : [])
      .map(p => resolve(workspace, p))
      .filter(p => existsSync(p));
    const uris = targets.map(abs => session.syncDocument(abs).uri);
    // Give the LSP server a brief window to publish diagnostics after sync.
    await new Promise(r => setTimeout(r, Math.min(350, timeoutMs)));
    const diagnostics = uris
      .flatMap(uri => session.getPublishedDiagnostics(uri))
      .filter(d => d.severity === 'error');
    return {
      engine: 'lsp',
      action: 'diagnostics',
      diagnostics: diagnostics.slice(0, limit),
      truncated: diagnostics.length > limit,
    };
  }

  const abs = resolve(workspace, samplePath);
  const { uri, text } = session.syncDocument(abs);

  if (request.action === 'symbols') {
    if (request.path) {
      const raw = await session.request<Array<Record<string, unknown>> | null>(
        'textDocument/documentSymbol',
        { textDocument: { uri } },
        timeoutMs,
      );
      const symbols: CodeSymbol[] = [];
      const displayPath = uriToDisplayPath(workspace, uri);
      const walk = (items: Array<Record<string, unknown>>, container?: string) => {
        for (const item of items) {
          if (symbols.length >= limit) return;
          const name = String(item.name ?? '');
          const kind = LSP_SYMBOL_KIND[Number(item.kind ?? 0)] ?? 'symbol';
          const range = (item.selectionRange ?? item.range ?? (item.location as { range?: unknown } | undefined)?.range) as
            | { start?: { line?: number; character?: number }; end?: { line?: number } }
            | undefined;
          symbols.push({
            name,
            kind,
            path: displayPath,
            line: (range?.start?.line ?? 0) + 1,
            ...(range?.end?.line !== undefined ? { endLine: range.end.line + 1 } : {}),
            column: (range?.start?.character ?? 0) + 1,
            ...(container ? { container } : {}),
          });
          if (Array.isArray(item.children)) {
            walk(item.children as Array<Record<string, unknown>>, name);
          }
        }
      };
      if (Array.isArray(raw)) walk(raw);
      return { engine: 'lsp', action: 'symbols', symbols, truncated: symbols.length >= limit };
    }
    const raw = await session.request<Array<Record<string, unknown>> | null>(
      'workspace/symbol',
      { query: request.symbol ?? '' },
      timeoutMs,
    );
    const symbols: CodeSymbol[] = (raw ?? []).slice(0, limit).map(item => {
      const loc = item.location as { uri?: string; range?: { start?: { line?: number; character?: number } } } | undefined;
      return {
        name: String(item.name ?? ''),
        kind: LSP_SYMBOL_KIND[Number(item.kind ?? 0)] ?? 'symbol',
        path: loc?.uri ? uriToDisplayPath(workspace, loc.uri) : samplePath,
        line: (loc?.range?.start?.line ?? 0) + 1,
        column: (loc?.range?.start?.character ?? 0) + 1,
        ...(typeof item.containerName === 'string' && item.containerName ? { container: item.containerName } : {}),
      };
    });
    return { engine: 'lsp', action: 'symbols', symbols };
  }

  const pos = resolvePositionInText(text, {
    line: request.line,
    column: request.column,
    symbol: request.symbol,
  });
  if (!pos) {
    throw new Error(`Could not locate position in ${samplePath}; provide \`line\` or \`symbol\`.`);
  }
  const position = { line: pos.line - 1, character: pos.column - 1 };

  if (request.action === 'hover') {
    const raw = await session.request<{ contents?: unknown } | null>(
      'textDocument/hover',
      { textDocument: { uri }, position },
      timeoutMs,
    );
    if (!raw?.contents) return { engine: 'lsp', action: 'hover', hover: null };
    const textContent = extractHoverText(raw.contents);
    const hover: CodeHover = {
      path: uriToDisplayPath(workspace, uri),
      line: pos.line,
      column: pos.column,
      signature: textContent,
    };
    return { engine: 'lsp', action: 'hover', hover };
  }

  const method = request.action === 'definition' ? 'textDocument/definition' : 'textDocument/references';
  const params = request.action === 'definition'
    ? { textDocument: { uri }, position }
    : { textDocument: { uri }, position, context: { includeDeclaration: true } };
  const raw = await session.request<unknown>(method, params, timeoutMs);
  const rawList = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const locations: CodeLocation[] = [];
  for (const item of rawList.slice(0, limit)) {
    const rec = item as Record<string, unknown>;
    const targetUri = String(rec.targetUri ?? rec.uri ?? '');
    const range = (rec.targetSelectionRange ?? rec.range) as
      | { start?: { line?: number; character?: number }; end?: { line?: number } }
      | undefined;
    if (!targetUri || !range?.start) continue;
    const lineNum = (range.start.line ?? 0) + 1;
    locations.push({
      path: uriToDisplayPath(workspace, targetUri),
      line: lineNum,
      column: (range.start.character ?? 0) + 1,
      ...(range.end?.line !== undefined ? { endLine: range.end.line + 1 } : {}),
      preview: previewLineFromUri(targetUri, lineNum),
      ...(request.action === 'definition' ? { isDefinition: true } : {}),
    });
  }
  return {
    engine: 'lsp',
    action: request.action,
    locations,
    truncated: rawList.length > limit,
  };
}

function extractHoverText(contents: unknown): string {
  if (typeof contents === 'string') return contents.trim();
  if (Array.isArray(contents)) {
    return contents.map(extractHoverText).filter(Boolean).join('\n\n').trim();
  }
  if (contents && typeof contents === 'object' && 'value' in contents) {
    return String((contents as { value?: unknown }).value ?? '').trim();
  }
  return '';
}

export function clearLspIntelligenceSessions(): void {
  for (const session of [...lspSessions.values()]) {
    session.dispose();
  }
}
