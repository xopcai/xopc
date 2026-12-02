import { AlertCircle, AlertTriangle, Info, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import useSWR, { mutate } from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SettingsFormSection, SettingsFormSectionHeader } from '@/features/settings/settings-form-section';
import {
  fetchGatewaySecurityAudit,
  gatewaySecurityAuditSwrKey,
  type GatewaySecurityAuditFinding,
  type GatewaySecurityAuditResult,
  type GatewaySecurityAuditSeverity,
  type GatewaySecurityAuditStatus,
} from '@/features/settings/gateway-security-audit-api';
import { messages, type GatewaySettingsMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

type Props = {
  enabled: boolean;
  /** Bump to re-fetch after config save. */
  refreshToken?: number;
};

export function GatewaySecurityAuditCard({ enabled, refreshToken = 0 }: Props) {
  const language = useLocaleStore((s) => s.language);
  const g = messages(language).gatewaySettings;

  const { data, error, isLoading, isValidating, mutate: localMutate } = useSWR(
    enabled ? [gatewaySecurityAuditSwrKey(), refreshToken] : null,
    () => fetchGatewaySecurityAudit(),
    { revalidateOnFocus: false },
  );

  const audit = data ?? null;
  const fetchError = error instanceof Error ? error.message : error ? String(error) : null;
  const refreshing = isLoading || isValidating;

  const refresh = () => {
    void localMutate();
    void mutate(gatewaySecurityAuditSwrKey());
  };

  return (
    <SettingsFormSection>
      <SettingsFormSectionHeader
        icon={ShieldCheck}
        title={g.securityAuditTitle}
        subtitle={g.securityAuditSavedConfigHint}
        trailing={
          <Button
            type="button"
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            disabled={!enabled || refreshing}
            onClick={refresh}
          >
            {refreshing ? (
              <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
            ) : (
              <RefreshCw className="size-3.5" aria-hidden />
            )}
            {g.securityAuditRefresh}
          </Button>
        }
      />

      {fetchError ? (
        <p className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">
          {g.securityAuditLoadError}: {fetchError}
        </p>
      ) : null}

      {!fetchError && refreshing && !audit ? (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-11 w-full rounded-lg" />
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>
      ) : null}

      {audit ? <SecurityAuditBody g={g} audit={audit} /> : null}
    </SettingsFormSection>
  );
}

function SecurityAuditBody({ g, audit }: { g: GatewaySettingsMessages; audit: GatewaySecurityAuditResult }) {
  const summary = statusSummary(g, audit.status, audit.findings);
  const passed = audit.status === 'pass' && audit.findings.length === 0;

  return (
    <div className="space-y-3">
      <div
        className={cn(
          'text-sm',
          passed ? 'text-success-fg' : cn('rounded-lg px-3.5 py-2.5', summary.bannerClass),
        )}
        role="status"
      >
        <div className="flex items-start gap-2">
          <summary.icon className={cn('mt-0.5 size-4 shrink-0', summary.iconClass)} aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{summary.title}</p>
            {!passed && audit.message ? <p className="mt-0.5 text-xs opacity-90">{audit.message}</p> : null}
          </div>
        </div>
      </div>

      {audit.findings.length > 0 ? (
        <ul className="divide-y divide-edge-subtle">
          {audit.findings.map((finding) => (
            <FindingRow key={finding.checkId} g={g} finding={finding} />
          ))}
        </ul>
      ) : null}

      {audit.hints.length > 0 ? (
        <div className="space-y-1">
          <p className="text-xs font-medium text-fg-muted">{g.securityAuditHintsTitle}</p>
          <ul className="space-y-1 text-xs text-fg-subtle">
            {audit.hints.map((hint) => (
              <li key={hint} className="font-mono [overflow-wrap:anywhere]">
                {hint}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function FindingRow({ g, finding }: { g: GatewaySettingsMessages; finding: GatewaySecurityAuditFinding }) {
  const meta = severityMeta(finding.severity);

  return (
    <li className="py-2.5 first:pt-0 last:pb-0">
      <div className="flex items-start gap-2">
        <meta.icon className={cn('mt-0.5 size-4 shrink-0', meta.iconClass)} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-medium text-fg">{finding.title}</span>
            <span className="font-mono text-[0.65rem] text-fg-subtle [overflow-wrap:anywhere]">{finding.checkId}</span>
          </div>
          <p className="mt-1 text-xs text-fg-muted">{finding.detail}</p>
          {finding.remediation ? (
            <p className="mt-1.5 text-xs text-fg-subtle">
              <span className="text-fg-muted">{g.securityAuditRemediation}</span> {finding.remediation}
            </p>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function severityMeta(severity: GatewaySecurityAuditSeverity) {
  switch (severity) {
    case 'critical':
      return {
        icon: AlertCircle,
        iconClass: 'text-danger-fg',
      };
    case 'warn':
      return {
        icon: AlertTriangle,
        iconClass: 'text-warning-fg',
      };
    default:
      return {
        icon: Info,
        iconClass: 'text-fg-muted',
      };
  }
}

function statusSummary(
  g: GatewaySettingsMessages,
  status: GatewaySecurityAuditStatus,
  findings: GatewaySecurityAuditFinding[],
) {
  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const warnCount = findings.filter((f) => f.severity === 'warn').length;

  if (status === 'fail' || criticalCount > 0) {
    return {
      icon: AlertCircle,
      iconClass: 'text-danger-fg',
      title: g.securityAuditStatusFail,
      bannerClass: 'bg-danger-soft text-danger-fg',
    };
  }

  if (status === 'warn' || warnCount > 0) {
    return {
      icon: AlertTriangle,
      iconClass: 'text-warning-fg',
      title: g.securityAuditStatusWarn,
      bannerClass: 'bg-warning-soft text-warning-fg',
    };
  }

  if (status === 'skip') {
    return {
      icon: Info,
      iconClass: 'text-fg-muted',
      title: g.securityAuditStatusSkip,
      bannerClass: 'bg-surface-hover/50 text-fg',
    };
  }

  return {
    icon: ShieldCheck,
    iconClass: 'text-success-fg',
    title: g.securityAuditStatusPass,
    bannerClass: 'bg-success-soft text-success-fg',
  };
}
