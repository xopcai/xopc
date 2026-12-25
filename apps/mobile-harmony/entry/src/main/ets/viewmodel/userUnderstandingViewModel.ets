import {
  XopcMemoryConsolidationResult,
  XopcMemoryDocResponse,
  XopcMemoryParsedDoc,
  XopcMemoryPatchPayload,
  XopcMemoryPatchResponse,
  XopcMemoryQuickCorrectResponse,
  XopcMemoryReceipt,
  XopcMemoryRevision,
  XopcMemoryRevisionsResponse,
  XopcMemorySearchHit,
  XopcMemorySearchResponse,
  XopcMemorySettings,
  XopcMemorySettingsContainer,
  XopcMemoryTreeResponse
} from '../model/userUnderstanding';
import { gatewaySession } from '../service/gatewaySession';

@ObservedV2
export class XopcUserUnderstandingViewModel {
  @Trace tree?: XopcMemoryTreeResponse;
  @Trace profileDoc?: XopcMemoryParsedDoc;
  @Trace openedDoc?: XopcMemoryParsedDoc;
  @Trace openingDocId: string = '';
  @Trace revisions: XopcMemoryRevision[] = [];
  @Trace searchHits: XopcMemorySearchHit[] = [];
  @Trace query: string = '';
  @Trace searching: boolean = false;
  @Trace settings: XopcMemorySettings = {
    memoryEnabled: true,
    showMemoryReferences: true,
    sensitiveWritePolicy: 'confirm',
  };
  @Trace loading: boolean = true;
  @Trace saving: boolean = false;
  @Trace consolidating: boolean = false;
  @Trace error: string = '';
  @Trace noticeText: string = '';
  @Trace noticeRevertId: string = '';

  private generation: number = 0;
  private searchRevision: number = 0;
  private searchTimer: number = -1;

  dispose(): void {
    this.generation++;
    this.searchRevision++;
    clearTimeout(this.searchTimer);
  }

  clearNotice(): void {
    this.noticeText = '';
    this.noticeRevertId = '';
  }

  async refreshAll(): Promise<void> {
    const generation = ++this.generation;
    this.loading = true;
    this.error = '';
    try {
      const treeText = await gatewaySession.request('/api/memory/tree');
      const tree = JSON.parse(treeText) as XopcMemoryTreeResponse;
      if (generation !== this.generation) return;
      this.tree = tree;

      const profileText = await gatewaySession.request('/api/memory/docs/profile');
      const profileResp = JSON.parse(profileText) as XopcMemoryDocResponse;
      if (generation !== this.generation) return;
      this.profileDoc = profileResp.doc;

      try {
        const revText = await gatewaySession.request('/api/memory/revisions?limit=40');
        const revResp = JSON.parse(revText) as XopcMemoryRevisionsResponse;
        if (generation === this.generation && Array.isArray(revResp.revisions)) {
          this.revisions = revResp.revisions;
        }
      } catch (_err) {
        // Non-fatal
      }

      try {
        const settingsText = await gatewaySession.request('/api/user-model?view=about');
        const parsed = JSON.parse(settingsText) as XopcMemorySettingsContainer;
        if (generation === this.generation && parsed.settings) {
          this.settings = {
            memoryEnabled: parsed.settings.memoryEnabled ?? true,
            showMemoryReferences: parsed.settings.showMemoryReferences ?? true,
            sensitiveWritePolicy: parsed.settings.sensitiveWritePolicy ?? 'confirm',
          };
        }
      } catch (_err) {
        // Non-fatal
      }
    } catch (error) {
      if (generation === this.generation) this.error = (error as Error).message;
    } finally {
      if (generation === this.generation) this.loading = false;
    }
  }

  async openDoc(docId: string): Promise<void> {
    if (docId === 'profile') {
      this.openedDoc = undefined;
      this.openingDocId = '';
      return;
    }
    const generation = this.generation;
    this.openingDocId = docId;
    this.openedDoc = undefined;
    this.error = '';
    try {
      const text = await gatewaySession.request('/api/memory/docs/' + encodeURIComponent(docId));
      const resp = JSON.parse(text) as XopcMemoryDocResponse;
      if (generation !== this.generation || this.openingDocId !== docId) return;
      this.openedDoc = resp.doc;
    } catch (error) {
      if (generation === this.generation) this.error = (error as Error).message;
    } finally {
      if (generation === this.generation && this.openingDocId === docId) this.openingDocId = '';
    }
  }

  closeDoc(): void {
    this.openedDoc = undefined;
    this.openingDocId = '';
  }

  search(query: string): void {
    this.query = query;
    this.searchRevision++;
    clearTimeout(this.searchTimer);
    const trimmed = query.trim();
    if (!trimmed) {
      this.searchHits = [];
      this.searching = false;
      return;
    }
    const rev = this.searchRevision;
    this.searching = true;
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
    } catch (_err) {
      if (rev === this.searchRevision) this.searchHits = [];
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
      const respText = await gatewaySession.request('/api/memory/quick-correct', 'POST', JSON.stringify({ 'text': trimmed }));
      const resp = JSON.parse(respText) as XopcMemoryQuickCorrectResponse;
      this.profileDoc = resp.doc;
      const first: XopcMemoryReceipt | undefined = resp.receipts && resp.receipts.length > 0 ? resp.receipts[0] : undefined;
      this.noticeText = first?.summary ?? '已更新记忆';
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
      this.noticeText = resp.receipt?.summary ?? '已更新记忆';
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
      const resp = JSON.parse(respText) as XopcMemoryPatchResponse;
      if (docId === 'profile') this.profileDoc = resp.doc;
      else if (this.openedDoc?.docId === docId) this.openedDoc = resp.doc;
      this.noticeText = '已保存 Markdown 源码';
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

  async deleteDoc(docId: string): Promise<boolean> {
    if (this.saving || docId === 'profile') return false;
    this.saving = true;
    this.error = '';
    try {
      await gatewaySession.request('/api/memory/docs/' + encodeURIComponent(docId), 'DELETE');
      if (this.openedDoc?.docId === docId) this.openedDoc = undefined;
      this.noticeText = '已删除记忆本';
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
      this.noticeText = '已还原变更';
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
      this.noticeText = result.summary || '记忆整理已完成';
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
      await gatewaySession.request('/api/user-model/settings', 'PATCH', JSON.stringify(next));
    } catch (error) {
      this.settings = previous;
      this.error = (error as Error).message;
    }
  }
}
