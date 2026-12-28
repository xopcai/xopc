import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Circle,
  Info,
  Loader2,
  RefreshCw,
  Stethoscope,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import {
  SettingsFormSection,
  SettingsFormSectionHeader,
} from '@/features/settings/settings-form-section';
import { SettingsAdvancedGate } from '@/features/settings/settings-advanced-gate';
import { RuntimeReadiness } from '@/features/settings/runtime-tools/runtime-readiness';
import { SettingsPageSkeleton } from '@/features/settings/settings-loading-skeleton';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { interaction } from '@/lib/interaction';
import { useLocaleStore } from '@/stores/locale-store';

import type {
  ReadinessPipelineItem,
  SetupDiagnosticSignal,
  SetupHealthTier,
  SetupIssue,
} from './setup-checklist-state';
import { useSetupChecklist } from './use-setup-checklist';

function statusClass(status: 'pass' | 'warn' | 'fail' | 'skip'): string {
  if (status === 'pass') return 'bg-success-soft text-success-fg';
  if (status === 'warn') return 'bg-warning-soft text-warning-fg';
  if (status === 'fail') return 'bg-danger-soft text-danger-fg';
  return 'bg-surface-hover text-fg-muted';
}

function statusIcon(status: 'pass' | 'warn' | 'fail' | 'skip') {
  if (status === 'pass') return CheckCircle2;
  if (status === 'warn') return AlertTriangle;
  if (status === 'fail') return XCircle;
  return Info;
}

function healthMeta(tier: SetupHealthTier, s: ReturnType<typeof messages>['setupStatus']) {
  if (tier === 'blocked') {
    return {
      icon: XCircle,
      className: 'bg-danger-soft text-danger-fg',
      title: s.health.blockedTitle,
      body: s.health.blockedBody,
      action: s.health.viewIssues,
      targetId: 'next-steps',
    };
  }
  if (tier === 'attention') {
    return {
      icon: AlertTriangle,
      className: 'bg-warning-soft text-warning-fg',
      title: s.health.attentionTitle,
      body: s.health.attentionBody,
      action: s.health.viewIssues,
      targetId: 'next-steps',
    };
  }
  if (tier === 'setup') {
    return {
      icon: Circle,
      className: 'bg-surface-hover/50 text-fg',
      title: s.health.setupTitle,
      body: s.health.setupBody,
      action: s.health.continueSetup,
      targetId: 'next-steps',
    };
  }
  return {
    icon: CheckCircle2,
    className: 'bg-success-soft text-success-fg',
    title: s.health.readyTitle,
    body: s.health.readyBody,
    action: s.health.startChat,
    actionPath: '/chat',
  };
}

function HealthBanner({
  tier,
  issueCount,
  onRunDoctor,
  ready,
  doctorRunning,
  doctorRunState,
}: {
  tier: SetupHealthTier;
  issueCount: number;
  onRunDoctor: () => void;
  ready: boolean;
  doctorRunning: boolean;
  doctorRunState: 'idle' | 'success' | 'error';
}) {
  const language = useLocaleStore((state) => state.language);
  const s = messages(language).setupStatus;
  const meta = healthMeta(tier, s);
  const Icon = meta.icon;
  const targetId = 'targetId' in meta && typeof meta.targetId === 'string' ? meta.targetId : null;
  const actionPath = 'actionPath' in meta && typeof meta.actionPath === 'string' ? meta.actionPath : '/chat';
  const action =
    targetId ? (
      <button
        type="button"
        onClick={() =>
          document.getElementById(targetId)?.scrollIntoView({
            block: 'start',
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          })
        }
        className="inline-flex items-center gap-1 rounded-lg bg-surface-base px-3 py-2 text-sm font-medium text-fg shadow-sm hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {meta.action}
        <ChevronRight className="size-4" aria-hidden />
      </button>
    ) : (
      <Link
        to={actionPath}
        className="inline-flex items-center gap-1 rounded-lg bg-surface-base px-3 py-2 text-sm font-medium text-fg shadow-sm hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {meta.action}
        <ChevronRight className="size-4" aria-hidden />
      </Link>
    );

  return (
    <section className={cn('rounded-xl p-4', meta.className)}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 gap-3">
          <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{meta.title}</h2>
            {issueCount > 0 ? (
              <p className="mt-1 text-sm opacity-80">
                {s.health.issueCount.replace('{{count}}', String(issueCount))}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {action}
          <button
            type="button"
            className={cn(
              'inline-flex items-center gap-2 rounded-lg bg-surface-base/70 px-3 py-2 text-sm font-medium text-fg',
              'hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              interaction.press,
            )}
            onClick={onRunDoctor}
            disabled={!ready || doctorRunning}
            aria-busy={doctorRunning}
          >
            {doctorRunning ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
              <RefreshCw className="size-4" aria-hidden />
            )}
            {doctorRunning ? s.health.runDoctorRunning : s.health.runDoctor}
          </button>
        </div>
      </div>
      {doctorRunning || doctorRunState !== 'idle' ? (
        <p className="mt-3 text-xs opacity-75" role="status" aria-live="polite">
          {doctorRunning
            ? s.health.doctorRunningMessage
            : doctorRunState === 'success'
              ? s.health.doctorCompleteMessage
              : s.health.doctorFailedMessage}
        </p>
      ) : null}
    </section>
  );
}

function IssueRow({ issue, fixLabel }: { issue: SetupIssue; fixLabel: string }) {
  const Icon = statusIcon(issue.status);
  const content = (
    <>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="text-sm font-semibold text-fg">{issue.label}</span>
        <span className="mt-1 block text-sm text-fg-muted">{issue.message}</span>
        {issue.hints[0] ? <span className="mt-1 block truncate text-xs text-fg-subtle">{issue.hints[0]}</span> : null}
      </span>
      {issue.path ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent-fg">
          {fixLabel}
          <ChevronRight className="size-4" aria-hidden />
        </span>
      ) : null}
    </>
  );

  if (issue.path) {
    return (
      <Link
        to={issue.path}
        className="flex items-start gap-3 px-1 py-3 hover:bg-surface-hover/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {content}
      </Link>
    );
  }

  return <div className="flex items-start gap-3 px-1 py-3">{content}</div>;
}

function ReadinessRow({ item, labels }: { item: ReadinessPipelineItem; labels: Record<string, string> }) {
  const Icon = statusIcon(item.status);
  const title = labels[item.id] ?? item.title;
  const content = (
    <>
      <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full', statusClass(item.status))}>
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-fg">{title}</span>
        <span className="mt-0.5 block truncate text-xs text-fg-muted">{item.detail}</span>
      </span>
      {item.path ? <ChevronRight className="size-4 shrink-0 text-fg-subtle" aria-hidden /> : null}
    </>
  );

  if (item.path) {
    return (
      <Link
        to={item.path}
        className="flex items-center gap-3 rounded-lg p-3 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {content}
      </Link>
    );
  }
  return <div className="flex items-center gap-3 rounded-lg p-3">{content}</div>;
}

function DiagnosticSignalRow({ signal, fixLabel }: { signal: SetupDiagnosticSignal; fixLabel: string }) {
  const Icon = statusIcon(signal.status);
  const content = (
    <>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-fg">{signal.label}</span>
        <span className="mt-0.5 block truncate text-xs text-fg-muted">{signal.message}</span>
      </span>
      {signal.path ? <span className="sr-only">{fixLabel}</span> : null}
    </>
  );

  if (signal.path) {
    return (
      <Link
        to={signal.path}
        className="flex min-w-0 items-start gap-2 px-1 py-3 hover:bg-surface-hover/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {content}
      </Link>
    );
  }
  return <div className="flex min-w-0 items-start gap-2 px-1 py-3">{content}</div>;
}

export function SetupStatusPanel() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const s = m.setupStatus;
  const { ready, error, snapshot, refresh } = useSetupChecklist();
  const [doctorRunning, setDoctorRunning] = useState(false);
  const [doctorRunState, setDoctorRunState] = useState<'idle' | 'success' | 'error'>('idle');
  const diagnosticAttentionSignals =
    snapshot?.diagnosticSignals.filter((signal) => signal.status === 'fail' || signal.status === 'warn') ?? [];

  const runDoctor = async () => {
    if (doctorRunning || !ready) return;
    setDoctorRunning(true);
    setDoctorRunState('idle');
    try {
      await refresh();
      setDoctorRunState('success');
    } catch {
      setDoctorRunState('error');
    } finally {
      setDoctorRunning(false);
    }
  };

  return (
    <SettingsPageFrame gap="gap-6">
      <SettingsPageHeader title={s.title} />

      {error ? (
        <p className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-fg" role="alert">
          {s.loadError}
        </p>
      ) : null}

      {!ready || !snapshot ? (
        <SettingsPageSkeleton sections={2} />
      ) : (
        <>
          <HealthBanner
            tier={snapshot.healthTier}
            issueCount={snapshot.issues.length}
            ready={ready}
            onRunDoctor={() => void runDoctor()}
            doctorRunning={doctorRunning}
            doctorRunState={doctorRunState}
          />

          <SettingsFormSection id="next-steps">
            <SettingsFormSectionHeader
              icon={snapshot.issues.length ? AlertTriangle : Activity}
              title={s.nextStepsTitle}
            />
            {snapshot.issues.length ? (
              <div className="mt-3 flex flex-col gap-1 [&>*]:rounded-lg [&>*]:bg-surface-base/45 [&>*]:px-3">
                {snapshot.issues.slice(0, 8).map((issue) => (
                  <IssueRow key={`${issue.source}:${issue.id}`} issue={issue} fixLabel={s.fixIssue} />
                ))}
              </div>
            ) : (
              <div className="mt-3 flex flex-col gap-1 [&>*]:bg-surface-base/45">
                {snapshot.readiness.map((item) => (
                  <ReadinessRow key={item.id} item={item} labels={s.readinessLabels} />
                ))}
              </div>
            )}
          </SettingsFormSection>

          {!isCloudModeEnabled() ? <RuntimeReadiness /> : null}
          {!isCloudModeEnabled() ? (
            <SettingsAdvancedGate>
              <SettingsFormSection>
                <SettingsFormSectionHeader icon={Stethoscope} title={s.diagnosticsTitle} />
                {diagnosticAttentionSignals.length ? (
                  <div className="mt-3 flex flex-col gap-1 [&>*]:rounded-lg [&>*]:bg-surface-base/45 [&>*]:px-3">
                    {diagnosticAttentionSignals.map((signal) => (
                      <DiagnosticSignalRow key={signal.id} signal={signal} fixLabel={s.fixIssue} />
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 py-2 text-sm text-fg-muted">
                    {snapshot.diagnosticSignals.length ? s.diagnosticsAllClear : s.diagnosticsEmpty}
                  </p>
                )}
              </SettingsFormSection>
            </SettingsAdvancedGate>
          ) : null}
        </>
      )}
    </SettingsPageFrame>
  );
}
