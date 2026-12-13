import type { SpaceDecisionPack, SpaceRecord } from '@xopcai/gateway-contract';
import type { ExtensionClient } from '../types.js';
import { registerInboxBannerElement } from './inbox-banner.js';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function registerKpiStripElement(client: ExtensionClient): void {
  const tag = 'xopc-kpi-strip';
  if (typeof customElements === 'undefined' || customElements.get(tag)) return;

  class XopcKpiStrip extends HTMLElement {
    private unsub: (() => void) | null = null;
    static get observedAttributes(): string[] {
      return ['collection', 'metric-field', 'done-field', 'label'];
    }
    connectedCallback(): void {
      const col = this.getAttribute('collection')?.trim() ?? '';
      if (col) this.unsub = client.records.onChange(col, () => void this.refresh());
      void this.refresh();
    }
    disconnectedCallback(): void {
      this.unsub?.();
      this.unsub = null;
    }
    async refresh(): Promise<void> {
      const col = this.getAttribute('collection')?.trim() ?? '';
      if (!col) return;
      try {
        const res = await client.records.list(col, { reviewState: 'accepted', limit: 500 });
        const metricField = this.getAttribute('metric-field')?.trim();
        const doneField = this.getAttribute('done-field')?.trim();
        const label = this.getAttribute('label')?.trim() || col;
        const total = res.records.length;
        const doneCount = doneField ? res.records.filter((r) => r.data[doneField] === true).length : null;
        const sum = metricField
          ? res.records.reduce((acc, r) => acc + (typeof r.data[metricField] === 'number' ? (r.data[metricField] as number) : 0), 0)
          : null;
        const pending = res.pendingInboxCount ?? 0;

        this.innerHTML = `
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin-bottom:12px;">
            <div style="padding:12px;border-radius:12px;border:1px solid var(--xopc-border,rgba(148,163,184,0.28));background:var(--xopc-surface-card,rgba(255,255,255,0.9));">
              <div style="font-size:12px;opacity:0.7;">${esc(label)}</div>
              <div style="font-size:20px;font-weight:700;margin-top:2px;">${total}</div>
            </div>
            ${doneCount !== null ? `
              <div style="padding:12px;border-radius:12px;border:1px solid var(--xopc-border,rgba(148,163,184,0.28));background:var(--xopc-surface-card,rgba(255,255,255,0.9));">
                <div style="font-size:12px;opacity:0.7;">已完成</div>
                <div style="font-size:20px;font-weight:700;margin-top:2px;">${doneCount} / ${total}</div>
              </div>` : ''}
            ${sum !== null ? `
              <div style="padding:12px;border-radius:12px;border:1px solid var(--xopc-border,rgba(148,163,184,0.28));background:var(--xopc-surface-card,rgba(255,255,255,0.9));">
                <div style="font-size:12px;opacity:0.7;">合计 (${esc(metricField)})</div>
                <div style="font-size:20px;font-weight:700;margin-top:2px;">${Math.round(sum * 100) / 100}</div>
              </div>` : ''}
            ${pending > 0 ? `
              <div style="padding:12px;border-radius:12px;border:1px solid var(--xopc-accent,#2563eb);background:var(--xopc-accent-soft,rgba(37,99,235,0.08));">
                <div style="font-size:12px;opacity:0.8;">待确认收件箱</div>
                <div style="font-size:20px;font-weight:700;margin-top:2px;">${pending}</div>
              </div>` : ''}
          </div>
        `;
      } catch {
        // Ignore transient offline errors.
      }
    }
  }
  customElements.define(tag, XopcKpiStrip);
}

function registerDataTableElement(client: ExtensionClient): void {
  const tag = 'xopc-data-table';
  if (typeof customElements === 'undefined' || customElements.get(tag)) return;

  class XopcDataTable extends HTMLElement {
    private records: SpaceRecord[] = [];
    private query = '';
    private unsub: (() => void) | null = null;
    static get observedAttributes(): string[] {
      return ['collection', 'columns'];
    }
    connectedCallback(): void {
      const col = this.getAttribute('collection')?.trim() ?? '';
      if (col) this.unsub = client.records.onChange(col, () => void this.refresh());
      void this.refresh();
    }
    disconnectedCallback(): void {
      this.unsub?.();
      this.unsub = null;
    }
    async refresh(): Promise<void> {
      const col = this.getAttribute('collection')?.trim() ?? '';
      if (!col) return;
      try {
        const res = await client.records.list(col, { reviewState: 'accepted', limit: 200 });
        this.records = res.records;
        this.render();
      } catch {
        // Preserve existing rendered state.
      }
    }
    private render(): void {
      const col = this.getAttribute('collection')?.trim() ?? '';
      const columns = (this.getAttribute('columns') ?? 'title,status,date')
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      const q = this.query.trim().toLowerCase();
      const filtered = q
        ? this.records.filter((r) => JSON.stringify(r.data).toLowerCase().includes(q))
        : this.records;

      const rowsHtml = filtered.length === 0
        ? `<div style="padding:16px;text-align:center;font-size:13px;opacity:0.65;">暂无记录</div>`
        : filtered
            .map((rec) => {
              const primary = esc(rec.data[columns[0] ?? 'title'] ?? rec.recordId);
              const meta = columns
                .slice(1)
                .map((key) => (rec.data[key] !== undefined && rec.data[key] !== '' ? `${key}: ${esc(rec.data[key])}` : ''))
                .filter(Boolean)
                .join(' · ');
              return `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-bottom:1px solid var(--xopc-border,rgba(148,163,184,0.2));">
                  <div style="min-width:0;flex:1;">
                    <div style="font-size:14px;font-weight:500;word-break:break-word;">${primary}</div>
                    ${meta ? `<div style="font-size:12px;opacity:0.7;margin-top:2px;">${meta}</div>` : ''}
                  </div>
                  <button type="button" data-del="${esc(rec.recordId)}" style="min-height:44px;padding:0 12px;border:1px solid var(--xopc-border,rgba(148,163,184,0.35));border-radius:10px;background:transparent;color:inherit;font-size:12px;cursor:pointer;">删除</button>
                </div>
              `;
            })
            .join('');

      this.innerHTML = `
        <section style="border:1px solid var(--xopc-border,rgba(148,163,184,0.28));border-radius:14px;padding:12px 14px;background:var(--xopc-surface-card,rgba(255,255,255,0.9));">
          <input type="search" value="${esc(this.query)}" placeholder="搜索记录…" aria-label="搜索记录" style="width:100%;min-height:44px;padding:0 12px;border-radius:10px;border:1px solid var(--xopc-border,rgba(148,163,184,0.35));background:transparent;color:inherit;margin-bottom:8px;box-sizing:border-box;" />
          <div>${rowsHtml}</div>
        </section>
      `;

      const input = this.querySelector<HTMLInputElement>('input[type="search"]');
      input?.addEventListener('input', () => {
        this.query = input.value;
        this.render();
      });
      for (const btn of this.querySelectorAll<HTMLButtonElement>('[data-del]')) {
        btn.addEventListener('click', () => {
          const id = btn.dataset.del;
          if (!id || !col) return;
          void client.records.delete(col, id).then(() => this.refresh());
        });
      }
    }
  }
  customElements.define(tag, XopcDataTable);
}

function registerKanbanElement(client: ExtensionClient): void {
  const tag = 'xopc-kanban';
  if (typeof customElements === 'undefined' || customElements.get(tag)) return;

  class XopcKanban extends HTMLElement {
    private records: SpaceRecord[] = [];
    private unsub: (() => void) | null = null;
    static get observedAttributes(): string[] {
      return ['collection', 'group-by', 'lanes'];
    }
    connectedCallback(): void {
      const col = this.getAttribute('collection')?.trim() ?? '';
      if (col) this.unsub = client.records.onChange(col, () => void this.refresh());
      void this.refresh();
    }
    disconnectedCallback(): void {
      this.unsub?.();
      this.unsub = null;
    }
    async refresh(): Promise<void> {
      const col = this.getAttribute('collection')?.trim() ?? '';
      if (!col) return;
      try {
        const res = await client.records.list(col, { reviewState: 'accepted', limit: 200 });
        this.records = res.records;
        this.render();
      } catch {
        // Keep last state.
      }
    }
    private render(): void {
      const col = this.getAttribute('collection')?.trim() ?? '';
      const groupBy = this.getAttribute('group-by')?.trim() || 'status';
      const lanes = (this.getAttribute('lanes') ?? '待处理,进行中,已完成')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const lanesHtml = lanes
        .map((lane, laneIdx) => {
          const items = this.records.filter((r) => String(r.data[groupBy] ?? lanes[0]) === lane);
          const nextLane = lanes[(laneIdx + 1) % lanes.length];
          const cardsHtml = items
            .map((rec) => `
              <div style="padding:10px;border-radius:10px;border:1px solid var(--xopc-border,rgba(148,163,184,0.24));margin-top:8px;">
                <div style="font-size:14px;font-weight:500;">${esc(rec.data.title ?? rec.data.name ?? rec.recordId)}</div>
                <button type="button" data-move="${esc(rec.recordId)}" data-next="${esc(nextLane)}" style="margin-top:6px;min-height:44px;padding:0 10px;border:none;border-radius:8px;background:var(--xopc-accent-soft,rgba(37,99,235,0.12));color:var(--xopc-accent,#2563eb);font-size:12px;cursor:pointer;">移至 ${esc(nextLane)}</button>
              </div>
            `)
            .join('');
          return `
            <div style="padding:12px;border-radius:12px;border:1px solid var(--xopc-border,rgba(148,163,184,0.28));background:var(--xopc-surface-card,rgba(255,255,255,0.9));">
              <div style="font-size:13px;font-weight:600;">${esc(lane)} (${items.length})</div>
              ${cardsHtml || '<div style="font-size:12px;opacity:0.55;margin-top:8px;">空</div>'}
            </div>
          `;
        })
        .join('');

      this.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;">${lanesHtml}</div>`;

      for (const btn of this.querySelectorAll<HTMLButtonElement>('[data-move]')) {
        btn.addEventListener('click', () => {
          const id = btn.dataset.move;
          const next = btn.dataset.next;
          const rec = this.records.find((r) => r.recordId === id);
          if (!rec || !next || !col) return;
          void client.records
            .upsert(col, { recordId: rec.recordId, expectedVersion: rec.version, data: { ...rec.data, [groupBy]: next } })
            .then(() => this.refresh());
        });
      }
    }
  }
  customElements.define(tag, XopcKanban);
}

function registerDecisionCardElement(client: ExtensionClient): void {
  const tag = 'xopc-decision-card';
  if (typeof customElements === 'undefined' || customElements.get(tag)) return;

  class XopcDecisionCard extends HTMLElement {
    private packs: SpaceDecisionPack[] = [];
    private unsub: (() => void) | null = null;
    connectedCallback(): void {
      this.unsub = client.decisions.onUpdate(() => void this.refresh());
      void this.refresh();
    }
    disconnectedCallback(): void {
      this.unsub?.();
      this.unsub = null;
    }
    async refresh(): Promise<void> {
      try {
        const res = await client.decisions.list('pending');
        this.packs = res.packs;
        this.render();
      } catch {
        // Keep last state.
      }
    }
    private render(): void {
      if (this.packs.length === 0) {
        this.innerHTML = '';
        return;
      }
      this.innerHTML = this.packs
        .map((pack) => `
          <section style="border:1px solid var(--xopc-accent,#2563eb);border-radius:14px;padding:12px 14px;margin-bottom:12px;background:var(--xopc-accent-soft,rgba(37,99,235,0.08));">
            <div style="font-size:14px;font-weight:600;">${esc(pack.title)}</div>
            <div style="font-size:13px;opacity:0.85;margin-top:4px;">${esc(pack.summary)}</div>
            <div style="margin-top:10px;">
              <button type="button" data-review="${esc(pack.id)}" style="min-height:44px;padding:0 14px;border:none;border-radius:10px;background:var(--xopc-accent,#2563eb);color:#fff;font-size:13px;font-weight:500;cursor:pointer;">查看并审批 (${pack.proposedActions.length} 项操作)</button>
            </div>
          </section>
        `)
        .join('');

      for (const btn of this.querySelectorAll<HTMLButtonElement>('[data-review]')) {
        btn.addEventListener('click', () => {
          const packId = btn.dataset.review;
          if (packId) void client.decisions.openReview(packId);
        });
      }
    }
  }
  customElements.define(tag, XopcDecisionCard);
}

/** Registers the full zero-dependency Standard Data Blocks suite for a Living Space. */
export function registerStandardSpaceBlocks(client: ExtensionClient): void {
  registerInboxBannerElement(client);
  registerKpiStripElement(client);
  registerDataTableElement(client);
  registerKanbanElement(client);
  registerDecisionCardElement(client);
}
