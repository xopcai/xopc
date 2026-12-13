import type { SpaceRecord, SpaceRecordReviewResponse } from '@xopcai/gateway-contract';
import type { ExtensionClient } from '../types.js';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function summarizeRecord(record: SpaceRecord): { title: string; detail: string; sourceUrl?: string } {
  const titleCandidate =
    record.data.title ?? record.data.name ?? record.data.merchant ?? record.sourceOrigin?.title ?? record.recordId;
  const detailCandidate =
    record.sourceOrigin?.excerpt ?? record.data.note ?? record.data.summary ?? '';
  return {
    title: String(titleCandidate).slice(0, 120),
    detail: String(detailCandidate).slice(0, 180),
    sourceUrl: record.sourceOrigin?.url,
  };
}

export interface InboxBannerElementOptions {
  tagName?: string;
}

/**
 * Registers `<xopc-inbox-banner>` custom element bound to `client.records` pending items.
 * Zero external dependencies; honors host CSS custom properties and 44px mobile touch targets.
 */
export function registerInboxBannerElement(
  client: ExtensionClient,
  options?: InboxBannerElementOptions,
): void {
  const tagName = options?.tagName ?? 'xopc-inbox-banner';
  if (typeof customElements === 'undefined' || customElements.get(tagName)) return;

  class XopcInboxBannerElement extends HTMLElement {
    private pending: SpaceRecord[] = [];
    private expanded = false;
    private promotionHint: SpaceRecordReviewResponse['autonomyPromotion'] | null = null;
    private unsubChange: (() => void) | null = null;

    static get observedAttributes(): string[] {
      return ['collection'];
    }

    get collection(): string {
      return this.getAttribute('collection')?.trim() ?? '';
    }

    connectedCallback(): void {
      this.bindCollection();
      void this.refresh();
    }

    disconnectedCallback(): void {
      this.unsubChange?.();
      this.unsubChange = null;
    }

    attributeChangedCallback(): void {
      this.bindCollection();
      void this.refresh();
    }

    private bindCollection(): void {
      this.unsubChange?.();
      this.unsubChange = null;
      const col = this.collection;
      if (!col) return;
      this.unsubChange = client.records.onChange(col, () => {
        void this.refresh();
      });
    }

    async refresh(): Promise<void> {
      const col = this.collection;
      if (!col) return;
      try {
        const res = await client.records.list(col, { reviewState: 'pending', limit: 50 });
        this.pending = res.records;
        this.render();
      } catch {
        // Keep last rendered state when offline or unavailable.
      }
    }

    private async handleDecision(recordId: string, decision: 'accept' | 'dismiss'): Promise<void> {
      const col = this.collection;
      if (!col) return;
      const res = await client.records.review(col, recordId, { decision });
      if (res.autonomyPromotion) {
        this.promotionHint = res.autonomyPromotion;
      }
      await this.refresh();
      this.dispatchEvent(new CustomEvent('xopc-inbox-updated', { detail: { collection: col, pendingCount: res.pendingInboxCount }, bubbles: true }));
    }

    private async handleAcceptAll(): Promise<void> {
      const col = this.collection;
      if (!col || !this.pending.length) return;
      for (const item of [...this.pending]) {
        const res = await client.records.review(col, item.recordId, { decision: 'accept' });
        if (res.autonomyPromotion) this.promotionHint = res.autonomyPromotion;
      }
      await this.refresh();
      this.dispatchEvent(new CustomEvent('xopc-inbox-updated', { detail: { collection: col, pendingCount: 0 }, bubbles: true }));
    }

    private render(): void {
      if (this.pending.length === 0 && !this.promotionHint) {
        this.innerHTML = '';
        return;
      }

      const itemsHtml = this.expanded
        ? this.pending
            .map((record) => {
              const info = summarizeRecord(record);
              return `
                <div style="display:flex;flex-direction:column;gap:6px;padding:10px 0;border-top:1px solid var(--xopc-border,rgba(148,163,184,0.24));">
                  <div style="font-size:14px;font-weight:600;">${escapeHtml(info.title)}</div>
                  ${info.detail ? `<div style="font-size:12px;opacity:0.78;">${escapeHtml(info.detail)}</div>` : ''}
                  ${info.sourceUrl ? `<div style="font-size:11px;opacity:0.65;word-break:break-all;">${escapeHtml(info.sourceUrl)}</div>` : ''}
                  <div style="display:flex;gap:8px;margin-top:4px;">
                    <button type="button" data-action="accept" data-id="${escapeHtml(record.recordId)}" style="min-height:44px;padding:0 14px;border:none;border-radius:10px;background:var(--xopc-accent,#2563eb);color:#fff;font-weight:500;cursor:pointer;">收入</button>
                    <button type="button" data-action="dismiss" data-id="${escapeHtml(record.recordId)}" style="min-height:44px;padding:0 14px;border:1px solid var(--xopc-border,rgba(148,163,184,0.35));border-radius:10px;background:transparent;color:inherit;cursor:pointer;">忽略</button>
                  </div>
                </div>
              `;
            })
            .join('')
        : '';

      const promoHtml = this.promotionHint
        ? `<div style="margin-top:8px;padding:10px;border-radius:10px;background:var(--xopc-accent-soft,rgba(37,99,235,0.1));font-size:12px;">
            <strong>${escapeHtml(this.promotionHint.title)}</strong>
            <div style="margin-top:4px;opacity:0.85;">${escapeHtml(this.promotionHint.summary)}</div>
          </div>`
        : '';

      this.innerHTML = `
        <section style="border:1px solid var(--xopc-border,rgba(148,163,184,0.28));border-radius:14px;padding:12px 14px;margin-bottom:12px;background:var(--xopc-surface-card,rgba(255,255,255,0.9));">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
            <button type="button" data-action="toggle" style="min-height:44px;border:none;background:transparent;color:inherit;text-align:left;font-size:14px;font-weight:600;cursor:pointer;padding:0;">
              待确认新发现 (${this.pending.length})
            </button>
            ${this.pending.length > 0 ? `<button type="button" data-action="accept-all" style="min-height:44px;padding:0 12px;border:none;border-radius:10px;background:var(--xopc-accent,#2563eb);color:#fff;font-size:13px;font-weight:500;cursor:pointer;">全部收入</button>` : ''}
          </div>
          ${itemsHtml}
          ${promoHtml}
        </section>
      `;

      this.querySelector('[data-action="toggle"]')?.addEventListener('click', () => {
        this.expanded = !this.expanded;
        this.render();
      });
      this.querySelector('[data-action="accept-all"]')?.addEventListener('click', () => {
        void this.handleAcceptAll();
      });
      for (const btn of this.querySelectorAll<HTMLButtonElement>('[data-action="accept"],[data-action="dismiss"]')) {
        btn.addEventListener('click', () => {
          const id = btn.dataset.id;
          const action = btn.dataset.action as 'accept' | 'dismiss';
          if (id) void this.handleDecision(id, action);
        });
      }
    }
  }

  customElements.define(tagName, XopcInboxBannerElement);
}
