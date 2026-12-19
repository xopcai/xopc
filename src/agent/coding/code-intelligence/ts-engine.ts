import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import type * as tsTypes from 'typescript';

import { createLogger } from '../../../utils/logger.js';
import { resolvePositionInText } from './outline-fallback.js';
import type {
  CodeDiagnostic,
  CodeHover,
  CodeIntelligenceRequest,
  CodeIntelligenceResult,
  CodeLocation,
  CodeSymbol,
} from './types.js';

const log = createLogger('CodeIntelligence:TS');

type TsModule = typeof tsTypes;

export const TS_JS_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts',
  '.js', '.jsx', '.mjs', '.cjs',
  '.d.ts',
]);

export function isTypeScriptFamilyFile(filePath: string): boolean {
  return TS_JS_EXTENSIONS.has(extname(filePath).toLowerCase());
}

interface FileStamp {
  version: number;
  mtimeMs: number;
  size: number;
  contentHash?: string;
}

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

interface CachedTsWorkspace {
  key: string;
  workspace: string;
  projectPath?: string;
  ts: TsModule;
  service: tsTypes.LanguageService;
  fileNames: Set<string>;
  stamps: Map<string, FileStamp>;
  projectVersion: number;
  configMtimeMs: number;
  lastUsedAt: number;
  idleTimer?: ReturnType<typeof setTimeout>;
}

const MAX_CACHED_SERVICES = 6;
const IDLE_TTL_MS = 5 * 60_000;
const serviceCache = new Map<string, CachedTsWorkspace>();

function loadTypeScriptModule(workspace: string): TsModule | undefined {
  const localPkg = resolve(workspace, 'node_modules/typescript/lib/typescript.js');
  if (existsSync(localPkg)) {
    try {
      const req = createRequire(import.meta.url);
      return req(localPkg) as TsModule;
    } catch (error) {
      log.warn({ err: error, localPkg }, 'Failed loading workspace typescript module');
    }
  }
  try {
    const req = createRequire(import.meta.url);
    return req('typescript') as TsModule;
  } catch {
    return undefined;
  }
}

function statSafe(filePath: string): { mtimeMs: number; size: number } | undefined {
  try {
    const s = statSync(filePath);
    if (!s.isFile()) return undefined;
    return { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return undefined;
  }
}

function disposeCachedService(entry: CachedTsWorkspace): void {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  try {
    entry.service.dispose();
  } catch {
    // Best-effort cleanup.
  }
  serviceCache.delete(entry.key);
}

function touchService(entry: CachedTsWorkspace): void {
  entry.lastUsedAt = Date.now();
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => disposeCachedService(entry), IDLE_TTL_MS);
  entry.idleTimer.unref?.();
}

function evictOldestIfNeeded(): void {
  while (serviceCache.size >= MAX_CACHED_SERVICES) {
    let oldest: CachedTsWorkspace | undefined;
    for (const candidate of serviceCache.values()) {
      if (!oldest || candidate.lastUsedAt < oldest.lastUsedAt) oldest = candidate;
    }
    if (!oldest) break;
    disposeCachedService(oldest);
  }
}

function findConfigPath(workspace: string, project?: string): string | undefined {
  if (project) {
    const resolved = resolve(workspace, project);
    const rel = relative(workspace, resolved);
    if (rel === '..' || rel.startsWith(`..${sep}`)) {
      throw new Error('Project tsconfig must be inside the workspace');
    }
    if (!existsSync(resolved)) {
      throw new Error(`Project config not found: ${project}`);
    }
    return resolved;
  }
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const candidate = resolve(workspace, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function getOrCreateService(workspace: string, project?: string): CachedTsWorkspace | undefined {
  const ts = loadTypeScriptModule(workspace);
  if (!ts) return undefined;

  const configPath = findConfigPath(workspace, project);
  const configStat = configPath ? statSafe(configPath) : undefined;
  const configMtimeMs = configStat?.mtimeMs ?? 0;
  const key = `${workspace}::${configPath ?? 'default'}`;

  const existing = serviceCache.get(key);
  if (existing && existing.configMtimeMs === configMtimeMs) {
    touchService(existing);
    return existing;
  }
  if (existing) {
    disposeCachedService(existing);
  }

  evictOldestIfNeeded();

  let compilerOptions: tsTypes.CompilerOptions = {
    allowJs: true,
    checkJs: false,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
    skipLibCheck: true,
    noEmit: true,
  };
  const fileNames = new Set<string>();

  if (configPath) {
    const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
    if (!readResult.error && readResult.config) {
      const parsed = ts.parseJsonConfigFileContent(
        readResult.config,
        ts.sys,
        dirname(configPath),
        { noEmit: true },
        configPath,
      );
      compilerOptions = { ...parsed.options, noEmit: true };
      for (const fileName of parsed.fileNames) {
        fileNames.add(resolve(fileName));
      }
    }
  }

  const stamps = new Map<string, FileStamp>();
  const projectState = { version: 1 };

  const syncStampStatOnly = (fileName: string): number => {
    const info = statSafe(fileName);
    if (!info) return 0;
    const prev = stamps.get(fileName);
    if (!prev) {
      stamps.set(fileName, { version: 1, mtimeMs: info.mtimeMs, size: info.size });
      return 1;
    }
    if (prev.mtimeMs !== info.mtimeMs || prev.size !== info.size) {
      prev.version += 1;
      prev.mtimeMs = info.mtimeMs;
      prev.size = info.size;
      prev.contentHash = undefined;
    }
    return prev.version;
  };

  const host: tsTypes.LanguageServiceHost = {
    getScriptFileNames: () => [...fileNames],
    getScriptVersion: (fileName) => {
      const prev = stamps.get(fileName);
      if (prev) return String(prev.version);
      return String(syncStampStatOnly(fileName));
    },
    getScriptSnapshot: (fileName) => {
      if (!existsSync(fileName)) return undefined;
      try {
        const content = readFileSync(fileName, 'utf8');
        const info = statSafe(fileName);
        if (info) {
          const prev = stamps.get(fileName);
          stamps.set(fileName, {
            version: prev?.version ?? 1,
            mtimeMs: info.mtimeMs,
            size: info.size,
            contentHash: hashText(content),
          });
        }
        return ts.ScriptSnapshot.fromString(content);
      } catch {
        return undefined;
      }
    },
    getCurrentDirectory: () => workspace,
    getCompilationSettings: () => compilerOptions,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    getProjectVersion: () => String(projectState.version),
  };

  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  const entry: CachedTsWorkspace = {
    key,
    workspace,
    projectPath: configPath,
    ts,
    service,
    fileNames,
    stamps,
    get projectVersion() { return projectState.version; },
    set projectVersion(v: number) { projectState.version = v; },
    configMtimeMs,
    lastUsedAt: Date.now(),
  };
  serviceCache.set(key, entry);
  touchService(entry);
  return entry;
}

function ensureFilesTracked(
  entry: CachedTsWorkspace,
  absPaths: readonly string[],
  forceContentCheck = false,
): void {
  let dirty = false;
  for (const abs of absPaths) {
    const info = statSafe(abs);
    if (!info) {
      if (entry.fileNames.delete(abs)) dirty = true;
      entry.stamps.delete(abs);
      continue;
    }
    if (!entry.fileNames.has(abs)) {
      entry.fileNames.add(abs);
      dirty = true;
    }
    const prev = entry.stamps.get(abs);
    const statChanged = !prev || prev.mtimeMs !== info.mtimeMs || prev.size !== info.size;
    if (statChanged) {
      entry.stamps.set(abs, {
        version: (prev?.version ?? 0) + 1,
        mtimeMs: info.mtimeMs,
        size: info.size,
      });
      dirty = true;
      continue;
    }
    // For targeted files (small arrays), verify content hash to catch same-ms, same-byte edits
    // without loading entire large repositories into memory.
    if (forceContentCheck) {
      try {
        const contentHash = hashText(readFileSync(abs, 'utf8'));
        if (prev.contentHash !== contentHash) {
          entry.stamps.set(abs, {
            version: prev.version + 1,
            mtimeMs: info.mtimeMs,
            size: info.size,
            contentHash,
          });
          dirty = true;
        }
      } catch {
        // Ignore unreadable file; TS service will report if needed.
      }
    }
  }
  if (dirty) {
    entry.projectVersion += 1;
  }
}

function toDisplayPath(workspace: string, fileName: string): string {
  const rel = relative(workspace, fileName);
  if (!rel || isAbsolute(rel) || rel.startsWith(`..${sep}`)) return fileName;
  return rel.split(sep).join('/');
}

function linePreview(fileName: string, lineNumber1Based: number): string | undefined {
  try {
    const content = readFileSync(fileName, 'utf8');
    const lines = content.split(/\r?\n/);
    return lines[lineNumber1Based - 1]?.trim().slice(0, 160);
  } catch {
    return undefined;
  }
}

function resolveOffset(
  ts: TsModule,
  sourceFile: tsTypes.SourceFile,
  request: Pick<CodeIntelligenceRequest, 'line' | 'column' | 'symbol'>,
): { offset: number; line: number; column: number } | undefined {
  const pos = resolvePositionInText(sourceFile.text, {
    line: request.line,
    column: request.column,
    symbol: request.symbol,
  });
  if (!pos) return undefined;
  const lineIdx = Math.max(0, Math.min(sourceFile.getLineStarts().length - 1, pos.line - 1));
  const lineStart = sourceFile.getPositionOfLineAndCharacter(lineIdx, 0);
  const nextLineStart = lineIdx + 1 < sourceFile.getLineStarts().length
    ? sourceFile.getLineStarts()[lineIdx + 1]!
    : sourceFile.text.length;
  const maxChar = Math.max(0, nextLineStart - lineStart - 1);
  const charIdx = Math.max(0, Math.min(maxChar, pos.column - 1));
  return {
    offset: sourceFile.getPositionOfLineAndCharacter(lineIdx, charIdx),
    line: lineIdx + 1,
    column: charIdx + 1,
  };
}

function flattenDiagnostics(
  ts: TsModule,
  workspace: string,
  diagnostics: readonly tsTypes.Diagnostic[],
  limit: number,
): CodeDiagnostic[] {
  const out: CodeDiagnostic[] = [];
  for (const diag of diagnostics) {
    if (out.length >= limit) break;
    if (diag.category !== ts.DiagnosticCategory.Error && diag.category !== ts.DiagnosticCategory.Warning) continue;
    const message = ts.flattenDiagnosticMessageText(diag.messageText, '\n').trim();
    if (diag.file && diag.start !== undefined) {
      const lc = diag.file.getLineAndCharacterOfPosition(diag.start);
      out.push({
        file: toDisplayPath(workspace, diag.file.fileName),
        line: lc.line + 1,
        column: lc.character + 1,
        code: `TS${diag.code}`,
        severity: diag.category === ts.DiagnosticCategory.Error ? 'error' : 'warning',
        message,
      });
    } else {
      out.push({
        file: '(project)',
        line: 1,
        column: 1,
        code: `TS${diag.code}`,
        severity: diag.category === ts.DiagnosticCategory.Error ? 'error' : 'warning',
        message,
      });
    }
  }
  return out;
}

export function canUseTypeScriptEngine(workspace: string, targetPath?: string): boolean {
  if (targetPath && !isTypeScriptFamilyFile(targetPath)) return false;
  if (targetPath && isTypeScriptFamilyFile(targetPath)) return loadTypeScriptModule(workspace) !== undefined;
  return (existsSync(resolve(workspace, 'tsconfig.json')) || existsSync(resolve(workspace, 'jsconfig.json')))
    && loadTypeScriptModule(workspace) !== undefined;
}

export function runTypeScriptIntelligence(
  workspace: string,
  request: CodeIntelligenceRequest,
): CodeIntelligenceResult | undefined {
  const entry = getOrCreateService(workspace, request.project);
  if (!entry) return undefined;
  const { ts, service } = entry;
  const limit = Math.max(1, Math.min(200, request.limit ?? 80));

  if (request.action === 'diagnostics') {
    const requestedPaths = (request.paths?.length ? request.paths : request.path ? [request.path] : [])
      .map(p => resolve(workspace, p))
      .filter(p => isTypeScriptFamilyFile(p) && existsSync(p));

    if (requestedPaths.length > 0) {
      ensureFilesTracked(entry, requestedPaths, true);
      const raw: tsTypes.Diagnostic[] = [];
      for (const abs of requestedPaths) {
        raw.push(...service.getSyntacticDiagnostics(abs));
        raw.push(...service.getSemanticDiagnostics(abs));
      }
      const errorsOnly = raw.filter(d => d.category === ts.DiagnosticCategory.Error);
      const diagnostics = flattenDiagnostics(ts, workspace, errorsOnly, limit);
      return {
        engine: 'typescript',
        action: 'diagnostics',
        diagnostics,
        truncated: errorsOnly.length > diagnostics.length,
      };
    }

    // Full project diagnostics: refresh timestamps for tracked files.
    ensureFilesTracked(entry, [...entry.fileNames]);
    const program = service.getProgram();
    const raw = program ? ts.getPreEmitDiagnostics(program) : [];
    const errorsOnly = raw.filter(d => d.category === ts.DiagnosticCategory.Error);
    const diagnostics = flattenDiagnostics(ts, workspace, errorsOnly, limit);
    return {
      engine: 'typescript',
      action: 'diagnostics',
      diagnostics,
      truncated: errorsOnly.length > diagnostics.length,
    };
  }

  if (request.action === 'symbols') {
    if (request.path) {
      const abs = resolve(workspace, request.path);
      ensureFilesTracked(entry, [abs], true);
      const program = service.getProgram();
      const sourceFile = program?.getSourceFile(abs);
      const tree = service.getNavigationTree(abs);
      if (!sourceFile || !tree) {
        return { engine: 'typescript', action: 'symbols', symbols: [] };
      }
      const symbols: CodeSymbol[] = [];
      const displayPath = toDisplayPath(workspace, abs);
      const walk = (node: tsTypes.NavigationTree, container?: string) => {
        if (symbols.length >= limit) return;
        const isRoot = node.kind === ts.ScriptElementKind.scriptElement || node.text === '<global>';
        if (!isRoot && node.text && node.spans[0]) {
          const start = sourceFile.getLineAndCharacterOfPosition(node.spans[0].start);
          const end = sourceFile.getLineAndCharacterOfPosition(node.spans[0].start + node.spans[0].length);
          symbols.push({
            name: node.text,
            kind: node.kind,
            path: displayPath,
            line: start.line + 1,
            endLine: end.line + 1,
            column: start.character + 1,
            ...(container ? { container } : {}),
          });
        }
        const nextContainer = isRoot ? container : node.text;
        for (const child of node.childItems ?? []) {
          walk(child, nextContainer);
        }
      };
      walk(tree);
      return { engine: 'typescript', action: 'symbols', symbols, truncated: symbols.length >= limit };
    }

    if (!request.symbol?.trim()) {
      throw new Error('symbols action requires either `path` (file outline) or `symbol` (workspace symbol search)');
    }
    ensureFilesTracked(entry, [...entry.fileNames]);
    const items = service.getNavigateToItems(request.symbol.trim(), limit, undefined, true);
    const program = service.getProgram();
    const symbols: CodeSymbol[] = items.slice(0, limit).map(item => {
      const sf = program?.getSourceFile(item.fileName);
      const lc = sf ? sf.getLineAndCharacterOfPosition(item.textSpan.start) : { line: 0, character: 0 };
      return {
        name: item.name,
        kind: item.kind,
        path: toDisplayPath(workspace, item.fileName),
        line: lc.line + 1,
        column: lc.character + 1,
        ...(item.containerName ? { container: item.containerName } : {}),
      };
    });
    return { engine: 'typescript', action: 'symbols', symbols, truncated: items.length > limit };
  }

  // Remaining actions (`definition`, `references`, `hover`) need a target file & position (or symbol in workspace for references).
  if (!request.path) {
    if (request.action === 'references' && request.symbol?.trim()) {
      ensureFilesTracked(entry, [...entry.fileNames]);
      const match = service.getNavigateToItems(request.symbol.trim(), 5, undefined, true)
        .find(item => item.name === request.symbol!.trim())
        ?? service.getNavigateToItems(request.symbol.trim(), 1, undefined, true)[0];
      if (!match) {
        return { engine: 'typescript', action: 'references', locations: [], note: `No symbol matching "${request.symbol}" found in project.` };
      }
      const sf = service.getProgram()?.getSourceFile(match.fileName);
      if (!sf) return { engine: 'typescript', action: 'references', locations: [] };
      const lc = sf.getLineAndCharacterOfPosition(match.textSpan.start);
      return runTypeScriptIntelligence(workspace, {
        ...request,
        path: toDisplayPath(workspace, match.fileName),
        line: lc.line + 1,
        column: lc.character + 1,
      });
    }
    throw new Error(`${request.action} action requires \`path\``);
  }

  const abs = resolve(workspace, request.path);
  ensureFilesTracked(entry, [abs], true);
  const program = service.getProgram();
  const sourceFile = program?.getSourceFile(abs);
  if (!sourceFile) {
    throw new Error(`File could not be loaded by TypeScript service: ${request.path}`);
  }
  const resolved = resolveOffset(ts, sourceFile, request);
  if (!resolved) {
    throw new Error(`Could not locate position in ${request.path}; provide \`line\` (and optionally \`column\` or \`symbol\`).`);
  }

  if (request.action === 'hover') {
    const info = service.getQuickInfoAtPosition(abs, resolved.offset);
    if (!info) {
      return { engine: 'typescript', action: 'hover', hover: null };
    }
    const signature = ts.displayPartsToString(info.displayParts).trim();
    const documentation = ts.displayPartsToString(info.documentation).trim();
    const hover: CodeHover = {
      path: toDisplayPath(workspace, abs),
      line: resolved.line,
      column: resolved.column,
      signature,
      ...(documentation ? { documentation } : {}),
    };
    return { engine: 'typescript', action: 'hover', hover };
  }

  if (request.action === 'definition') {
    const defs = service.getDefinitionAndBoundSpan(abs, resolved.offset)?.definitions ?? [];
    const locations: CodeLocation[] = [];
    for (const def of defs.slice(0, limit)) {
      const defSf = program?.getSourceFile(def.fileName);
      const lc = defSf ? defSf.getLineAndCharacterOfPosition(def.textSpan.start) : { line: 0, character: 0 };
      const endLc = defSf ? defSf.getLineAndCharacterOfPosition(def.textSpan.start + def.textSpan.length) : lc;
      locations.push({
        path: toDisplayPath(workspace, def.fileName),
        line: lc.line + 1,
        column: lc.character + 1,
        endLine: endLc.line + 1,
        preview: linePreview(def.fileName, lc.line + 1),
        isDefinition: true,
      });
    }
    return { engine: 'typescript', action: 'definition', locations };
  }

  if (request.action === 'references') {
    ensureFilesTracked(entry, [...entry.fileNames]);
    const refGroups = service.findReferences(abs, resolved.offset) ?? [];
    const locations: CodeLocation[] = [];
    const seen = new Set<string>();
    let total = 0;
    for (const group of refGroups) {
      for (const ref of group.references) {
        total += 1;
        const refSf = service.getProgram()?.getSourceFile(ref.fileName);
        const lc = refSf ? refSf.getLineAndCharacterOfPosition(ref.textSpan.start) : { line: 0, character: 0 };
        const displayPath = toDisplayPath(workspace, ref.fileName);
        const dedupeKey = `${displayPath}:${lc.line + 1}:${lc.character + 1}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        if (locations.length < limit) {
          locations.push({
            path: displayPath,
            line: lc.line + 1,
            column: lc.character + 1,
            preview: linePreview(ref.fileName, lc.line + 1),
            isDefinition: ref.isDefinition,
            isWriteAccess: ref.isWriteAccess,
          });
        }
      }
    }
    return {
      engine: 'typescript',
      action: 'references',
      locations,
      truncated: total > locations.length,
    };
  }

  return undefined;
}

export function clearTypeScriptIntelligenceCache(): void {
  for (const entry of [...serviceCache.values()]) {
    disposeCachedService(entry);
  }
}
