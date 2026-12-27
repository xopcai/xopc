import {
  XopcMemoryConsolidationResult,
  XopcMemoryDocResponse,
  XopcMemoryParsedDoc,
  XopcMemoryPatchPayload,
  XopcMemoryPatchResponse,
  XopcMemoryQuickCorrectResponse,
  XopcMemoryRawSaveResponse,
  XopcMemoryReceipt,
  XopcMemoryRevision,
  XopcMemoryRevisionsResponse,
  XopcMemorySearchHit,
  XopcMemorySearchResponse,
  XopcMemorySettings,
  XopcMemorySettingsContainer,
  XopcMemoryTreeResponse
} from '../model/userUnderstanding';
import { XopcEvent } from '../model/realtime';
import { gatewaySession } from '../service/gatewaySession';
import { realtimeClient } from '../service/realtimeClient';

@ObservedV2
export class XopcUserUnderstandingViewModel {
  @Trace tree?: XopcMemoryTreeResponse;
  @Trace profileDoc?: XopcMemoryParsedDoc;
  @Trace openedDoc?: XopcMemoryParsedDoc;
  @Trace openingDocId: string = '';
  @Trace failedDocId: string = '';
  @Trace docError: string = '';
  @Trace revisions: XopcMemoryRevision[] = [];
  @Trace revisionsLoaded: boolean = false;
  @Trace revisionsError: string = '';
  @Trace searchHits: XopcMemorySearchHit[] = [];
  @Trace searchError: string = '';
  @Trace query: string = '';
  @Trace searching: boolean = false;
  @Trace settings: XopcMemorySettings = {
    memoryEnabled: true,
    showMemoryReferences: true,
    sensitiveWritePolicy: 'confirm',
  };
  @Trace settingsLoaded: boolean = false;
  @Trace settingsError: string = '';
  @Trace loading: boolean = true;
  @Trace saving: boolean = false;
  @Trace consolidating: boolean = false;
  @Trace error: string = '';
  @Trace noticeText: string = '';
  @Trace noticeKind: string = '';
  @Trace noticeRevertId: string = '';

  rawEditing: boolean = false;
  private generation: number = 0;
  private searchRevision: number = 0;
  private searchTimer: number = -1;
  private unsubscribeEvents?: () => void;

  constructor() {
    this.unsubscribeEvents = realtimeClient.addEventListener((event: XopcEvent): void => {
      if (event.topic !== 'gateway' || event.event !== 'memory.changed') return;
      if (this.rawEditing || this.saving || this.consolidating) return;
      void this.refreshSilently();
    });
  }

  dispose(): void {
    this.generation++;
    this.searchRevision++;
    clearTimeout(this.searchTimer);
    if (this.unsubscribeEvents) {
      this.unsubscribeEvents();
      this.unsubscribeEvents = undefined;
    }
  }

  clearNotice(): void {
    this.noticeText = '';
    this.noticeKind = '';
    this.noticeRevertId = '';
  }

  private async refreshSilently(): Promise<void> {
    await this.refreshAll(true);
    const activeDocId = this.openedDoc?.docId;
    if (activeDocId && activeDocId !== 'profile' && !this.rawEditing) {
      try {
        const text = await gatewaySession.request('/api/memory/docs/' + encodeURIComponent(activeDocId));
        const resp = JSON.parse(text) as XopcMemoryDocResponse;
        if (this.openedDoc?.docId === activeDocId && !this.rawEditing) {
          this.openedDoc = resp.doc;
        }
      } catch (_err) {
        // Non-fatal background refresh
      }
    }
  }

  async refreshAll(silent: boolean = false): Promise<void> {
    const generation = ++this.generation;
    if (!silent) {
      this.loading = true;
      this.error = '';
    }
    try {
      const corePromise = Promise.all([
        gatewaySession.request('/api/memory/tree'),
        gatewaySession.request('/api/memory/docs/profile'),
      ]);
      const revPromise = gatewaySession.request('/api/memory/revisions?limit=40')
        .then((text: string): XopcMemoryRevisionsResponse => JSON.parse(text) as XopcMemoryRevisionsResponse)
        .catch((err: Error): Error => err);
      const settingsPromise = gatewaySession.request('/api/memory/settings')
        .then((text: string): XopcMemorySettingsContainer => JSON.parse(text) as XopcMemorySettingsContainer)
        .catch((err: Error): Error => err);

      const coreTexts = await corePromise;
      if (generation !== this.generation) return;
      this.tree = JSON.parse(coreTexts[0]) as XopcMemoryTreeResponse;
      const profileResp = JSON.parse(coreTexts[1]) as XopcMemoryDocResponse;
      this.profileDoc = profileResp.doc;
      this.error = '';

      const revResult = await revPromise;
      if (generation === this.generation) {
        if (revResult instanceof Error) {
          this.revisionsError = revResult.message;
        } else {
          this.revisions = Array.isArray(revResult.revisions) ? revResult.revisions : [];
          this.revisionsLoaded = true;
          this.revisionsError = '';
        }
      }

      const settingsResult = await settingsPromise;
      if (generation === this.generation) {
        if (settingsResult instanceof Error) {
          this.settingsError = settingsResult.message;
        } else if (settingsResult.settings) {
          this.settings = {
            memoryEnabled: settingsResult.settings.memoryEnabled ?? true,
            showMemoryReferences: settingsResult.settings.showMemoryReferences ?? true,
            sensitiveWritePolicy: settingsResult.settings.sensitiveWritePolicy ?? 'confirm',
          };
          this.settingsLoaded = true;
          this.settingsError = '';
        } else {
          this.settingsLoaded = true;
          this.settingsError = '';
        }
      }
    } catch (error) {
      if (generation === this.generation && !silent) this.error = (error as Error).message;
    } finally {
      if (generation === this.generation && !silent) this.loading = false;
    }
  }

  async openDoc(docId: string): Promise<void> {
    if (docId === 'profile') {
      this.openedDoc = undefined;
      this.openingDocId = '';
      this.failedDocId = '';
      this.docError = '';
      return;
    }
    const generation = this.generation;
    this.openingDocId = docId;
    this.failedDocId = '';
    this.docError = '';
    this.openedDoc = undefined;
    try {
      const text = await gatewaySession.request('/api/memory/docs/' + encodeURIComponent(docId));
      const resp = JSON.parse(text) as XopcMemoryDocResponse;
      if (generation !== this.generation || this.openingDocId !== docId) return;
      this.openedDoc = resp.doc;
    } catch (error) {
      if (generation === this.generation && this.openingDocId === docId) {
        this.failedDocId = docId;
        this.docError = (error as Error).message;
      }
    } finally {
      if (generation === this.generation && this.openingDocId === docId) this.openingDocId = '';
    }
  }

  closeDoc(): void {
    this.openedDoc = undefined;
    this.openingDocId = '';
    this.failedDocId = '';
    this.docError = '';
    this.rawEditing = false;
  }

  search(query: string): void {
    this.query = query;
    this.searchRevision++;
    clearTimeout(this.searchTimer);
    const trimmed = query.trim();
    if (!trimmed) {
      this.searchHits = [];
      this.searchError = '';
      this.searching = false;
      return;
    }
    const rev = this.searchRevision;
    this.searching = true;
    this.searchError = '';
    this.searchTimer = setTimeout((): void => {
      void this.runSearch(trimmed, rev);
    }, 260);
  }

  private async runSearch(trimmed: string, rev: number): Promise<void> {
    try {
      const text = await gatewaySession.request('/api/memory/search?q=' + encodeURIComponent(trimmed) + '&limit=20');
      const resp = JSON.parse(text) as XopcMemorySearchResponse;
      if (rev !== this.searchRevision) return;
      this.searchHits = Array.isArray(resp.hits) ? resp.hits : [];
      this.searchError = '';
    } catch (error) {
      if (rev === this.searchRevision) {
        this.searchHits = [];
        this.searchError = (error as Error).message;
      }
    } finally {
      if (rev === this.searchRevision) this.searching = false;
    }
  }

  async quickCorrect(text: string): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed || this.saving) return false;
    this.saving = true;
    this.error = '';
    try {
      const respText = await gatewaySession.request('/api/memory/quick-correct', 'POST', JSON.stringify({ 'instruction': trimmed }));
      const resp = JSON.parse(respText) as XopcMemoryQuickCorrectResponse;
      this.profileDoc = resp.doc;
      const first: XopcMemoryReceipt | undefined = resp.receipts && resp.receipts.length > 0 ? resp.receipts[0] : undefined;
      this.noticeText = first?.summary ?? '';
      this.noticeKind = 'updated';
      this.noticeRevertId = first?.revisionId ?? '';
      await this.refreshAll();
      return true;
    } catch (error) {
      this.error = (error as Error).message;
      return false;
    } finally {
      this.saving = false;
    }
  }

  async createDoc(kind: string, title: string, summary: string): Promise<XopcMemoryParsedDoc | undefined> {
    const cleanTitle = title.trim();
    if (!cleanTitle || this.saving) return undefined;
    this.saving = true;
    this.error = '';
    try {
      const payload: Record<string, string> = { 'kind': kind, 'title': cleanTitle };
      if (summary.trim()) payload['summary'] = summary.trim();
      const respText = await gatewaySession.request('/api/memory/docs', 'POST', JSON.stringify(payload));
      const resp = JSON.parse(respText) as XopcMemoryDocResponse;
      await this.refreshAll();
      this.openedDoc = resp.doc;
      return resp.doc;
    } catch (error) {
      this.error = (error as Error).message;
      return undefined;
    } finally {
      this.saving = false;
    }
  }

  async patchDoc(docId: string, patch: XopcMemoryPatchPayload): Promise<boolean> {
    if (this.saving) return false;
    this.saving = true;
    this.error = '';
    try {
      const respText = await gatewaySession.request(
        '/api/memory/docs/' + encodeURIComponent(docId) + '/patch',
        'POST',
        JSON.stringify(patch),
      );
      const resp = JSON.parse(respText) as XopcMemoryPatchResponse;
      if (docId === 'profile') this.profileDoc = resp.doc;
      else if (this.openedDoc?.docId === docId) this.openedDoc = resp.doc;
      this.noticeText = resp.receipt?.summary ?? '';
      this.noticeKind = 'updated';
      this.noticeRevertId = resp.receipt?.revisionId ?? '';
      await this.refreshAll();
      return true;
    } catch (error) {
      this.error = (error as Error).message;
      return false;
    } finally {
      this.saving = false;
    }
  }

  async saveRaw(docId: string, rawMarkdown: string): Promise<boolean> {
    if (this.saving) return false;
    this.saving = true;
    this.error = '';
    try {
      const respText = await gatewaySession.request(
        '/api/memory/docs/' + encodeURIComponent(docId) + '/raw',
        'PUT',
        JSON.stringify({ 'rawMarkdown': rawMarkdown }),
      );
      const resp = JSON.parse(respText) as XopcMemoryRawSaveResponse;
      if (docId === 'profile') this.profileDoc = resp.doc;
      else if (this.openedDoc?.docId === docId) this.openedDoc = resp.doc;
      this.noticeText = '';
      this.noticeKind = 'saved_raw';
      this.noticeRevertId = resp.revision?.revisionId ?? '';
      await this.refreshAll();
      return true;
    } catch (error) {
      this.error = (error as Error).message;
      return false;
    } finally {
      this.saving = false;
    }
  }

  async deleteDoc(docId: string): Promise<boolean> {
    if (this.saving || docId === 'profile') return false;
    this.saving = true;
    this.error = '';
    try {
      await gatewaySession.request('/api/memory/docs/' + encodeURIComponent(docId), 'DELETE');
      if (this.openedDoc?.docId === docId) this.openedDoc = undefined;
      this.noticeText = '';
      this.noticeKind = 'deleted_doc';
      this.noticeRevertId = '';
      await this.refreshAll();
      return true;
    } catch (error) {
      this.error = (error as Error).message;
      return false;
    } finally {
      this.saving = false;
    }
  }

  async revertRevision(revisionId: string): Promise<boolean> {
    if (!revisionId || this.saving) return false;
    this.saving = true;
    this.error = '';
    try {
      await gatewaySession.request('/api/memory/revisions/' + encodeURIComponent(revisionId) + '/revert', 'POST');
      this.noticeText = '';
      this.noticeKind = 'reverted';
      this.noticeRevertId = '';
      await this.refreshAll();
      return true;
    } catch (error) {
      this.error = (error as Error).message;
      return false;
    } finally {
      this.saving = false;
    }
  }

  async consolidate(): Promise<void> {
    if (this.consolidating) return;
    this.consolidating = true;
    this.error = '';
    try {
      const respText = await gatewaySession.request('/api/memory/consolidate', 'POST');
      const result = JSON.parse(respText) as XopcMemoryConsolidationResult;
      this.noticeText = result.summary || '';
      this.noticeKind = 'consolidated';
      this.noticeRevertId = '';
      await this.refreshAll();
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.consolidating = false;
    }
  }

  async updateSettings(next: XopcMemorySettings): Promise<void> {
    const previous: XopcMemorySettings = {
      memoryEnabled: this.settings.memoryEnabled,
      showMemoryReferences: this.settings.showMemoryReferences,
      sensitiveWritePolicy: this.settings.sensitiveWritePolicy,
    };
    this.settings = next;
    try {
      await gatewaySession.request('/api/memory/settings', 'PATCH', JSON.stringify(next));
    } catch (error) {
      this.settings = previous;
      this.error = (error as Error).message;
    }
  }
}
