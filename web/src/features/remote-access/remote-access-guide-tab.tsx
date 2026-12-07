import { ChevronRight, Globe, Network, Radio, Server, Shield, Terminal } from 'lucide-react';
import useSWR from 'swr';

import { SettingsAdvancedSection } from '@/features/settings/settings-advanced-section';
import { RemoteAccessDocsLink } from '@/features/remote-access/remote-access-docs-link';
import { fetchExposureStatus } from '@/features/remote-access/remote-access-api';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

import { RemoteAccessStatusStrip } from './remote-access-status-strip';
import type { RemoteAccessTabId } from './remote-access-tabs';

type MethodCardProps = {
  title: string;
  description: string;
  recommended?: boolean;
  icon: typeof Globe;
  onOpen: () => void;
  recommendedLabel?: string;
};

function MethodCard({
  title,
  description,
  recommended,
  icon: Icon,
  onOpen,
  recommendedLabel,
}: MethodCardProps) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'group flex w-full items-start gap-3 px-3 py-4 text-left transition-colors',
        'hover:bg-surface-hover/30',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
      )}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-hover/70 text-fg-muted">
        <Icon className="size-4" strokeWidth={1.75} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-fg">{title}</h3>
          {recommended && recommendedLabel ? (
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
              {recommendedLabel}
            </span>
          ) : null}
        </div>
        <p className="mt-1 text-sm leading-relaxed text-fg-muted">{description}</p>
      </div>
      <ChevronRight
        className="mt-2 size-4 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-fg-muted"
        aria-hidden
      />
    </button>
  );
}

export function RemoteAccessGuideTab({ onOpenTab }: { onOpenTab: (tab: RemoteAccessTabId) => void }) {
  const language = useLocaleStore((s) => s.language);
  const ra = messages(language).remoteAccess;
  const g = ra.guide;
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));

  const { data: exposure } = useSWR(hasToken ? 'exposure-status' : null, fetchExposureStatus, {
    refreshInterval: 30_000,
  });

  const conflicts = exposure?.conflicts ?? [];

  if (!hasToken) {
    return <p className="text-sm text-fg-muted">{g.needToken}</p>;
  }

  return (
    <div className="flex flex-col gap-6">
      <RemoteAccessStatusStrip onOpenTab={onOpenTab} />

      {conflicts.length > 0 ? (
        <div className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning-fg" role="alert">
          <p className="font-medium">{g.conflictsTitle}</p>
          <p className="mt-1 opacity-90">{g.conflictsHint}</p>
          <ul className="mt-2 list-inside list-disc text-xs opacity-90">
            {conflicts.map((c) => (
              <li key={c.code}>{c.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div>
        <h2 className="text-sm font-semibold text-fg">{g.pickMethod}</h2>
        <div className="mt-2 flex max-w-3xl flex-col gap-1 rounded-xl bg-surface-hover/20 p-1 [&>*]:rounded-lg [&>*]:bg-surface-base/45">
          <MethodCard
            icon={Radio}
            title={g.p2pLinkCardTitle}
            description={g.p2pLinkCardDesc}
            recommended
            recommendedLabel={g.recommended}
            onOpen={() => onOpenTab('p2p-link')}
          />
          <MethodCard
            icon={Network}
            title={g.publicCardTitle}
            description={g.publicCardDesc}
            onOpen={() => onOpenTab('public')}
          />
          <MethodCard
            icon={Globe}
            title={g.tailscaleCardTitle}
            description={g.tailscaleCardDesc}
            onOpen={() => onOpenTab('tailscale')}
          />
          <SettingsAdvancedSection title={ra.advanced.proxyTitle} summary={ra.advanced.proxyBody}>
            <MethodCard
              icon={Shield}
              title={g.reverseProxyCardTitle}
              description={g.reverseProxyCardDesc}
              onOpen={() => onOpenTab('reverse-proxy')}
            />
            <MethodCard
              icon={Terminal}
              title={g.sshCardTitle}
              description={g.sshCardDesc}
              onOpen={() => onOpenTab('ssh')}
            />
          </SettingsAdvancedSection>
          <MethodCard
            icon={Server}
            title={g.lanCardTitle}
            description={g.lanCardDesc}
            onOpen={() => onOpenTab('lan')}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 max-w-3xl text-xs text-fg-subtle">
        <p className="leading-relaxed">{g.routePriorityHint}</p>
        <RemoteAccessDocsLink language={language} label={ra.advanced.proxyDocs} section="advanced" />
      </div>
    </div>
  );
}
