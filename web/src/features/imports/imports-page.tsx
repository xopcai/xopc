import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Compass,
  Download,
  Layers,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { SettingsGroup, SettingsRow } from '@/features/settings/settings-group';
import { SettingsPageSkeleton } from '@/features/settings/settings-loading-skeleton';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

import {
  importRequest,
  type DetectedImportSource,
  type ImportInventory,
  type ImportSelection,
  type ImportSource,
  type ProductImportResult,
} from './import-api';
import { ImportSelectionDialog } from './import-selection-dialog';

const SOURCE_ICONS: Record<ImportSource, LucideIcon> = {
  codex: Terminal,
  'claude-code': Sparkles,
  antigravity: Compass,
};

export function ImportsPage() {
  const t = messages(useLocaleStore(s => s.language)).imports;
  const [sources, setSources] = useState<DetectedImportSource[]>();
  const [source, setSource] = useState<ImportSource>();
  const [open, setOpen] = useState(false);
  const [inventory, setInventory] = useState<ImportInventory>();
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<ImportSelection>();
  const [retryOf, setRetryOf] = useState<string>();
  const [error, setError] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [reload, setReload] = useState(0);
  const scanAbort = useRef<AbortController | null>(null);
  const submitting = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    setError('');
    void importRequest<{ sources: DetectedImportSource[] }>('/sources', undefined, abort.signal)
      .then(data => setSources(data.sources))
      .catch(e => {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      abort.abort();
      scanAbort.current?.abort();
    };
  }, [reload]);

  const runningIds = sources?.flatMap(s => (s.lastImport?.status === 'running' ? [s.lastImport.id] : [])) ?? [];
  const pollingKey = runningIds.join(',');

  useEffect(() => {
    if (!pollingKey) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      for (const id of pollingKey.split(',')) {
        try {
          const result = await importRequest<ProductImportResult>(`/runs/${id}`, undefined, abort.signal);
          if (!abort.signal.aborted) acceptResult(result);
        } catch {
          /* A request may still be validating before the run record exists. */
        }
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 3000);
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [pollingKey]);

  function acceptResult(result: ProductImportResult) {
    setSources(items => items?.map(item => (item.id === result.source ? { ...item, lastImport: result } : item)));
    if (result.status !== 'running') setPending(p => (p?.requestId === result.id ? undefined : p));
  }

  async function startScan(nextSource: ImportSource) {
    scanAbort.current?.abort();
    const abort = new AbortController();
    scanAbort.current = abort;
    setSource(nextSource);
    setOpen(true);
    setInventory(undefined);
    setSelected(new Set());
    setDialogError('');
    setRetryOf(undefined);
    setPending(undefined);
    try {
      const next = await importRequest<ImportInventory>(`/sources/${nextSource}/scan`, {}, abort.signal);
      if (!abort.signal.aborted) {
        setInventory(next);
        setSelected(new Set(next.candidates.filter(i => !i.parentId && i.suggested).map(i => i.id)));
      }
    } catch (e) {
      if (!abort.signal.aborted) setDialogError(e instanceof Error ? e.message : String(e));
    }
  }

  async function submit() {
    if (!inventory || !selected.size || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setDialogError('');
    setError('');
    const selection = pending ?? {
      inventoryId: inventory.id,
      candidateIds: [...selected],
      requestId: crypto.randomUUID(),
      retryOf,
    };
    setPending(selection);
    try {
      const result = await importRequest<ProductImportResult>('/runs', selection);
      acceptResult(result);
      setOpen(false);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setDialogError(message);
      setError(message);
      const code = (e as { body?: { code?: string } }).body?.code;
      if (
        code &&
        ['invalid_input', 'inventory_stale', 'invalid_selection', 'missing_parent', 'not_found', 'conflict'].includes(
          code,
        )
      ) {
        setPending(undefined);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function retryFailed(result: ProductImportResult) {
    setSource(result.source);
    setOpen(true);
    setInventory(undefined);
    setSelected(new Set());
    setDialogError('');
    setPending(undefined);
    setRetryOf(result.id);
    scanAbort.current?.abort();
    const abort = new AbortController();
    scanAbort.current = abort;
    try {
      const original = await importRequest<ImportInventory>(`/inventories/${result.inventoryId}`, undefined, abort.signal);
      if (abort.signal.aborted) return;
      const ids = new Set(result.items.filter(i => i.status === 'failed').map(i => i.candidateId));
      original.candidates.forEach(i => {
        if (ids.has(i.id) && i.parentId) ids.add(i.parentId);
      });
      setInventory({ ...original, candidates: original.candidates.filter(i => ids.has(i.id)) });
      setSelected(ids);
    } catch (e) {
      if (!abort.signal.aborted) setDialogError(e instanceof Error ? e.message : String(e));
    }
  }

  const detected = sources?.filter(s => s.detected || s.lastImport) ?? [];

  return (
    <SettingsPageFrame>
      <SettingsPageHeader
        title={t.title}
        subtitle={t.subtitle}
        actions={
          sources ? (
            <Button variant="ghost" className="h-8 px-2.5 text-xs" disabled={busy} onClick={() => setReload(v => v + 1)}>
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
              {t.refresh}
            </Button>
          ) : undefined
        }
      />

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
          <p className="min-w-0 flex-1">{error}</p>
          {!sources && (
            <Button variant="ghost" className="h-8 px-2.5 text-xs" onClick={() => setReload(v => v + 1)}>
              {t.retry}
            </Button>
          )}
        </div>
      )}

      {!sources && !error && <SettingsPageSkeleton sections={2} />}

      {sources && (
        <div className="space-y-6">
          <SettingsGroup title={t.apps} footer={t.detectedHint}>
            {detected.length > 0 ? (
              detected.map(item => {
                const Icon = SOURCE_ICONS[item.id] ?? Download;
                const isThisBusy = busy && source === item.id;
                const isThisPending = !!pending && source === item.id;
                const isRunning = item.lastImport?.status === 'running';
                const actionLabel = isThisBusy
                  ? t.importing
                  : isThisPending
                    ? t.retry
                    : item.lastImport
                      ? t.importAgain
                      : t.import;

                return (
                  <article key={item.id} className="space-y-3 px-4 py-4 sm:px-5">
                    <div className="flex items-center gap-3.5">
                      <div
                        aria-hidden="true"
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-edge bg-surface-panel text-fg"
                      >
                        <Icon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-medium text-fg">{item.name}</h3>
                          {item.lastImport && <ImportStatusBadge status={item.lastImport.status} />}
                        </div>
                        <p className="mt-0.5 text-xs leading-5 text-fg-muted">
                          {t.sourceHints[item.id] ?? t.includes}
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        className="h-8 shrink-0 px-3 text-xs"
                        disabled={busy || !item.detected || (!!pending && source !== item.id) || isRunning}
                        onClick={() => {
                          setError('');
                          if (isThisPending) setOpen(true);
                          else void startScan(item.id);
                        }}
                      >
                        {actionLabel}
                      </Button>
                    </div>

                    {item.lastImport && (
                      <LastImportSummary
                        result={item.lastImport}
                        disabled={busy || !!pending}
                        onRetryFailed={() => void retryFailed(item.lastImport!)}
                      />
                    )}
                  </article>
                );
              })
            ) : (
              <div className="flex flex-col items-start gap-3 px-5 py-6 text-sm text-fg-muted">
                <p className="leading-relaxed">{t.empty}</p>
                <Button variant="secondary" className="h-8 px-3 text-xs" onClick={() => setReload(v => v + 1)}>
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                  {t.refresh}
                </Button>
              </div>
            )}
          </SettingsGroup>

          <SettingsGroup title={t.rulesTitle}>
            <SettingsRow
              label={
                <span className="inline-flex items-center gap-2">
                  <Layers aria-hidden="true" className="h-4 w-4 text-fg-muted" />
                  {t.rules.sharedSkillsTitle}
                </span>
              }
              detail={t.rules.sharedSkillsDetail}
            />
            <SettingsRow
              label={
                <span className="inline-flex items-center gap-2">
                  <ShieldCheck aria-hidden="true" className="h-4 w-4 text-fg-muted" />
                  {t.rules.preserveTitle}
                </span>
              }
              detail={t.rules.preserveDetail}
            />
            <SettingsRow
              label={
                <span className="inline-flex items-center gap-2">
                  <Plug aria-hidden="true" className="h-4 w-4 text-fg-muted" />
                  {t.rules.connectionsTitle}
                </span>
              }
              detail={t.rules.connectionsDetail}
              trailing={
                <Button asChild variant="ghost" className="h-8 px-2.5 text-xs">
                  <Link to="/capabilities/connectors">
                    {t.connectionsAction}
                    <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              }
            />
          </SettingsGroup>
        </div>
      )}

      <ImportSelectionDialog
        open={open}
        sourceName={sources?.find(s => s.id === source)?.name ?? ''}
        inventory={inventory}
        selected={selected}
        onSelected={setSelected}
        busy={busy}
        locked={busy || !!pending}
        error={dialogError}
        onClose={() => {
          scanAbort.current?.abort();
          setOpen(false);
        }}
        onRefresh={() => {
          if (source) void startScan(source);
        }}
        onSubmit={() => void submit()}
      />
    </SettingsPageFrame>
  );
}

function ImportStatusBadge({ status }: { status: ProductImportResult['status'] }) {
  const t = messages(useLocaleStore(s => s.language)).imports;
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium',
        status === 'partial'
          ? 'border-edge bg-surface-inset text-fg'
          : 'border-edge bg-surface-panel text-fg-muted',
      )}
    >
      {t.statusBadges[status]}
    </span>
  );
}

function LastImportSummary({
  result,
  disabled,
  onRetryFailed,
}: {
  result: ProductImportResult;
  disabled: boolean;
  onRetryFailed: () => void;
}) {
  const t = messages(useLocaleStore(s => s.language)).imports;
  const hasIssues = result.issues.length > 0;
  const summaryLine = `${t.summary
    .replace('{skills}', String(result.skills))
    .replace('{context}', String(result.context))
    .replace('{projects}', String(result.projects))}${
    result.skipped > 0 ? ` · ${t.skipped.replace('{count}', String(result.skipped))}` : ''
  }`;

  return (
    <div role="status" className="space-y-2 rounded-lg border border-edge/80 bg-surface-inset/70 px-3.5 py-2.5 text-xs text-fg-muted">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="inline-flex items-center gap-1.5 font-medium text-fg">
          {hasIssues ? (
            <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
          ) : (
            <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
          )}
          {result.status === 'running' ? t.importing : hasIssues ? t.finishedWithIssues : t.finished}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {result.skills > 0 && (
            <Link to="/capabilities/skills" className="inline-flex items-center gap-0.5 text-accent hover:underline">
              {t.openSkills}
              <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
            </Link>
          )}
          {result.projects > 0 && (
            <Link to="/projects" className="inline-flex items-center gap-0.5 text-accent hover:underline">
              {t.openProjects}
              <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
            </Link>
          )}
        </div>
      </div>

      <p className="leading-5">{summaryLine}</p>

      {hasIssues && (
        <details className="pt-0.5">
          <summary className="cursor-pointer font-medium text-fg">
            {t.details} ({result.issues.length})
          </summary>
          <ul className="mt-2 space-y-1.5 border-l-2 border-edge pl-3">
            {result.issues.map((issue, index) => (
              <li key={index} className="break-words leading-5">
                <span className="font-medium text-fg">{issue.name}</span> — {issue.reason}
              </li>
            ))}
          </ul>
        </details>
      )}

      {result.status === 'partial' && (
        <div className="pt-1">
          <Button variant="ghost" className="h-8 px-2.5 text-xs" disabled={disabled} onClick={onRetryFailed}>
            {t.retryFailed}
          </Button>
        </div>
      )}
    </div>
  );
}
