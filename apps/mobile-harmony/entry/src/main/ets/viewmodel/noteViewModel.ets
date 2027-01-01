import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  cloneNoteBlock,
  combineAiAppendMarkdown,
  createEmptyNoteBlock,
  deriveNoteTitle,
  extractAiAppendContent,
  insertAttachmentMarkdownAtBlock,
  parseNoteDocument,
  serializeNoteDocument,
  toggleMarkdownTaskAtIndex,
  XopcNoteDocBlock,
} from '../common/noteMarkdown';
import { normalizeNoteTags } from '../common/notePresentation';
import { reconcileNoteSave, XopcNoteSaveReconciliation } from '../common/noteSync';
import {
  XopcNote, XopcNoteAiEditResult, XopcNoteDraft, XopcNoteHistoryEntry, XopcNoteIndexEntry, XopcNoteMetadataPatch,
  XopcNoteSnapshot, XopcNoteStatus, XopcNoteSyncState
} from '../model/note';
import { XopcNoteRepository } from '../repository/noteRepository';
import { XopcNoteDraftStore } from '../service/noteDraftStore';
import { XopcDeviceCrypto } from '../service/deviceCrypto';
import { XopcNoteMediaService } from '../service/noteMedia';
import { XopcChatAttachment } from '../model/chat';

const LOCAL_NOTE_PREFIX = 'local:';
const AUTOSAVE_DELAY_MS = 650;

export type XopcNoteAiApplyMode = 'replace' | 'append' | 'new_note';

/** State machine for the native notes list, editor, conflict handling, history and AI preview. */
@ObservedV2
export class XopcNoteViewModel {
  @Trace items: XopcNoteIndexEntry[] = [];
  @Trace selected?: XopcNote;
  @Trace draft?: XopcNoteDraft;
  @Trace remoteConflict?: XopcNote;
  @Trace history: XopcNoteHistoryEntry[] = [];
  @Trace snapshot?: XopcNoteSnapshot;
  @Trace aiPreview?: XopcNoteAiEditResult;
  @Trace loading: boolean = false;
  @Trace loadingMore: boolean = false;
  @Trace saving: boolean = false;
  @Trace openingConversation: boolean = false;
  @Trace openingId: string = '';
  @Trace error: string = '';
  @Trace search: string = '';
  @Trace status: XopcNoteStatus | '' = '';
  @Trace hasMore: boolean = false;
  @Trace editing: boolean = false;
  @Trace showingHistory: boolean = false;
  @Trace showingAi: boolean = false;
  @Trace editorRevision: number = 0;
  @Trace selecting: boolean = false;
  @Trace selectedIds: string[] = [];
  @Trace selectedText: string = '';
  @Trace activeCursorBlockIndex: number = -1;
  @Trace initialFocusBlock: number = -1;
  @Trace canUndo: boolean = false;
  @Trace canRedo: boolean = false;
  private repository: XopcNoteRepository = new XopcNoteRepository();
  private drafts: XopcNoteDraftStore = new XopcNoteDraftStore();
  private crypto: XopcDeviceCrypto = new XopcDeviceCrypto();
  private media: XopcNoteMediaService = new XopcNoteMediaService();
  private generation: number = 0;
  private saveTimer: number = -1;
  private projectId: string = '';
  private draftsReady?: Promise<void>;
  private listInFlight: boolean = false;
  private listOffset: number = 0;
  private listedSearch: string = '';
  private listedStatus: XopcNoteStatus | '' = '';

  async start(context: common.Context, initialId: string = '', initialStatus: XopcNoteStatus | '' = '',
    projectId: string = '', loadList: boolean = true): Promise<void> {
    this.projectId = projectId;
    this.status = initialStatus;
    if (initialId) this.openingId = initialId;
    else if (loadList && !projectId && !initialStatus) {
      const cached = this.repository.cachedList();
      if (cached) this.items = cached.items;
    }
    try {
      this.draftsReady = this.drafts.initialize(context);
      if (initialId) {
        await this.draftsReady;
        if (this.openingId !== initialId) return;
        await this.open(initialId);
      } else {
        if (loadList) await this.list();
        await this.draftsReady;
      }
      void this.flushPending(initialId);
    } catch (error) {
      this.error = (error as Error).message;
      this.openingId = '';
      hilog.warn(0x0000, 'XopcNotes', 'Notes startup failed: %{public}s', this.error);
    }
  }

  dispose(): void {
    this.generation++;
    this.cancelSaveTimer();
  }

  async list(more: boolean = false, replace: boolean = false, silent: boolean = false): Promise<void> {
    if ((this.loading || this.loadingMore || this.listInFlight) && !(replace && this.listInFlight)) return;
    if (more && !this.hasMore) return;
    this.listInFlight = true;
    const generation = ++this.generation;
    const showForegroundLoading = !more && !(silent && this.items.length > 0);
    this.loadingMore = more; this.loading = showForegroundLoading;
    this.error = '';
    try {
      const offset = more ? this.listOffset : 0;
      const search = more ? this.listedSearch : this.search;
      const status = more ? this.listedStatus : this.status;
      const remoteRequest = this.repository.list(search, status, offset, this.projectId);
      if (this.draftsReady) await Promise.all([this.draftsReady, remoteRequest]);
      const result = await remoteRequest;
      if (generation !== this.generation) return;
      const remoteItems = more ? this.items.concat(result.items.filter((item: XopcNoteIndexEntry): boolean =>
        !this.items.some((current: XopcNoteIndexEntry): boolean => current.id === item.id))) : result.items;
      const items = more ? remoteItems : await this.mergePendingDrafts(remoteItems, search, status);
      if (generation !== this.generation) return;
      this.items = items;
      this.listOffset = offset + result.items.length;
      this.listedSearch = search;
      this.listedStatus = status;
      this.hasMore = !!result.hasMore && result.items.length > 0;
    } catch (error) {
      if (generation === this.generation) {
        this.error = (error as Error).message;
        if (!more && !this.items.length) {
          try {
            const local = await this.mergePendingDrafts([], this.search, this.status);
            if (generation === this.generation) this.items = local;
          } catch (_storeError) {}
        }
        hilog.warn(0x0000, 'XopcNotes', 'Notes list failed: %{public}s', this.error);
      }
    }
    finally {
      if (generation === this.generation) { this.listInFlight = false; this.loading = false; this.loadingMore = false; }
    }
  }

  async open(id: string): Promise<void> {
    if (this.draftsReady) {
      try { await this.draftsReady; }
      catch (error) { this.error = (error as Error).message; this.openingId = ''; return; }
    }
    if (this.loading) return;
    this.openingId = id;
    this.selected = undefined; this.draft = undefined; this.editing = false;
    this.resetEditorUiState();
    if (id.startsWith(LOCAL_NOTE_PREFIX)) {
      const local = await this.drafts.load(id);
      if (!local) { this.error = 'NOTE_DRAFT_NOT_FOUND'; this.openingId = ''; return; }
      this.selected = undefined; this.draft = local; this.remoteConflict = undefined;
      this.editing = true; this.history = []; this.snapshot = undefined; this.aiPreview = undefined;
      this.openingId = '';
      this.editorRevision++;
      return;
    }
    const generation = ++this.generation;
    this.loading = true; this.error = ''; this.remoteConflict = undefined;
    let local: XopcNoteDraft | undefined;
    try {
      local = await this.drafts.load(id);
      const note = await this.repository.detail(id);
      if (generation !== this.generation) return;
      this.selected = note;
      if (local && local.syncState !== 'clean') {
        this.draft = local;
        if (local.baseRevision !== (note.remoteVersion ?? 1)) {
          this.draft = this.copyDraft(local, { syncState: 'conflict' }); this.remoteConflict = note;
        }
      } else {
        this.draft = this.draftFromNote(note);
      }
      this.editing = false; this.history = []; this.snapshot = undefined; this.aiPreview = undefined;
      this.editorRevision++;
    } catch (error) {
      if (generation === this.generation) {
        this.error = (error as Error).message;
        if (local && local.syncState !== 'clean') {
          this.draft = local;
          this.editing = true;
          this.editorRevision++;
        }
      }
    }
    finally { if (generation === this.generation) { this.loading = false; this.openingId = ''; } }
  }

  async refreshSelected(): Promise<void> {
    const id = this.selected?.id;
    if (!id || this.editing) return;
    try {
      const note = await this.repository.detail(id);
      if (this.selected?.id !== id || this.editing) return;
      this.selected = note;
      if (this.draft?.noteId === id && this.draft.syncState === 'clean') this.draft = this.draftFromNote(note);
    } catch (_error) { /* Existing note view remains available when refresh is delayed. */ }
  }

  /** Ensures the active note exists on the Gateway before attaching a recording clip. */
  async ensureRemoteNote(): Promise<XopcNote | undefined> {
    if (this.selected) return this.selected;
    if (!this.draft) return undefined;
    const saved = await this.saveNow(true);
    return saved ? this.selected : undefined;
  }

  create(projectId: string = this.projectId): void {
    if (this.loading) return;
    const now = Date.now();
    const noteId = LOCAL_NOTE_PREFIX + this.crypto.uuid();
    this.selected = undefined;
    this.resetEditorUiState();
    this.history = []; this.snapshot = undefined; this.aiPreview = undefined;
    this.draft = {
      noteId, projectId, title: '', markdown: '', baseRevision: 0, localVersion: 1, updatedAt: now,
      syncState: 'dirty', mutationId: this.crypto.uuid()
    };
    this.remoteConflict = undefined; this.editing = true; this.error = '';
    this.editorRevision++;
  }

  updateTitle(value: string): void { this.updateDraft(value, this.draft?.markdown ?? ''); }
  updateMarkdown(value: string): void { this.updateDraft(this.draft?.title ?? '', value); }

  /** Toggles a checklist item directly in reading mode without opening the keyboard editor. */
  toggleTaskInReading(taskIndex: number, checked: boolean): void {
    const current = this.draft;
    const baseMarkdown = current ? current.markdown : (this.selected?.markdown ?? '');
    const nextMarkdown = toggleMarkdownTaskAtIndex(baseMarkdown, taskIndex, checked);
    if (nextMarkdown === baseMarkdown) return;
    if (this.selected) {
      this.selected = {
        id: this.selected.id,
        projectId: this.selected.projectId,
        title: this.selected.title,
        kind: this.selected.kind,
        status: this.selected.status,
        markdown: nextMarkdown,
        attachments: this.selected.attachments,
        createdAt: this.selected.createdAt,
        updatedAt: Date.now(),
        capturedVia: this.selected.capturedVia,
        tags: this.selected.tags,
        pinned: this.selected.pinned,
        localVersion: this.selected.localVersion,
        remoteVersion: this.selected.remoteVersion,
        groupId: this.selected.groupId,
        lastOpenedAt: this.selected.lastOpenedAt,
        taskMeta: this.selected.taskMeta,
      };
    }
    this.updateDraft(current?.title ?? (this.selected?.title ?? ''), nextMarkdown);
  }

  private updateDraft(title: string, markdown: string): void {
    const current = this.draft;
    if (!current || (current.title === title && current.markdown === markdown)) return;
    this.draft = this.copyDraft(current, { title, markdown, localVersion: current.localVersion + 1,
      updatedAt: Date.now(), syncState: current.syncState === 'conflict' ? 'conflict' : 'dirty' });
    void this.persistAndSchedule();
  }

  private async persistAndSchedule(): Promise<void> {
    const draft = this.draft;
    if (!draft) return;
    try { await this.drafts.save(draft); }
    catch (error) { this.error = (error as Error).message; return; }
    this.cancelSaveTimer();
    if (draft.syncState === 'conflict' || (draft.noteId.startsWith(LOCAL_NOTE_PREFIX) &&
      !draft.title.trim() && !draft.markdown.trim())) return;
    this.saveTimer = setTimeout((): void => { void this.saveNow(); }, AUTOSAVE_DELAY_MS);
  }

  async saveNow(allowEmpty: boolean = false): Promise<boolean> {
    this.cancelSaveTimer();
    const draft = this.draft;
    if (!draft || this.saving || draft.syncState === 'clean' || draft.syncState === 'conflict') return draft?.syncState === 'clean';
    if (!allowEmpty && draft.noteId.startsWith(LOCAL_NOTE_PREFIX) && !draft.title.trim() && !draft.markdown.trim()) return false;
    this.saving = true; this.error = '';
    this.draft = this.copyDraft(draft, { syncState: 'saving' });
    try {
      await this.drafts.save(this.draft);
      let note: XopcNote;
      if (draft.noteId.startsWith(LOCAL_NOTE_PREFIX)) {
        note = await this.repository.create(this.copyDraft(draft, { title: deriveNoteTitle(draft.title, draft.markdown) }));
      } else {
        const result = await this.repository.sync(this.copyDraft(draft, { title: deriveNoteTitle(draft.title, draft.markdown) }));
        if (result.conflict) {
          this.remoteConflict = result.note;
          this.draft = this.copyDraft(this.draft ?? draft, { syncState: 'conflict' });
          await this.drafts.save(this.draft);
          this.error = 'NOTE_REVISION_CONFLICT';
          return false;
        }
        note = result.note;
      }
      const wasLocal = draft.noteId.startsWith(LOCAL_NOTE_PREFIX);
      if (wasLocal) await this.drafts.remove(draft.noteId);
      const reconciliation: XopcNoteSaveReconciliation = reconcileNoteSave(draft, this.draft, note, this.crypto.uuid());
      this.selected = note; this.draft = reconciliation.draft; this.remoteConflict = undefined;
      this.replaceIndex(note);
      if (reconciliation.needsSync) {
        await this.persistAndSchedule();
        return true;
      }
      await this.drafts.save(reconciliation.draft);
      return true;
    } catch (error) {
      const current = this.draft;
      if (current) {
        const state: XopcNoteSyncState = this.isConflict(error) ? 'conflict' : 'offline';
        this.draft = this.copyDraft(current, { syncState: state });
        try { await this.drafts.save(this.draft); } catch (_storeError) {}
      }
      this.error = (error as Error).message;
      return false;
    } finally { this.saving = false; }
  }

  async closeEditor(): Promise<void> {
    const draft = this.draft;
    if (!this.saving && draft?.noteId.startsWith(LOCAL_NOTE_PREFIX) && !draft.title.trim() && !draft.markdown.trim()) {
      this.cancelSaveTimer();
      try {
        await this.drafts.remove(draft.noteId);
        this.draft = undefined;
        this.editing = false;
        this.resetEditorUiState();
      } catch (error) { this.error = (error as Error).message; }
      return;
    }
    if (await this.saveNow()) {
      this.editing = false;
      this.resetEditorUiState();
    }
  }

  async openConversation(): Promise<string> {
    if (!this.draft || this.saving || this.openingConversation) return '';
    if (!await this.saveNow()) return '';
    const note = this.selected;
    if (!note || this.draft?.syncState !== 'clean') {
      if (!this.error) this.error = 'NOTE_SYNC_REQUIRED';
      return '';
    }
    this.openingConversation = true; this.error = '';
    try { return (await this.repository.openConversation(note.id)).conversationId; }
    catch (error) { this.error = (error as Error).message; return ''; }
    finally { this.openingConversation = false; }
  }

  async resolveConflict(useLocal: boolean): Promise<void> {
    const draft = this.draft; const remote = this.remoteConflict;
    if (!draft || !remote) return;
    if (!useLocal) {
      const clean = this.draftFromNote(remote);
      await this.drafts.save(clean);
      this.selected = remote; this.draft = clean; this.remoteConflict = undefined; this.error = '';
      return;
    }
    this.draft = this.copyDraft(draft, { baseRevision: remote.remoteVersion ?? 1, syncState: 'dirty', updatedAt: Date.now() });
    this.remoteConflict = undefined;
    await this.drafts.save(this.draft);
    await this.saveNow();
  }

  async togglePin(): Promise<void> {
    const note = this.selected;
    if (!note || this.saving) return;
    await this.updateMetadata({ pinned: !note.pinned });
  }

  async setStatus(status: XopcNoteStatus): Promise<void> {
    const note = this.selected;
    if (!note || this.saving || note.status === status) return;
    await this.updateMetadata({ status });
  }

  async archive(): Promise<void> { await this.updateMetadata({ status: 'archived' }); }

  async updateTags(tags: string[]): Promise<void> {
    await this.updateMetadata({ tags: normalizeNoteTags(tags) });
  }

  /** Gathers existing tags from loaded and cached notes, ordered by frequency, excluding already-selected tags. */
  suggestedTags(exclude: string[] = []): string[] {
    const excluded = new Set<string>(exclude.map((tag: string): string => tag.trim().toLowerCase()).filter((tag: string): boolean => Boolean(tag)));
    const counts = new Map<string, number>();
    const canonical = new Map<string, string>();
    const seenNoteIds = new Set<string>();
    const collect = (entries: XopcNoteIndexEntry[]): void => {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (seenNoteIds.has(entry.id)) continue;
        seenNoteIds.add(entry.id);
        const tags = entry.tags ?? [];
        for (let t = 0; t < tags.length; t++) {
          const trimmed = tags[t].trim();
          if (!trimmed) continue;
          const key = trimmed.toLowerCase();
          if (excluded.has(key)) continue;
          counts.set(key, (counts.get(key) ?? 0) + 1);
          if (!canonical.has(key)) canonical.set(key, trimmed);
        }
      }
    };
    collect(this.items);
    const cached = this.repository.cachedList();
    if (cached?.items?.length) collect(cached.items);
    return Array.from(counts.keys())
      .sort((a: string, b: string): number => {
        const diff = (counts.get(b) ?? 0) - (counts.get(a) ?? 0);
        return diff !== 0 ? diff : a.localeCompare(b);
      })
      .slice(0, 16)
      .map((key: string): string => canonical.get(key) ?? key);
  }

  /** Inserts a voice recording timestamp reference into the active draft (at cursor block when editing, or appended in reading mode). */
  insertRecordingTimestamp(refText: string): void {
    const token = refText.trim();
    if (!token) return;
    const baseMarkdown = this.draft ? this.draft.markdown : (this.selected?.markdown ?? '');
    let nextMarkdown = '';
    if (this.editing && this.activeCursorBlockIndex >= 0) {
      const blocks = parseNoteDocument(baseMarkdown);
      const targetIndex = Math.min(this.activeCursorBlockIndex, Math.max(0, blocks.length - 1));
      const target = blocks[targetIndex];
      const textEditable = target && (target.kind === 'paragraph' || target.kind === 'heading'
        || target.kind === 'bullet' || target.kind === 'numbered' || target.kind === 'todo'
        || target.kind === 'quote' || target.kind === 'callout');
      if (textEditable) {
        const nextBlocks = blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
          if (idx !== targetIndex) return item;
          const copy = cloneNoteBlock(item);
          const sep = copy.text.length > 0 && !copy.text.endsWith(' ') && !copy.text.endsWith('\n') ? ' ' : '';
          copy.text = copy.text + sep + token + ' ';
          return copy;
        });
        nextMarkdown = serializeNoteDocument(nextBlocks);
      } else {
        const nextBlocks = blocks.slice(0, targetIndex + 1)
          .concat([createEmptyNoteBlock('paragraph', token + ' ')], blocks.slice(targetIndex + 1));
        nextMarkdown = serializeNoteDocument(nextBlocks);
      }
    } else {
      const trimmedBase = baseMarkdown.replace(/\s+$/, '');
      nextMarkdown = trimmedBase ? trimmedBase + '\n\n' + token : token;
    }

    if (this.selected) {
      this.selected = {
        id: this.selected.id,
        projectId: this.selected.projectId,
        title: this.selected.title,
        kind: this.selected.kind,
        status: this.selected.status,
        markdown: nextMarkdown,
        attachments: this.selected.attachments,
        createdAt: this.selected.createdAt,
        updatedAt: Date.now(),
        capturedVia: this.selected.capturedVia,
        tags: this.selected.tags,
        pinned: this.selected.pinned,
        localVersion: this.selected.localVersion,
        remoteVersion: this.selected.remoteVersion,
        groupId: this.selected.groupId,
        lastOpenedAt: this.selected.lastOpenedAt,
        taskMeta: this.selected.taskMeta,
      };
    }
    this.updateDraft(this.draft?.title ?? (this.selected?.title ?? ''), nextMarkdown);
    if (this.editing) this.editorRevision++;
  }

  async attach(context: common.Context, source: 'file' | 'photo' | 'camera'): Promise<void> {
    if (!this.draft || this.saving) return;
    try {
      const picked = source === 'file' ? await this.media.pickFile(context)
        : await this.media.pickPhoto(context, source === 'camera');
      if (!picked) return;
      await this.attachPayload(picked);
    } catch (error) { this.error = (error as Error).message; }
  }

  async attachPayload(payload: XopcChatAttachment, afterBlockIndex?: number): Promise<boolean> {
    if (!this.draft || this.saving) return false;
    const saved = await this.saveNow(true);
    const note = this.selected;
    if (!saved || !note) return false;
    this.saving = true; this.error = '';
    let insertedMarkdown = '';
    try {
      const attachment = await this.media.upload(note.id, payload, this.crypto.uuid());
      const escapedName = attachment.fileName.replace(/([\\\[\]])/g, '\\$1');
      const target = 'xopc-attachment://notes/' + encodeURIComponent(note.id) + '/' + encodeURIComponent(attachment.id);
      insertedMarkdown = attachment.type === 'image' ? '![' + escapedName + '](' + target + ')'
        : '[' + escapedName + '](' + target + ')';
      const existing = note.attachments ?? [];
      if (!existing.some((item): boolean => item.id === attachment.id)) {
        this.selected = {
          id: note.id, projectId: note.projectId, title: note.title, kind: note.kind, status: note.status,
          markdown: note.markdown, attachments: existing.concat([attachment]),
          createdAt: note.createdAt, updatedAt: note.updatedAt, capturedVia: note.capturedVia,
          tags: note.tags, pinned: note.pinned, localVersion: note.localVersion, remoteVersion: note.remoteVersion,
          groupId: note.groupId, lastOpenedAt: note.lastOpenedAt, taskMeta: note.taskMeta,
        };
      }
    } catch (error) { this.error = (error as Error).message; }
    finally { this.saving = false; }
    if (!insertedMarkdown) return false;
    const current = this.draft?.markdown ?? '';
    const targetBlock = afterBlockIndex !== undefined ? afterBlockIndex : this.activeCursorBlockIndex;
    this.updateMarkdown(insertAttachmentMarkdownAtBlock(current, insertedMarkdown, targetBlock));
    this.editorRevision++;
    return this.saveNow();
  }

  async remove(): Promise<void> {
    const note = this.selected;
    if (!note || this.saving) return;
    this.saving = true; this.error = '';
    try {
      await this.repository.remove(note, this.crypto.uuid());
      await this.drafts.remove(note.id);
      this.items = this.items.filter((item: XopcNoteIndexEntry): boolean => item.id !== note.id);
      this.selected = undefined; this.draft = undefined; this.editing = false;
    } catch (error) { this.error = (error as Error).message; }
    finally { this.saving = false; }
  }

  toggleSelection(id: string): void {
    this.selecting = true;
    this.selectedIds = this.selectedIds.includes(id) ? this.selectedIds.filter((value: string): boolean => value !== id)
      : this.selectedIds.concat([id]);
    if (!this.selectedIds.length) this.selecting = false;
  }

  clearSelection(): void { this.selecting = false; this.selectedIds = []; }

  async quickAction(id: string, action: 'pin' | 'unpin' | 'archive' | 'unarchive' | 'delete'): Promise<void> {
    if (this.saving || !id || id.startsWith(LOCAL_NOTE_PREFIX)) return;
    this.saving = true; this.error = '';
    try {
      const note = await this.repository.detail(id);
      if (action === 'delete') {
        await this.repository.remove(note, this.crypto.uuid());
        await this.drafts.remove(id);
        this.items = this.items.filter((item: XopcNoteIndexEntry): boolean => item.id !== id);
        if (this.selected?.id === id) {
          this.selected = undefined; this.draft = undefined; this.editing = false;
          this.resetEditorUiState();
        }
      } else if (action === 'archive' || action === 'unarchive') {
        const nextStatus: XopcNoteStatus = action === 'archive' ? 'archived' : 'inbox';
        const updated = await this.repository.updateMetadata(note, { status: nextStatus });
        if (this.selected?.id === id) this.selected = updated;
        if (this.status && this.status !== nextStatus) {
          this.items = this.items.filter((item: XopcNoteIndexEntry): boolean => item.id !== id);
        } else {
          this.replaceIndex(updated);
        }
      } else {
        const updated = await this.repository.updateMetadata(note, { pinned: action === 'pin' });
        if (this.selected?.id === id) this.selected = updated;
        this.replaceIndex(updated);
      }
    } catch (error) { this.error = (error as Error).message; }
    finally { this.saving = false; }
    if (!this.error && action !== 'delete') void this.list(false, false, true);
  }

  async batch(action: 'pin' | 'unpin' | 'archive' | 'delete'): Promise<void> {
    if (this.saving || !this.selectedIds.length) return;
    this.saving = true; this.error = '';
    const targets = this.selectedIds;
    try {
      for (const id of targets) {
        if (id.startsWith(LOCAL_NOTE_PREFIX)) {
          if (action === 'delete') await this.drafts.remove(id);
          continue;
        }
        const note = await this.repository.detail(id);
        if (action === 'delete') await this.repository.remove(note, this.crypto.uuid());
        else if (action === 'archive') await this.repository.updateMetadata(note, { status: 'archived' });
        else if (action === 'unpin') await this.repository.updateMetadata(note, { pinned: false });
        else await this.repository.updateMetadata(note, { pinned: true });
        await this.drafts.remove(id);
      }
      this.clearSelection();
      await this.list();
    } catch (error) { this.error = (error as Error).message; }
    finally { this.saving = false; }
  }

  private async updateMetadata(patch: XopcNoteMetadataPatch): Promise<void> {
    const note = this.selected;
    if (!note || this.saving) return;
    this.saving = true; this.error = '';
    try {
      const updated = await this.repository.updateMetadata(note, patch);
      this.selected = updated;
      const draft = this.draft;
      if (draft) { this.draft = this.copyDraft(draft, { baseRevision: updated.remoteVersion ?? 1 }); await this.drafts.save(this.draft); }
      this.replaceIndex(updated);
    } catch (error) { this.error = (error as Error).message; }
    finally { this.saving = false; }
  }

  async loadHistory(): Promise<void> {
    const note = this.selected;
    if (!note) return;
    this.loading = true; this.error = '';
    try { this.history = (await this.repository.history(note.id)).entries; this.showingHistory = true; }
    catch (error) { this.error = (error as Error).message; }
    finally { this.loading = false; }
  }

  async loadSnapshot(timestamp: number): Promise<void> {
    const note = this.selected;
    if (!note) return;
    this.loading = true; this.error = '';
    try { this.snapshot = await this.repository.snapshot(note.id, timestamp); }
    catch (error) { this.error = (error as Error).message; }
    finally { this.loading = false; }
  }

  restoreSnapshotToDraft(): void {
    const snapshot = this.snapshot; const draft = this.draft;
    if (!snapshot || !draft) return;
    this.updateDraft(snapshot.title ?? draft.title, snapshot.markdown);
    this.editorRevision++;
    this.snapshot = undefined; this.showingHistory = false; this.editing = true;
  }

  async previewAi(instruction: string): Promise<void> {
    const note = this.selected; const draft = this.draft;
    if (!note || !draft || !instruction.trim()) return;
    this.loading = true; this.error = '';
    try { this.aiPreview = await this.repository.previewAiEdit(note, instruction, draft.markdown, this.selectedText); }
    catch (error) { this.error = (error as Error).message; }
    finally { this.loading = false; }
  }

  async applyAiPreview(mode: XopcNoteAiApplyMode = 'replace'): Promise<boolean> {
    const preview = this.aiPreview; const draft = this.draft;
    if (!preview || !draft || this.saving) return false;
    let title = draft.title;
    let tags: string[] | undefined = undefined;
    let status: XopcNoteStatus | undefined = undefined;
    preview.patch.operations.forEach((operation): void => {
      if (operation.type !== 'updateMetadata') return;
      if (operation.title !== undefined) title = operation.title;
      if (operation.tags !== undefined) tags = operation.tags;
      if (operation.status !== undefined) status = operation.status;
    });
    const generatedMarkdown = this.repository.applyAiEdit(draft.markdown, preview);

    if (mode === 'new_note') {
      this.saving = true; this.error = '';
      try {
        const newTitle = title && title !== draft.title
          ? title
          : (draft.title.trim() ? draft.title.trim() + ' (AI)' : deriveNoteTitle('', generatedMarkdown));
        const newDraft: XopcNoteDraft = {
          noteId: LOCAL_NOTE_PREFIX + this.crypto.uuid(),
          projectId: draft.projectId ?? this.projectId,
          title: newTitle,
          markdown: generatedMarkdown,
          baseRevision: 0,
          localVersion: 1,
          updatedAt: Date.now(),
          syncState: 'saving',
          mutationId: this.crypto.uuid(),
        };
        const created = await this.repository.create(newDraft);
        const cleanDraft = this.draftFromNote(created);
        await this.drafts.save(cleanDraft);
        this.selected = created;
        this.draft = cleanDraft;
        this.remoteConflict = undefined;
        this.replaceIndex(created);
        this.aiPreview = undefined;
        this.showingAi = false;
        this.history = [];
        this.snapshot = undefined;
        this.editing = false;
        this.resetEditorUiState();
        this.editorRevision++;
        return true;
      } catch (error) {
        this.error = (error as Error).message;
        return false;
      } finally {
        this.saving = false;
      }
    }

    if (mode === 'append') {
      const addition = extractAiAppendContent(draft.markdown, generatedMarkdown, preview.patch.operations);
      const combined = combineAiAppendMarkdown(draft.markdown, addition);
      this.updateDraft(draft.title, combined);
      this.editorRevision++;
      this.aiPreview = undefined; this.showingAi = false; this.editing = true;
      await this.saveNow();
      return true;
    }

    this.updateDraft(title, generatedMarkdown);
    this.editorRevision++;
    this.aiPreview = undefined; this.showingAi = false; this.editing = true;
    await this.saveNow();
    if (tags !== undefined || status !== undefined) await this.updateMetadata({ tags, status });
    return true;
  }

  aiPreviewMarkdown(): string {
    const preview = this.aiPreview;
    return preview ? this.repository.applyAiEdit(this.draft?.markdown ?? '', preview) : '';
  }

  aiOriginalMarkdown(): string { return this.draft?.markdown ?? ''; }

  discardAiPreview(): void { this.aiPreview = undefined; }

  private async flushPending(excludedId: string = ''): Promise<void> {
    const pending = await this.drafts.pending();
    for (const draft of pending) {
      if (draft.noteId === excludedId || draft.syncState === 'conflict') continue;
      try {
        if (draft.noteId.startsWith(LOCAL_NOTE_PREFIX)) {
          const note = await this.repository.create(draft);
          await this.drafts.remove(draft.noteId); await this.drafts.save(this.draftFromNote(note));
          this.items = this.items.filter((item: XopcNoteIndexEntry): boolean => item.id !== draft.noteId);
          this.replaceIndex(note);
        } else {
          const result = await this.repository.sync(draft);
          if (result.conflict) await this.drafts.save(this.copyDraft(draft, { syncState: 'conflict' }));
          else { await this.drafts.save(this.draftFromNote(result.note)); this.replaceIndex(result.note); }
        }
      } catch (_error) { return; }
    }
  }

  private draftFromNote(note: XopcNote): XopcNoteDraft {
    return {
      noteId: note.id, title: note.title ?? '', markdown: note.markdown,
      projectId: note.projectId,
      baseRevision: note.remoteVersion ?? 1, localVersion: note.localVersion ?? 1,
      updatedAt: note.updatedAt, syncState: 'clean', mutationId: this.crypto.uuid()
    };
  }

  private copyDraft(draft: XopcNoteDraft, change: XopcNoteDraftChange): XopcNoteDraft {
    return {
      noteId: change.noteId !== undefined ? change.noteId : draft.noteId,
      projectId: draft.projectId,
      title: change.title !== undefined ? change.title : draft.title,
      markdown: change.markdown !== undefined ? change.markdown : draft.markdown,
      baseRevision: change.baseRevision !== undefined ? change.baseRevision : draft.baseRevision,
      localVersion: change.localVersion !== undefined ? change.localVersion : draft.localVersion,
      updatedAt: change.updatedAt !== undefined ? change.updatedAt : draft.updatedAt,
      syncState: change.syncState !== undefined ? change.syncState : draft.syncState,
      mutationId: change.mutationId !== undefined ? change.mutationId : draft.mutationId
    };
  }

  private replaceIndex(note: XopcNote): void {
    const entry: XopcNoteIndexEntry = {
      id: note.id, title: note.title, kind: note.kind, status: note.status, createdAt: note.createdAt,
      projectId: note.projectId,
      updatedAt: note.updatedAt, pinned: note.pinned, tags: note.tags,
      snippet: note.markdown.replace(/==(?:\{(?:amber|mint|blue|purple|coral)\})?([^\n=]+?)==/g, '$1').replace(/[#*_`>\-\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120),
      groupId: note.groupId, lastOpenedAt: note.lastOpenedAt, taskDone: note.taskMeta?.done, taskDueAt: note.taskMeta?.dueAt
    };
    this.items = [entry].concat(this.items.filter((item: XopcNoteIndexEntry): boolean => item.id !== note.id));
  }

  private async mergePendingDrafts(remoteItems: XopcNoteIndexEntry[], search: string, status: XopcNoteStatus | ''): Promise<XopcNoteIndexEntry[]> {
    const pending = await this.drafts.pending();
    const localEntries = pending.filter((draft: XopcNoteDraft): boolean => draft.noteId.startsWith(LOCAL_NOTE_PREFIX))
      .filter((draft: XopcNoteDraft): boolean => !this.projectId || draft.projectId === this.projectId)
      .filter((draft: XopcNoteDraft): boolean => !search.trim()
        || (draft.title + '\n' + draft.markdown).toLowerCase().includes(search.trim().toLowerCase()))
      .filter((_draft: XopcNoteDraft): boolean => !status || status === 'inbox')
      .map((draft: XopcNoteDraft): XopcNoteIndexEntry => ({
        id: draft.noteId,
        title: deriveNoteTitle(draft.title, draft.markdown),
        kind: 'thought',
        status: 'inbox',
        createdAt: draft.updatedAt,
        updatedAt: draft.updatedAt,
        snippet: draft.markdown.replace(/==(?:\{(?:amber|mint|blue|purple|coral)\})?([^\n=]+?)==/g, '$1').replace(/[#*_`>\-\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)
      }));
    return localEntries.concat(remoteItems.filter((item: XopcNoteIndexEntry): boolean =>
      !localEntries.some((local: XopcNoteIndexEntry): boolean => local.id === item.id)));
  }

  private resetEditorUiState(): void {
    this.initialFocusBlock = -1;
    this.activeCursorBlockIndex = -1;
    this.selectedText = '';
    this.canUndo = false;
    this.canRedo = false;
    this.showingHistory = false;
    this.showingAi = false;
  }

  private isConflict(error: Error): boolean { return error.message.includes('409') || error.message.includes('CONFLICT'); }
  private cancelSaveTimer(): void { if (this.saveTimer >= 0) clearTimeout(this.saveTimer); this.saveTimer = -1; }
}

interface XopcNoteDraftChange {
  noteId?: string;
  title?: string;
  markdown?: string;
  baseRevision?: number;
  localVersion?: number;
  updatedAt?: number;
  syncState?: XopcNoteSyncState;
  mutationId?: string;
}
