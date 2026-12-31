import { cloudAccountSummarySchema, creditDecimal, type CloudAccountSummary } from '@xopcai/gateway-contract';
import { AlertTriangle, Cloud, ExternalLink, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

export interface XopcCloudAccountMessages {
  title: string;
  connected: string;
  availableCredits: string;
  recentUsage: string;
  usageSummary: string;
  updatedAt: string;
  purchase: string;
  details: string;
  unavailable: string;
  retry: string;
  zeroBalance: string;
  reserved: string;
  purchased: string;
  granted: string;
  expiring: string;
  tokenUsage: string;
}

export const XOPC_CLOUD_ACCOUNT_SUMMARY_SWR_KEY = '/api/models/xopc-cloud/account-summary';

export function formatCloudCredits(micro: string): string {
  const roundedMicro = ((BigInt(micro) + 500n) / 1000n) * 1000n;
  return creditDecimal(String(roundedMicro));
}

export async function fetchCloudAccountSummary(): Promise<CloudAccountSummary> {
  const response = await fetchJson<{ ok: true; payload: CloudAccountSummary }>(
    apiUrl(XOPC_CLOUD_ACCOUNT_SUMMARY_SWR_KEY),
  );
  return cloudAccountSummarySchema.parse(response.payload);
}

export function XopcCloudAccountCard({ labels, children }: { labels: XopcCloudAccountMessages; children?: ReactNode }) {
  const language = useLocaleStore((state) => state.language);
  const locale = language === 'zh' ? 'zh-CN' : 'en-US';
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    XOPC_CLOUD_ACCOUNT_SUMMARY_SWR_KEY,
    fetchCloudAccountSummary,
    { refreshInterval: 60_000, revalidateOnFocus: true },
  );

  if (isLoading) {
    return <Skeleton className="h-40 w-full rounded-xl" />;
  }

  if (error || !data) {
    return (
      <section className="rounded-xl border border-edge bg-surface-panel p-4 dark:bg-surface-grouped/60">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-fg" aria-hidden />
            <div>
              <h2 className="text-sm font-semibold text-fg">{labels.title}</h2>
              <p className="mt-1 text-sm text-fg-muted">{labels.unavailable}</p>
            </div>
          </div>
          <Button type="button" variant="secondary" disabled={isValidating} onClick={() => void mutate()}>
            <RefreshCw className={isValidating ? 'size-4 animate-spin' : 'size-4'} aria-hidden />
            {labels.retry}
          </Button>
        </div>
        {children}
      </section>
    );
  }

  const number = new Intl.NumberFormat(locale);
  const usageSummary = labels.usageSummary
    .replace('{{credits}}', formatCloudCredits(data.usage.chargedCreditMicro))
    .replace('{{requests}}', number.format(data.usage.requests));

  return (
    <section className="rounded-xl border border-edge bg-surface-panel p-4 sm:p-5 dark:bg-surface-grouped/60">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <Cloud className="size-4 text-accent-fg" aria-hidden />
          <h2 className="text-sm font-semibold text-fg">{labels.title}</h2>
          <span className="rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
            {labels.connected}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button asChild variant="primary">
            <a href={data.links.purchase} target="_blank" rel="noreferrer">
              {labels.purchase}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </Button>
          <Button asChild variant="secondary">
            <a href={data.links.details} target="_blank" rel="noreferrer">
              {labels.details}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </Button>
        </div>
      </div>

      <div className="mt-4 grid gap-4 rounded-lg border border-edge-subtle bg-surface-grouped/75 p-3.5 sm:grid-cols-[minmax(12rem,0.7fr)_minmax(0,1.3fr)] sm:gap-6 dark:bg-surface-panel/50">
        <div>
          <p className="text-xs font-medium text-fg-subtle">{labels.availableCredits}</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-fg">
            {formatCloudCredits(data.balance.availableCreditMicro)}
            <span className="ml-2 text-sm font-medium text-fg-muted">Credits</span>
          </p>
          {data.balance.availableCreditMicro === '0' ? (
            <p className="mt-1 text-sm font-medium text-danger">{labels.zeroBalance}</p>
          ) : null}
          <div className="mt-2 space-y-1 text-xs text-fg-muted">
            <div>{labels.purchased}: {formatCloudCredits(data.balance.purchasedCreditMicro)} Credits</div>
            <div>{labels.granted}: {formatCloudCredits(data.balance.grantedCreditMicro)} Credits</div>
            <div>{labels.reserved}: {formatCloudCredits(String(BigInt(data.balance.usageReservedCreditMicro) + BigInt(data.balance.refundReservedCreditMicro)))} Credits</div>
          </div>
          {data.balance.expiring[0] ? <p className="mt-2 text-xs text-warning-fg">
            {labels.expiring.replace('{{credits}}', formatCloudCredits(data.balance.expiring[0].creditMicro))
              .replace('{{date}}', new Date(data.balance.expiring[0].expiresAt).toLocaleDateString(locale))}
          </p> : null}
        </div>
        <div>
          <p className="text-xs font-medium text-fg-subtle">{labels.recentUsage}</p>
          <p className="mt-1 text-sm leading-relaxed text-fg-muted">{usageSummary}</p>
          <details className="mt-2 text-xs text-fg-subtle">
            <summary className="cursor-pointer">{labels.tokenUsage}</summary>
            <p className="mt-1">{number.format(data.usage.totalTokens)} tokens</p>
          </details>
          <p className="mt-1 text-xs text-fg-subtle">
            {labels.updatedAt.replace('{{time}}', new Date(data.balance.updatedAt).toLocaleString(locale))}
          </p>
        </div>
      </div>
      {children}
    </section>
  );
}
