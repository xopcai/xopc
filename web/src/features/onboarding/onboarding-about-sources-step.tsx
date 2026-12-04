import {
  BookOpenText,
  Check,
  CheckCircle2,
  FolderPlus,
  Lock,
  Plus,
  StickyNote,
  X,
} from 'lucide-react';

import { Loopi } from '@/components/brand/loopi';
import { Skeleton } from '@/components/ui/skeleton';
import { ConnectorLogo } from '@/features/connectors/components/connector-logo';
import { buildInitialDraft, type InstallDraft } from '@/features/connectors/components/install-connector-draft';
import type { ConnectorDefinition, ConnectorInstance } from '@/features/connectors/connectors-api';
import type { DeepUnderstandingPhase, LocalSourcePreview } from '@/features/work-discovery/api';
import {
  UnderstandingSourceConvergence,
  type UnderstandingSignal,
} from '@/features/work-discovery/understanding-source-convergence';
import { cn } from '@/lib/cn';
import type { ElectronUnderstandingSourceDefinition } from '@/types/electron';

import {
  compactPath,
  isConnectorConnected,
  phaseCenterLabel,
  SOURCE_META,
  sourceLabel,
  sourcePlatformHint,
  type HostPlatform,
} from './onboarding-understanding-meta';

export const QUICK_ROLE_OPTIONS = [
  { id: 'engineering', zh: '工程研发', en: 'Engineering' },
  { id: 'product_design', zh: '产品设计', en: 'Product & Design' },
  { id: 'operations', zh: '运营与市场', en: 'Ops & Marketing' },
  { id: 'research_writing', zh: '研究与写作', en: 'Research & Writing' },
  { id: 'founder_mgmt', zh: '创业与管理', en: 'Founder & Leadership' },
  { id: 'personal', zh: '个人效率', en: 'Personal Productivity' },
] as const;

export const QUICK_GOAL_OPTIONS = [
  { id: 'tasks_projects', zh: '任务与项目跟进', en: 'Track tasks & projects' },
  { id: 'notes_meetings', zh: '会议笔记与整理', en: 'Capture notes & meetings' },
  { id: 'coding_research', zh: '写代码与技术调研', en: 'Code & technical research' },
  { id: 'calendar_reminders', zh: '日程规划与提醒', en: 'Schedule & reminders' },
  { id: 'automations', zh: '定时简报与自动化', en: 'Scheduled briefs & automations' },
] as const;

export function OnboardingAboutSourcesStep({
  zh,
  loadingLocalSources,
  detectedTier1,
  previewMap,
  selectedTier1,
  hostPlatform,
  customNoteDirs,
  tier2Sources,
  selectedTier2,
  connectors,
  instanceByConnectorId,
  connectedRemoteCount,
  sessionConnectedCount,
  quickRole = '',
  quickGoals = [],
  onSelectQuickRole,
  onToggleQuickGoal,
  onOpenNotesFolderPicker,
  onToggleTier1,
  onToggleTier2,
  onRemoveCustomNoteDir,
  onOpenInstallConnector,
}: {
  zh: boolean;
  loadingLocalSources: boolean;
  detectedTier1: readonly string[];
  previewMap: Map<string, LocalSourcePreview>;
  selectedTier1: Set<string>;
  hostPlatform: HostPlatform;
  customNoteDirs: string[];
  tier2Sources: ElectronUnderstandingSourceDefinition[];
  selectedTier2: Set<string>;
  connectors: ConnectorDefinition[];
  instanceByConnectorId: Map<string, ConnectorInstance>;
  connectedRemoteCount: number;
  sessionConnectedCount: number;
  quickRole?: string;
  quickGoals?: readonly string[];
  onSelectQuickRole?: (role: string) => void;
  onToggleQuickGoal?: (goal: string) => void;
  onOpenNotesFolderPicker: () => void;
  onToggleTier1: (sourceId: string) => void;
  onToggleTier2: (sourceId: string) => void;
  onRemoveCustomNoteDir: (dir: string) => void;
  onOpenInstallConnector: (draft: InstallDraft) => void;
}) {
  return (
    <section className="space-y-7" aria-label={zh ? '认识你' : 'Get to know you'}>
      <div className="flex flex-col items-center text-center">
        <Loopi variant="avatar" className="mb-3.5 size-14" />
        <h1 className="text-[1.625rem] font-semibold tracking-[-0.03em] text-fg">
          {zh ? '认识你' : 'Get to know you'}
        </h1>
        <p className="mt-1 text-sm text-fg-muted">
          {zh ? '选择要了解的来源' : 'Choose what to learn from.'}
        </p>
      </div>

      <div className="xopc-apple-card space-y-2" style={{ animationDelay: '20ms' }}>
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-medium tracking-[0.02em] text-fg-subtle">
            {zh ? '快速介绍自己（可选，无需本地授权）' : 'Quick intro (optional, no folder access needed)'}
          </span>
        </div>
        <div className="space-y-3 rounded-2xl border border-edge/80 bg-surface-panel/95 p-3.5 shadow-surface">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-fg-muted">
              {zh ? '你的主要角色' : 'Your role'}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_ROLE_OPTIONS.map((opt) => {
                const label = zh ? opt.zh : opt.en;
                const active = quickRole === label;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectQuickRole?.(active ? '' : label)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]',
                      active
                        ? 'border-accent/60 bg-accent-soft text-accent-fg'
                        : 'border-edge bg-surface-base/60 text-fg-muted hover:border-edge-strong hover:text-fg',
                    )}
                  >
                    <span>{label}</span>
                    {active ? <Check className="xopc-check-pop size-3" aria-hidden /> : null}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-fg-muted">
              {zh ? '最想先让助理帮你做什么' : 'What would you like help with first'}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_GOAL_OPTIONS.map((opt) => {
                const label = zh ? opt.zh : opt.en;
                const active = quickGoals.includes(label);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onToggleQuickGoal?.(label)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]',
                      active
                        ? 'border-accent/60 bg-accent-soft text-accent-fg'
                        : 'border-edge bg-surface-base/60 text-fg-muted hover:border-edge-strong hover:text-fg',
                    )}
                  >
                    <span>{label}</span>
                    {active ? <Check className="xopc-check-pop size-3" aria-hidden /> : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="xopc-apple-card space-y-2" style={{ animationDelay: '35ms' }}>
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-medium tracking-[0.02em] text-fg-subtle">
            {zh ? '本机来源' : 'On this device'}
          </span>
          <button
            type="button"
            onClick={onOpenNotesFolderPicker}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-fg-muted transition-colors hover:text-fg"
          >
            <FolderPlus className="size-3" aria-hidden />
            <span>{zh ? '添加目录' : 'Add folder'}</span>
          </button>
        </div>

        <div className="overflow-hidden rounded-2xl border border-edge/80 bg-surface-panel/95 shadow-surface">
          {loadingLocalSources ? (
            <div className="space-y-2 p-3" aria-busy>
              <Skeleton className="h-11 rounded-xl" />
              <Skeleton className="h-11 rounded-xl" />
            </div>
          ) : (
            <div className="divide-y divide-edge-subtle">
              {detectedTier1.length > 0 ? (
                detectedTier1.map((sourceId) => {
                  const meta = SOURCE_META[sourceId];
                  if (!meta) return null;
                  const Icon = meta.icon;
                  const preview = previewMap.get(sourceId);
                  const checked = selectedTier1.has(sourceId);
                  const platformHint = sourcePlatformHint(sourceId, hostPlatform, zh);
                  const metric = preview?.summary
                    ? `${preview.summary} · ${preview.itemCount}`
                    : (preview?.itemCount
                      ? (platformHint ? `${platformHint} · ${preview.itemCount}` : `${preview.itemCount}`)
                      : (platformHint ?? ''));
                  return (
                    <button
                      key={sourceId}
                      type="button"
                      onClick={() => onToggleTier1(sourceId)}
                      aria-pressed={checked}
                      className="flex w-full items-center gap-3.5 px-4 py-3 text-left transition-colors duration-150 hover:bg-surface-hover/45 active:scale-[0.995]"
                    >
                      <span className={cn(
                        'flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors duration-200',
                        checked ? 'bg-surface-inset text-fg' : 'bg-surface-inset/55 text-fg-subtle',
                      )}>
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <span className={cn(
                        'min-w-0 flex-1 truncate text-[13.5px] font-medium transition-colors',
                        checked ? 'text-fg' : 'text-fg-muted',
                      )}>
                        {zh ? meta.zh : meta.en}
                      </span>
                      {metric ? (
                        <span className="shrink-0 text-xs text-fg-subtle">{metric}</span>
                      ) : null}
                      <span className={cn(
                        'flex size-[18px] shrink-0 items-center justify-center rounded-full border transition-colors duration-200',
                        checked ? 'xopc-check-pop border-accent bg-accent text-on-accent' : 'border-edge-strong bg-transparent',
                      )}>
                        {checked ? <Check className="size-2.5 stroke-[2.6]" aria-hidden /> : null}
                      </span>
                    </button>
                  );
                })
              ) : (
                <div className="px-4 py-4 text-center text-xs text-fg-subtle">
                  {zh ? '暂未发现本地笔记' : 'No local notes detected yet'}
                </div>
              )}

              {hostPlatform !== 'darwin'
                && !previewMap.get('local-obsidian')?.detected
                && !previewMap.get('local-markdown-notes')?.detected
                && customNoteDirs.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenNotesFolderPicker}
                  className="flex w-full items-center gap-3.5 px-4 py-3 text-left transition-colors duration-150 hover:bg-surface-hover/45 active:scale-[0.995]"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-inset text-fg-muted">
                    <BookOpenText className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-fg">
                    {zh ? '添加笔记或 Obsidian 目录' : 'Add notes or Obsidian vault'}
                  </span>
                  <span className="shrink-0 text-xs text-fg-subtle">
                    {hostPlatform === 'win32'
                      ? (zh ? 'OneDrive · 自定义盘符' : 'OneDrive · Custom drive')
                      : 'Markdown · Org · Logseq'}
                  </span>
                </button>
              ) : null}

              {customNoteDirs.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 bg-surface-base/40 px-4 py-2.5">
                  {customNoteDirs.map((dir) => (
                    <span
                      key={dir}
                      className="inline-flex items-center gap-1 rounded-full border border-edge bg-surface-panel px-2.5 py-0.5 text-[11px] text-fg-muted"
                    >
                      <span className="max-w-[14rem] truncate">{compactPath(dir)}</span>
                      <button
                        type="button"
                        onClick={() => onRemoveCustomNoteDir(dir)}
                        aria-label={zh ? '移除目录' : 'Remove directory'}
                        className="hover:text-fg"
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}

              {hostPlatform === 'darwin' && tier2Sources.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2 bg-surface-base/35 px-4 py-3">
                  <span className="mr-1 text-[11px] font-medium text-fg-subtle">Apple</span>
                  {tier2Sources.map((source) => {
                    const meta = SOURCE_META[source.id];
                    const Icon = meta?.icon ?? StickyNote;
                    const checked = selectedTier2.has(source.id);
                    return (
                      <button
                        key={source.id}
                        type="button"
                        onClick={() => onToggleTier2(source.id)}
                        aria-pressed={checked}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]',
                          checked
                            ? 'border-accent/60 bg-accent-soft text-accent-fg'
                            : 'border-edge bg-surface-panel text-fg-muted hover:border-edge-strong hover:text-fg',
                        )}
                      >
                        <Icon className="size-3.5" aria-hidden />
                        <span>{sourceLabel(source.id, zh)}</span>
                        {checked ? <Check className="xopc-check-pop size-3" aria-hidden /> : <Lock className="size-2.5 opacity-55" aria-hidden />}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <div className="xopc-apple-card space-y-2" style={{ animationDelay: '85ms' }}>
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-medium tracking-[0.02em] text-fg-subtle">
            {zh ? '云端服务' : 'Cloud services'}
          </span>
          {connectedRemoteCount > 0 ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-success">
              <CheckCircle2 className="size-3" aria-hidden />
              <span>
                {sessionConnectedCount > 0
                  ? (zh ? `已连接 ${connectedRemoteCount} · 同步中` : `${connectedRemoteCount} connected · Syncing`)
                  : (zh ? `已连接 ${connectedRemoteCount}` : `${connectedRemoteCount} connected`)}
              </span>
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2 rounded-2xl border border-edge/80 bg-surface-panel/95 p-3.5 shadow-surface">
          {connectors.slice(0, 5).map((connector) => {
            const connected = isConnectorConnected(instanceByConnectorId.get(connector.id));
            return (
              <button
                key={connector.id}
                type="button"
                onClick={() => {
                  if (!connected) onOpenInstallConnector(buildInitialDraft(connector));
                }}
                className={cn(
                  'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]',
                  connected
                    ? 'border-success/35 bg-success-soft/55 text-fg'
                    : 'border-edge bg-surface-base/60 text-fg hover:border-edge-strong hover:bg-surface-hover/55',
                )}
              >
                <ConnectorLogo connector={connector} size="sm" className="size-4 rounded" />
                <span>{connector.displayName}</span>
                {connected ? (
                  <Check className="xopc-check-pop size-3 text-success" aria-hidden />
                ) : (
                  <Plus className="size-3 text-fg-subtle" aria-hidden />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function OnboardingAboutAnalyzingStep({
  zh,
  phase,
  signals,
}: {
  zh: boolean;
  phase: DeepUnderstandingPhase;
  signals: UnderstandingSignal[];
}) {
  return (
    <section className="flex flex-col items-center py-6 text-center" aria-live="polite">
      <h2 className="text-[1.5rem] font-semibold tracking-[-0.03em] text-fg">
        {zh ? '正在认识你' : 'Getting to know you'}
      </h2>
      <p className="mt-1.5 text-xs text-fg-muted">
        {zh ? '分析在后台进行，随时可去下一步' : 'Continues in the background.'}
      </p>
      <UnderstandingSourceConvergence
        signals={signals}
        ariaLabel={phaseCenterLabel(phase, zh)}
        centerLabel={phaseCenterLabel(phase, zh)}
      />
    </section>
  );
}
