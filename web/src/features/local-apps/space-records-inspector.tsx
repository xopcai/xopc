import { Download, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { deleteSpaceRecord, listSpaceRecords, upsertSpaceRecord } from './api';

export function SpaceRecordsInspector({
  appId,
  zh,
}: {
  appId: string;
  zh: boolean;
}) {
  const [collection, setCollection] = useState('items');
  const [draftCollection, setDraftCollection] = useState('items');
  const [newJson, setNewJson] = useState('{\n  "title": ""\n}');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading, mutate } = useSWR(
    collection ? ['space-records', appId, collection] : null,
    () => listSpaceRecords(appId, collection),
  );

  async function onAddRecord() {
    setBusy(true);
    setError(null);
    try {
      const parsed = JSON.parse(newJson) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(zh ? '请输入有效的 JSON 对象' : 'Enter a valid JSON object');
      }
      await upsertSpaceRecord(appId, collection, { data: parsed as never });
      await mutate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(recordId: string) {
    setBusy(true);
    setError(null);
    try {
      await deleteSpaceRecord(appId, collection, recordId);
      await mutate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function onExportCsv() {
    const records = data?.records ?? [];
    if (!records.length) return;
    const keys = [...new Set(records.flatMap((r) => Object.keys(r.data)))];
    const header = ['recordId', 'version', 'updatedBy', ...keys];
    const escape = (value: unknown) => {
      const str = value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
      return `"${str.replace(/"/g, '""')}"`;
    };
    const rows = [
      header.map(escape).join(','),
      ...records.map((r) => [r.recordId, r.version, r.updatedBy, ...keys.map((k) => r.data[k])].map(escape).join(',')),
    ];
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${collection}-records.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-xs font-semibold text-fg">{zh ? '结构化数据集合' : 'Structured collections'}</h3>
        <p className="mt-1 text-[11px] leading-4 text-fg-muted">
          {zh
            ? 'HTML Space、Ada 对话与定时自动化共享读写这些记录，并自动离线同步到手机。'
            : 'Shared live data across the Space UI, Ada chat, automations, and offline mobile sync.'}
        </p>
        <form
          className="mt-2 flex gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = draftCollection.trim();
            if (trimmed) setCollection(trimmed);
          }}
        >
          <input
            value={draftCollection}
            onChange={(event) => setDraftCollection(event.target.value)}
            aria-label={zh ? '集合名称' : 'Collection name'}
            placeholder="items"
            className="h-8 min-w-0 flex-1 rounded-lg border border-edge bg-surface-base px-2.5 text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
          <Button type="submit" variant="ghost" className="h-8 px-2 text-xs">
            <RefreshCw className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="h-8 px-2 text-xs"
            disabled={!data?.records.length}
            onClick={onExportCsv}
            title={zh ? '导出 CSV' : 'Export CSV'}
          >
            <Download className="size-3.5" />
          </Button>
        </form>
      </div>

      {isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-12 rounded-lg" />
          <Skeleton className="h-12 rounded-lg" />
        </div>
      ) : data?.records.length ? (
        <ul className="space-y-2">
          {data.records.map((record) => (
            <li key={record.recordId} className="rounded-lg border border-edge-subtle bg-surface-base p-2.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono font-medium text-fg">{record.recordId}</span>
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[10px] text-fg-subtle">
                    v{record.version} · {record.updatedBy}
                  </span>
                  <button
                    type="button"
                    className="rounded p-1 text-fg-subtle hover:bg-surface-hover hover:text-danger"
                    onClick={() => void onDelete(record.recordId)}
                    aria-label={zh ? '删除记录' : 'Delete record'}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
              <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] text-fg-muted">
                {JSON.stringify(record.data, null, 2)}
              </pre>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg bg-surface-inset p-3 text-xs text-fg-muted">
          {zh ? `集合「${collection}」暂无记录。` : `No records in "${collection}" yet.`}
        </p>
      )}

      <div className="border-t border-edge-subtle pt-3">
        <label className="text-[11px] font-medium text-fg-muted" htmlFor="space-new-record-json">
          {zh ? '新增记录 (JSON)' : 'Add record (JSON)'}
        </label>
        <textarea
          id="space-new-record-json"
          rows={3}
          value={newJson}
          onChange={(event) => setNewJson(event.target.value)}
          className="mt-1.5 w-full rounded-lg border border-edge bg-surface-base p-2 font-mono text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
        {error ? <p className="mt-1.5 text-xs text-danger" role="alert">{error}</p> : null}
        <Button type="button" className="mt-2 h-8 w-full text-xs" disabled={busy} onClick={() => void onAddRecord()}>
          <Plus className="size-3.5" />
          {zh ? '写入记录' : 'Add record'}
        </Button>
      </div>
    </div>
  );
}
