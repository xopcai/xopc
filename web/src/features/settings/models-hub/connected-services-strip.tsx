import { Plus } from 'lucide-react';
import useSWR from 'swr';

import { Skeleton } from '@/components/ui/skeleton';

import { serviceDisplayName } from './capability-presentation';
import type { ConnectedProvidersData } from './connected-providers-grid';
import {
  fetchCloudAccountSummary,
  formatCloudCredits,
  XOPC_CLOUD_ACCOUNT_SUMMARY_SWR_KEY,
} from './xopc-cloud-account-card';

export function ConnectedServicesStrip({
  data,
  zh,
  onAdd,
  onManage,
  onOpenCloudAccount,
}: {
  data: ConnectedProvidersData;
  zh: boolean;
  onAdd: () => void;
  onManage: (providerId: string, isCustom: boolean) => void;
  onOpenCloudAccount?: () => void;
}) {
  const configuredCards = data.cards.filter((card) => card.configured);
  const hasCloudAccount = configuredCards.some((card) => card.id === 'xopc-cloud' && !card.isCustom);

  const { data: cloudSummary } = useSWR(
    hasCloudAccount ? XOPC_CLOUD_ACCOUNT_SUMMARY_SWR_KEY : null,
    fetchCloudAccountSummary,
    { refreshInterval: 60_000, revalidateOnFocus: false },
  );

  if (data.loading) {
    return <Skeleton className="h-12 w-full rounded-xl" />;
  }

  return (
    <section
      aria-label={zh ? '已连接的服务账户' : 'Connected service accounts'}
      className="flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-xl border border-edge-subtle bg-surface-grouped px-3.5 py-2.5 dark:bg-surface-grouped/70"
    >
      <span className="shrink-0 pr-0.5 text-xs font-medium text-fg-subtle">
        {zh ? '服务账户' : 'Services'}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {configuredCards.map((card) => {
          const isCloud = card.id === 'xopc-cloud' && !card.isCustom;
          const displayName = serviceDisplayName(card.id, card.name, zh);
          const cloudZeroBalance = isCloud && cloudSummary?.balance.availableCreditMicro === '0';
          const meta = isCloud && cloudSummary
            ? `${formatCloudCredits(cloudSummary.balance.availableCreditMicro)} Credits`
            : card.modelCount > 0
              ? (zh ? `${card.modelCount} 模型` : `${card.modelCount} models`)
              : card.isCustom
                ? (zh ? '自定义' : 'Custom')
                : undefined;

          return (
            <button
              key={card.id}
              type="button"
              onClick={() => {
                if (isCloud && onOpenCloudAccount) onOpenCloudAccount();
                else onManage(card.id, card.isCustom);
              }}
              className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-edge bg-surface-panel px-2.5 text-xs transition-colors duration-150 hover:border-edge-strong hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:bg-surface-inset/70 dark:hover:bg-surface-hover"
            >
              <span
                className={cloudZeroBalance ? 'size-1.5 shrink-0 rounded-full bg-warning-solid' : 'size-1.5 shrink-0 rounded-full bg-success-solid'}
                aria-hidden
              />
              <span className="truncate font-medium text-fg">{displayName}</span>
              {meta ? (
                <span className={cloudZeroBalance ? 'shrink-0 text-[11px] font-medium text-warning-fg' : 'shrink-0 text-[11px] text-fg-subtle'}>
                  {meta}
                </span>
              ) : null}
            </button>
          );
        })}

        <button
          type="button"
          onClick={onAdd}
          className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-edge px-2.5 text-xs font-medium text-fg-muted transition-colors duration-150 hover:border-edge-strong hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Plus className="size-3.5 shrink-0" aria-hidden />
          <span>
            {configuredCards.length > 0
              ? (zh ? '添加服务' : 'Add service')
              : (zh ? '连接第一个服务商' : 'Connect a service')}
          </span>
        </button>
      </div>
    </section>
  );
}
