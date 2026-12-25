import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useDebouncedCallback } from 'use-debounce';

import { inferMimeTypeFromFileName, PPTX_PREVIEW_MAX_CHARS } from '@/features/chat/attachments/attachment-utils-core';
import {
  detectPreviewFileType,
  getPreviewFileName,
  inferPreviewMimeType,
  readModeForPreviewType,
} from '@/features/preview-runtime/detect-preview-file';
import type {
  PreviewFileDescriptor,
  PreviewLoadedSource,
} from '@/features/preview-runtime/preview-types';
import {
  downloadBinaryFile,
  downloadTextFile,
  fetchWorkspaceFileBlob,
  readWorkspaceFile,
  resolveWorkspaceFileReference,
  resolveWorkspaceFileResource,
  writeWorkspaceFile,
} from '@/features/workspace/workspace-api';
import type { WorkspaceEditorRequestOptions } from '@/features/workspace/workspace-api';
import { isElectron } from '@/lib/electron-env';

function useWorkspacePreviewReadOpts({
  projectId,
  conversationId,
  agentId,
}: {
  projectId?: string;
  conversationId?: string;
  agentId?: string;
}): WorkspaceEditorRequestOptions | undefined {
  return useMemo(() => {
    const pid = projectId?.trim();
    if (pid) return { projectId: pid };
    const sk = conversationId?.trim();
    if (sk) return { conversationId: sk };
    const aid = agentId?.trim();
    return aid ? { agentId: aid } : undefined;
  }, [agentId, projectId, conversationId]);
}

type WorkspacePreviewLoadState = PreviewLoadedSource & {
  pptxText: string | null;
  pptxTruncated: boolean;
  pptxError: string | null;
};

type EditorUiState = {
  sourceEditMode: boolean;
  saveStatus: 'idle' | 'saving' | 'saved' | 'error';
};

type WorkspacePreviewAction =
  | { type: 'clear'; descriptor: PreviewFileDescriptor }
  | { type: 'loadStart'; descriptor: PreviewFileDescriptor }
  | {
      type: 'loadSuccess';
      payload: {
        descriptor: PreviewFileDescriptor;
        textContent?: string | null;
        binaryBuffer?: ArrayBuffer | null;
        fileResourceId?: string | null;
        mtimeMs?: number | null;
      };
    }
  | { type: 'loadError'; descriptor: PreviewFileDescriptor; error: string }
  | { type: 'patchMtime'; mtimeMs: number }
  | { type: 'patchText'; text: string }
  | { type: 'pptxClear' }
  | { type: 'pptxSuccess'; text: string; truncated: boolean }
  | { type: 'pptxError'; error: string };

function emptyLoaded(descriptor: PreviewFileDescriptor): WorkspacePreviewLoadState {
  return {
    descriptor,
    textContent: null,
    binaryBuffer: null,
    fileResourceId: null,
    mtimeMs: null,
    loadError: null,
    loading: false,
    pptxText: null,
    pptxTruncated: false,
    pptxError: null,
  };
}

function previewReducer(state: WorkspacePreviewLoadState, action: WorkspacePreviewAction): WorkspacePreviewLoadState {
  switch (action.type) {
    case 'clear':
      return emptyLoaded(action.descriptor);
    case 'loadStart':
      return { ...emptyLoaded(action.descriptor), loading: true };
    case 'loadSuccess':
      return {
        ...state,
        descriptor: action.payload.descriptor,
        textContent: action.payload.textContent ?? null,
        binaryBuffer: action.payload.binaryBuffer ?? null,
        fileResourceId: action.payload.fileResourceId ?? null,
        mtimeMs: action.payload.mtimeMs ?? null,
        loadError: null,
        loading: false,
      };
    case 'loadError':
      return { ...emptyLoaded(action.descriptor), loadError: action.error };
    case 'patchMtime':
      return { ...state, mtimeMs: action.mtimeMs };
    case 'patchText':
      return { ...state, textContent: action.text };
    case 'pptxClear':
      return { ...state, pptxText: null, pptxTruncated: false, pptxError: null };
    case 'pptxSuccess':
      return { ...state, pptxText: action.text, pptxTruncated: action.truncated, pptxError: null };
    case 'pptxError':
      return { ...state, pptxText: null, pptxTruncated: false, pptxError: action.error };
  }
}

function editorReducer(state: EditorUiState, action: { type: 'reset' } | { type: 'source'; value: boolean | ((p: boolean) => boolean) } | { type: 'saveStatus'; value: EditorUiState['saveStatus'] }): EditorUiState {
  switch (action.type) {
    case 'reset':
      return { sourceEditMode: false, saveStatus: 'idle' };
    case 'source':
      return { ...state, sourceEditMode: typeof action.value === 'function' ? action.value(state.sourceEditMode) : action.value };
    case 'saveStatus':
      return { ...state, saveStatus: action.value };
  }
}

export function useWorkspacePreviewState({
  filePath,
  projectId,
  conversationId,
  agentId,
  resolvedFile,
  initialEditMode = false,
}: {
  initialEditMode?: boolean;
  filePath: string | null;
  projectId?: string;
  conversationId?: string;
  agentId?: string;
  resolvedFile?: { id: string; mtimeMs?: number };
}) {
  const readOpts = useWorkspacePreviewReadOpts({ projectId, conversationId, agentId });
  const descriptor = useMemo((): PreviewFileDescriptor => {
    const fileName = filePath ? getPreviewFileName(filePath) : '';
    const mimeType = inferPreviewMimeType(fileName, inferMimeTypeFromFileName(fileName));
    const type = filePath ? detectPreviewFileType(fileName, mimeType) : 'unsupported';
    return {
      id: filePath || '__empty__',
      context: 'workspace',
      fileName,
      mimeType,
      type,
      source: { kind: 'workspace', path: filePath || '', conversationId, agentId },
    };
  }, [agentId, filePath, conversationId]);

  const [preview, dispatchPreview] = useReducer(previewReducer, descriptor, emptyLoaded);
  const [editorUi, dispatchEditorUi] = useReducer(editorReducer, {
    sourceEditMode: initialEditMode,
    saveStatus: 'idle',
  });
  const [recentOpenWithApps, setRecentOpenWithApps] = useState<Array<{ name: string; path: string; lastUsedAt: number; iconDataUrl?: string }>>([]);
  const [recommendedOpenWithApps, setRecommendedOpenWithApps] = useState<Array<{ name: string; path: string; iconDataUrl?: string }>>([]);
  const trackedFilePathRef = useRef(filePath);
  const revisionRef = useRef<string | undefined>(undefined);
  const draftRef = useRef<string | null>(null);
  const savedRef = useRef<string | null>(null);
  const savingRef = useRef<Promise<boolean> | null>(null);
  const [dirty, setDirty] = useState(false);
  const [externalChange, setExternalChange] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  if (trackedFilePathRef.current !== filePath) {
    trackedFilePathRef.current = filePath;
    dispatchEditorUi({ type: 'reset' });
  }

  useEffect(() => {
    if (!filePath) {
      dispatchPreview({ type: 'clear', descriptor });
      return;
    }

    let cancelled = false;
    dispatchPreview({ type: 'loadStart', descriptor });
    const mode = readModeForPreviewType(descriptor.type);

    const finishError = (err: unknown) => {
      if (!cancelled) dispatchPreview({ type: 'loadError', descriptor, error: err instanceof Error ? err.message : String(err) });
    };

    if (mode === 'metadata') {
      const initialResolved = refreshKey === 0 ? resolvedFile : undefined;
      void Promise.all([
        resolveWorkspaceFileResource(filePath, readOpts, initialResolved).catch(() => null),
        resolveWorkspaceFileReference(filePath, readOpts).catch(() => null),
      ])
        .then(async ([resource, ref]) => {
          if (!resource) {
            if (!cancelled) {
              dispatchPreview({
                type: 'loadSuccess',
                payload: {
                  descriptor,
                  fileResourceId: ref?.fileId ?? null,
                  mtimeMs: typeof ref?.mtimeMs === 'number' ? ref.mtimeMs : null,
                },
              });
            }
            return;
          }

          const resolvedDescriptor: PreviewFileDescriptor = {
            ...descriptor,
            mimeType: resource.mimeType,
            type: detectPreviewFileType(resource.name, resource.mimeType),
          };
          if (readModeForPreviewType(resolvedDescriptor.type) === 'text') {
            const { content, mtimeMs, revision } = await readWorkspaceFile(filePath, readOpts, { id: resource.id, mtimeMs: resource.modifiedAt });
            if (!cancelled) { revisionRef.current = revision; draftRef.current = content; savedRef.current = content; setDirty(false); setExternalChange(false); }
            if (!cancelled) {
              dispatchPreview({
                type: 'loadSuccess',
                payload: {
                  descriptor: resolvedDescriptor,
                  textContent: content,
                  fileResourceId: resource.id,
                  mtimeMs: typeof mtimeMs === 'number' ? mtimeMs : resource.modifiedAt,
                },
              });
            }
            return;
          }

          if (!cancelled) {
            dispatchPreview({
              type: 'loadSuccess',
              payload: {
                descriptor: resolvedDescriptor,
                fileResourceId: resource.id,
                mtimeMs: resource.modifiedAt,
              },
            });
          }
        })
        .catch(finishError);
      return () => {
        cancelled = true;
      };
    }

    if (mode === 'text') {
      void readWorkspaceFile(filePath, readOpts, refreshKey === 0 ? resolvedFile : undefined)
        .then(({ content, mtimeMs, revision, fileId }) => {
          if (!cancelled) { revisionRef.current = revision; draftRef.current = content; savedRef.current = content; setDirty(false); setExternalChange(false); }
          if (!cancelled) {
            dispatchPreview({
              type: 'loadSuccess',
              payload: {
                descriptor,
                textContent: content,
                fileResourceId: fileId ?? null,
                mtimeMs: typeof mtimeMs === 'number' ? mtimeMs : null,
              },
            });
          }
        })
        .catch(finishError);
    } else {
      const initialResolved = refreshKey === 0 ? resolvedFile : undefined;
      void Promise.all([
        fetchWorkspaceFileBlob(filePath, readOpts, initialResolved),
        resolveWorkspaceFileReference(filePath, readOpts).catch(() => null),
      ])
        .then(async ([blob, ref]) => {
          const binaryBuffer = await blob.arrayBuffer();
          if (!cancelled) {
            dispatchPreview({
              type: 'loadSuccess',
              payload: {
                descriptor,
                binaryBuffer,
                fileResourceId: ref?.fileId ?? initialResolved?.id ?? null,
                mtimeMs: typeof ref?.mtimeMs === 'number' ? ref.mtimeMs : initialResolved?.mtimeMs ?? null,
              },
            });
          }
        })
        .catch(finishError);
    }

    return () => {
      cancelled = true;
    };
  }, [descriptor, filePath, readOpts, refreshKey, resolvedFile]);

  useEffect(() => {
    if (!preview.binaryBuffer || preview.descriptor.type !== 'pptx') {
      dispatchPreview({ type: 'pptxClear' });
      return;
    }
    let cancelled = false;
    dispatchPreview({ type: 'pptxClear' });
    void import('@/features/chat/attachments/attachment-process-heavy')
      .then((mod) => mod.processPptx(preview.binaryBuffer!, preview.descriptor.fileName))
      .then(({ extractedText }) => {
        if (cancelled) return;
        const truncated = extractedText.length > PPTX_PREVIEW_MAX_CHARS;
        dispatchPreview({
          type: 'pptxSuccess',
          text: truncated ? extractedText.slice(0, PPTX_PREVIEW_MAX_CHARS) : extractedText,
          truncated,
        });
      })
      .catch((e) => {
        if (!cancelled) dispatchPreview({ type: 'pptxError', error: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [preview.binaryBuffer, preview.descriptor.fileName, preview.descriptor.type]);

  const flushSource = useCallback(async (): Promise<boolean> => {
    if (savingRef.current) {
      const ok = await savingRef.current;
      if (!ok) return false;
    }
    if (!filePath || draftRef.current === null || draftRef.current === savedRef.current) return true;
    const save = async () => {
      dispatchEditorUi({ type: 'saveStatus', value: 'saving' });
      try {
        while (draftRef.current !== savedRef.current) {
          const next = draftRef.current!;
          const result = await writeWorkspaceFile(filePath, next, readOpts, revisionRef.current);
          revisionRef.current = result.revision;
          savedRef.current = next;
          if (typeof result.mtimeMs === 'number') dispatchPreview({ type: 'patchMtime', mtimeMs: result.mtimeMs });
        }
        setDirty(false);
        dispatchEditorUi({ type: 'saveStatus', value: 'saved' });
        return true;
      } catch {
        dispatchEditorUi({ type: 'saveStatus', value: 'error' });
        return false;
      }
    };
    const pending = save();
    savingRef.current = pending;
    try { return await pending; } finally { if (savingRef.current === pending) savingRef.current = null; }
  }, [filePath, readOpts]);
  const debouncedSourceSave = useDebouncedCallback(() => void flushSource(), 500);
  const onSourceChange = useCallback((next: string) => {
    draftRef.current = next;
    setDirty(next !== savedRef.current);
    dispatchPreview({ type: 'patchText', text: next });
    debouncedSourceSave();
  }, [debouncedSourceSave]);
  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      if (draftRef.current !== savedRef.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', leave);
    return () => { window.removeEventListener('beforeunload', leave); debouncedSourceSave.cancel(); };
  }, [debouncedSourceSave]);
  const refresh = useCallback(() => {
    if (!dirty && !savingRef.current) setRefreshKey((n) => n + 1);
  }, [dirty]);

  const checkingRef = useRef(false);
  const checkForUpdates = useCallback(async () => {
    if (!filePath || preview.loading || savingRef.current || checkingRef.current) return;
    if (preview.fileResourceId?.startsWith('space-library.')) return;
    checkingRef.current = true;
    try {
      const resource = await resolveWorkspaceFileResource(
        filePath,
        readOpts,
        preview.fileResourceId ? { id: preview.fileResourceId, mtimeMs: preview.mtimeMs ?? undefined } : undefined,
      );
      if (!resource) return;
      const changed = revisionRef.current ? resource.revision !== revisionRef.current
        : preview.mtimeMs != null && resource.modifiedAt !== preview.mtimeMs;
      if (!changed) return;
      if (dirty || editorUi.sourceEditMode) setExternalChange(true);
      else refresh();
    } catch {
      if (dirty || editorUi.sourceEditMode) setExternalChange(true);
    } finally { checkingRef.current = false; }
  }, [dirty, editorUi.sourceEditMode, filePath, preview.fileResourceId, preview.loading, preview.mtimeMs, readOpts, refresh]);

  const onDownload = useCallback(async () => {
    if (!filePath) return;
    const name = getPreviewFileName(filePath);
    if (preview.binaryBuffer) {
      downloadBinaryFile(name, preview.binaryBuffer, preview.descriptor.mimeType || 'application/octet-stream');
      return;
    }
    if (preview.textContent != null) {
      downloadTextFile(name, preview.textContent);
      return;
    }
    const blob = await fetchWorkspaceFileBlob(filePath, readOpts);
    downloadBinaryFile(name, await blob.arrayBuffer(), preview.descriptor.mimeType || blob.type || 'application/octet-stream');
  }, [filePath, preview.binaryBuffer, preview.descriptor.mimeType, preview.textContent, readOpts]);

  const createAttachmentFile = useCallback(async (): Promise<File> => {
    if (!filePath) throw new Error('No workspace file selected');
    const name = getPreviewFileName(filePath);
    const type = preview.descriptor.mimeType || 'application/octet-stream';
    let blob: Blob;
    if (preview.binaryBuffer) {
      blob = new Blob([preview.binaryBuffer], { type });
    } else if (preview.textContent != null) {
      blob = new Blob([preview.textContent], { type });
    } else {
      blob = await fetchWorkspaceFileBlob(filePath, readOpts);
    }
    return new File([blob], name, {
      type: preview.descriptor.mimeType || blob.type || 'application/octet-stream',
      lastModified: preview.mtimeMs ?? Date.now(),
    });
  }, [filePath, preview.binaryBuffer, preview.descriptor.mimeType, preview.mtimeMs, preview.textContent, readOpts]);

  const canDownload = !preview.loading && Boolean(filePath);
  const canOpenWithSystemApp =
    isElectron()
    && (
      (Boolean(preview.fileResourceId) && Boolean(window.electronAPI?.shell?.openFileResource))
      || (
        preview.descriptor.type === 'spreadsheet'
        && Boolean(preview.binaryBuffer)
        && Boolean(window.electronAPI?.shell?.openTemporaryFile)
      )
    );
  const canChooseOpenWithApp =
    isElectron() && Boolean(preview.fileResourceId) && Boolean(window.electronAPI?.shell?.chooseAppAndOpenFileResource);

  const refreshOpenWithApps = useCallback(async () => {
    const fileResourceId = preview.fileResourceId;
    if (!isElectron() || !fileResourceId || !window.electronAPI?.shell?.getOpenWithAppsForFileResource) {
      setRecommendedOpenWithApps([]);
      setRecentOpenWithApps([]);
      return;
    }
    try {
      const apps = await window.electronAPI.shell.getOpenWithAppsForFileResource(fileResourceId);
      setRecommendedOpenWithApps(apps.recommended.map((app) => ({ name: app.name, path: app.path, iconDataUrl: app.iconDataUrl })));
      setRecentOpenWithApps(apps.recent.map((app) => ({ name: app.name, path: app.path, iconDataUrl: app.iconDataUrl, lastUsedAt: app.lastUsedAt })));
    } catch {
      setRecommendedOpenWithApps([]);
      setRecentOpenWithApps([]);
    }
  }, [preview.fileResourceId]);

  useEffect(() => {
    void refreshOpenWithApps();
  }, [refreshOpenWithApps]);

  const onOpenWithSystemApp = useCallback(async () => {
    const fileResourceId = preview.fileResourceId;
    if (fileResourceId && window.electronAPI?.shell?.openFileResource) {
      return window.electronAPI.shell.openFileResource(fileResourceId);
    }
    if (
      preview.descriptor.type === 'spreadsheet'
      && preview.binaryBuffer
      && window.electronAPI?.shell?.openTemporaryFile
    ) {
      return window.electronAPI.shell.openTemporaryFile({
        fileName: preview.descriptor.fileName,
        data: new Uint8Array(preview.binaryBuffer),
      });
    }
    return undefined;
  }, [preview.binaryBuffer, preview.descriptor.fileName, preview.descriptor.type, preview.fileResourceId]);

  const onChooseOpenWithApp = useCallback(async () => {
    const fileResourceId = preview.fileResourceId;
    if (!fileResourceId || !window.electronAPI?.shell?.chooseAppAndOpenFileResource) return;
    const result = await window.electronAPI.shell.chooseAppAndOpenFileResource(fileResourceId);
    if (result.ok) void refreshOpenWithApps();
    return result;
  }, [preview.fileResourceId, refreshOpenWithApps]);

  const onOpenWithRecentApp = useCallback(
    async (appPath: string) => {
      const fileResourceId = preview.fileResourceId;
      if (!fileResourceId || !appPath || !window.electronAPI?.shell?.openFileResourceWithApp) return;
      const result = await window.electronAPI.shell.openFileResourceWithApp(fileResourceId, appPath);
      if (result.ok) void refreshOpenWithApps();
      return result;
    },
    [preview.fileResourceId, refreshOpenWithApps],
  );

  const canRevealInFolder =
    isElectron() && Boolean(preview.fileResourceId) && Boolean(window.electronAPI?.shell?.showFileResourceInFolder);
  const onRevealInFolder = useCallback(async () => {
    const fileResourceId = preview.fileResourceId;
    if (fileResourceId && window.electronAPI?.shell?.showFileResourceInFolder) {
      return window.electronAPI.shell.showFileResourceInFolder(fileResourceId);
    }
    return undefined;
  }, [preview.fileResourceId]);

  return {
    ...preview,
    dirty, externalChange, flushSource, refresh, checkForUpdates,
    extractedText: preview.descriptor.type === 'pptx' ? preview.pptxText : null,
    extractedTextTruncated: preview.pptxTruncated,
    sourceEditMode: editorUi.sourceEditMode,
    setSourceEditMode: (value: boolean | ((p: boolean) => boolean)) => dispatchEditorUi({ type: 'source', value }),
    saveStatus: editorUi.saveStatus,
    onSourceChange,
    onDownload,
    createAttachmentFile,
    canDownload,
    canOpenWithSystemApp,
    onOpenWithSystemApp,
    canChooseOpenWithApp,
    onChooseOpenWithApp,
    recommendedOpenWithApps,
    recentOpenWithApps,
    onOpenWithRecentApp,
    canRevealInFolder,
    onRevealInFolder,
  };
}
