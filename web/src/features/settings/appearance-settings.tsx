import { lazy, Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { PreferenceSelectFields } from '@/components/shell/preference-select-fields';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import type { ReasoningLevel } from '@/features/chat/messages/messages.types';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import {
  predictionsEnabled, patchPredictions,
  normalizeActivityDetailDefault,
  patchActivityDetailDefault,
} from '@/features/settings/activity-detail-config-api';
import { SettingsAdvancedGate } from '@/features/settings/settings-advanced-gate';
import { SettingsGroup } from '@/features/settings/settings-group';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { UserAvatarField } from '@/features/settings/user-avatar-field';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { loadKeyboardShortcutsSettingsPanel } from '@/lib/route-preload';
import { useUiPreferencesStore } from '@/stores/ui-preferences-store';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { type ColorScheme, useThemeStore } from '@/stores/theme-store';

const KeyboardShortcutsSettingsPanel = lazy(() =>
  loadKeyboardShortcutsSettingsPanel().then((m) => ({ default: m.KeyboardShortcutsSettingsPanel })),
);

type AppearanceTab = 'preferences' | 'shortcuts';

/**
 * Mini chrome preview per globals.css tokens — left: light, right: dark for the same palette.
 */
const SCHEME_PREVIEW: Record<
  ColorScheme,
  { light: { canvas: string; panel: string; accent: string; fg: string; muted: string }; dark: { canvas: string; panel: string; accent: string; fg: string; muted: string } }
> = {
  default: {
    light: {
      canvas: '#F5F5F7',
      panel: '#FFFFFF',
      accent: '#2C5FE8',
      fg: '#141518',
      muted: '#E5E6EA',
    },
    dark: {
      canvas: '#141518',
      panel: '#1C1D22',
      accent: '#749AFF',
      fg: '#F3F4F6',
      muted: '#2F3239',
    },
  },
  emerald: {
    light: {
      canvas: '#EBF6EF',
      panel: '#FFFFFF',
      accent: '#087446',
      fg: '#052E16',
      muted: '#B8E4C7',
    },
    dark: {
      canvas: '#070D0A',
      panel: '#121A16',
      accent: '#3AD296',
      fg: '#D8FBE7',
      muted: '#1F4230',
    },
  },
  clay: {
    light: {
      canvas: '#F5EDE1',
      panel: '#FFFFFF',
      accent: '#6E502C',
      fg: '#141210',
      muted: '#DFD5C7',
    },
    dark: {
      canvas: '#0C1A1A',
      panel: '#172828',
      accent: '#FFB084',
      fg: '#FFF9EE',
      muted: '#294040',
    },
  },
  porcelain: {
    light: {
      canvas: '#F5EFE6',
      panel: '#FFFCF7',
      accent: '#8C4D3B',
      fg: '#352E2A',
      muted: '#DFD5CA',
    },
    dark: {
      canvas: '#211C19',
      panel: '#2B2420',
      accent: '#D8A38F',
      fg: '#F3EAE1',
      muted: '#4A3E35',
    },
  },
};

function SchemePreviewHalf({
  canvas,
  panel,
  accent,
  fg,
  muted,
}: {
  canvas: string;
  panel: string;
  accent: string;
  fg: string;
  muted: string;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-center gap-1 p-1.5" style={{ background: canvas }}>
      <div className="flex flex-col gap-0.5 rounded-sm p-1" style={{ backgroundColor: panel }}>
        <div className="flex items-center gap-1">
          <div className="size-1 shrink-0 rounded-full" style={{ backgroundColor: accent }} />
          <div className="h-1 min-w-0 flex-1 rounded-full" style={{ backgroundColor: fg, opacity: 0.85 }} />
        </div>
        <div className="h-1 w-2/3 max-w-[70%] rounded-full" style={{ backgroundColor: muted }} />
        <div className="size-1/2 max-w-[55%] rounded-full" style={{ backgroundColor: muted }} />
      </div>
    </div>
  );
}

/** Side-by-side light (left) and dark (right) samples for one color scheme. */
function SchemePreviewSwatch({ scheme }: { scheme: ColorScheme }) {
  const { light, dark } = SCHEME_PREVIEW[scheme];
  return (
    <div className="flex h-11 w-full overflow-hidden rounded-md">
      <SchemePreviewHalf {...light} />
      <div className="w-px shrink-0 bg-black/12 dark:bg-white/12" aria-hidden />
      <SchemePreviewHalf {...dark} />
    </div>
  );
}

const COLOR_SCHEME_OPTIONS: {
  value: ColorScheme;
  labelKey:
    | 'colorSchemeDefault'
    | 'colorSchemeLightGreen'
    | 'colorSchemeClay'
    | 'colorSchemePorcelain';
}[] = [
  { value: 'default', labelKey: 'colorSchemeDefault' },
  { value: 'porcelain', labelKey: 'colorSchemePorcelain' },
  { value: 'emerald', labelKey: 'colorSchemeLightGreen' },
  { value: 'clay', labelKey: 'colorSchemeClay' },
];

function ColorSchemeSelector() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const a = m.appearanceSettings;
  const colorScheme = useThemeStore((s) => s.colorScheme);
  const setColorScheme = useThemeStore((s) => s.setColorScheme);

  return (
    <div className="flex flex-col gap-3 px-4 py-3.5 sm:px-5 sm:py-4">
      <div className="min-w-0">
        <div className="text-sm font-medium text-fg">{a.colorSchemeTitle}</div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {COLOR_SCHEME_OPTIONS.map(({ value, labelKey }) => {
          const isSelected = colorScheme === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={isSelected}
              onClick={() => setColorScheme(value)}
              className={cn(
                'flex flex-col gap-2 rounded-xl bg-surface-hover/25 p-2.5 text-left transition-[background-color,box-shadow,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                interaction.pressCard,
                isSelected
                  ? 'bg-surface-active shadow-surface'
                  : 'hover:bg-surface-hover/60',
              )}
            >
              <SchemePreviewSwatch scheme={value} />
              <span
                className={cn(
                  'text-xs font-medium leading-none',
                  isSelected ? 'text-accent-fg' : 'text-fg-muted',
                )}
              >
                {a[labelKey]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ActivityDetailDefaultSection() {
  const language = useLocaleStore((s) => s.language);
  const a = messages(language).appearanceSettings;
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));
  const { data, isLoading } = useGatewayConfigSwr(hasToken);
  const configured = normalizeActivityDetailDefault(data?.payload?.config);
  const [level, setLevel] = useState<ReasoningLevel>(configured);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => setLevel(configured), [configured]);

  if (!hasToken) return null;

  const changeLevel = (next: ReasoningLevel) => {
    const previous = level;
    setLevel(next);
    setSaving(true);
    setError(false);
    void patchActivityDetailDefault(next)
      .catch(() => {
        setLevel(previous);
        setError(true);
      })
      .finally(() => setSaving(false));
  };

  return (
    <div className="flex flex-col gap-2 px-4 py-3.5 sm:px-5 sm:py-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div className="min-w-0 text-sm font-medium text-fg">{a.activityDetailDefaultTitle}</div>
        {isLoading ? (
          <Skeleton className="h-10 w-full rounded-lg sm:max-w-[11rem]" />
        ) : (
          <Select
            value={level}
            disabled={saving}
            onChange={(event) => changeLevel(event.target.value as ReasoningLevel)}
            triggerClassName="w-full sm:max-w-[11rem]"
          >
            <SelectOption value="off">{a.activityDetailLevels.off}</SelectOption>
            <SelectOption value="on">{a.activityDetailLevels.on}</SelectOption>
            <SelectOption value="stream">{a.activityDetailLevels.stream}</SelectOption>
          </Select>
        )}
      </div>
      <label className="flex items-center justify-between gap-3 text-sm text-fg">
        {language === 'zh' ? '输入预测（此网关所有设备）' : 'Composer predictions (all devices on this gateway)'}
        <input type="checkbox" checked={predictionsEnabled(data?.payload?.config)}
          disabled={saving || !data?.payload?.config} onChange={event => {
            setError(false);
            setSaving(true);
            void patchPredictions(event.target.checked).catch(() => setError(true)).finally(() => setSaving(false));
          }} />
      </label>
      {error || saving ? (
        <p className={cn('text-xs', error ? 'text-danger-fg' : 'text-fg-subtle')} role={error ? 'alert' : 'status'}>
          {error ? a.activityDetailSaveError : a.activityDetailSaving}
        </p>
      ) : null}
    </div>
  );
}

function DeveloperOptionsSection() {
  const language = useLocaleStore((s) => s.language);
  const a = messages(language).appearanceSettings;
  const showRawToolData = useUiPreferencesStore((s) => s.showRawToolData);
  const setShowRawToolData = useUiPreferencesStore((s) => s.setShowRawToolData);

  return (
    <div className="px-4 py-3.5 sm:px-5 sm:py-4">
      <label className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-fg">{a.showRawToolDataTitle}</div>
          <p className="text-xs text-fg-muted">{a.showRawToolDataDescription}</p>
        </div>
        <input
          type="checkbox"
          className="ui-checkbox"
          checked={showRawToolData}
          onChange={(e) => setShowRawToolData(e.target.checked)}
        />
      </label>
    </div>
  );
}

export function AppearanceSettingsPanel() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const a = m.appearanceSettings;
  const k = m.keyboardShortcutsSettings;
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab: AppearanceTab = searchParams.get('tab') === 'shortcuts' ? 'shortcuts' : 'preferences';

  const tabs: readonly PageTabItem<AppearanceTab>[] = [
    { id: 'preferences', label: language === 'zh' ? '偏好设置' : 'Preferences' },
    { id: 'shortcuts', label: k.pageTitle },
  ];

  const selectTab = (nextTab: AppearanceTab) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (nextTab === 'preferences') next.delete('tab');
      else next.set('tab', nextTab);
      return next;
    }, { replace: true });
  };

  return (
    <SettingsPageFrame gap="gap-6">
      <SettingsPageHeader title={a.pageTitle} />

      <PageTabs
        items={tabs}
        activeTab={activeTab}
        onChange={selectTab}
        ariaLabel={a.pageTitle}
        tabIdPrefix="appearance-tab"
        panelIdPrefix="appearance-panel"
      />

      {activeTab === 'shortcuts' ? (
        <div id="appearance-panel-shortcuts" role="tabpanel" aria-labelledby="appearance-tab-shortcuts">
          <Suspense
            fallback={(
              <div className="space-y-4" aria-busy="true">
                <Skeleton className="h-24 w-full rounded-xl" />
                <Skeleton className="h-44 w-full rounded-xl" />
              </div>
            )}
          >
            <KeyboardShortcutsSettingsPanel embedded />
          </Suspense>
        </div>
      ) : (
        <div id="appearance-panel-preferences" role="tabpanel" aria-labelledby="appearance-tab-preferences" className="flex flex-col gap-6">
          <SettingsGroup>
            <UserAvatarField />
            <PreferenceSelectFields variant="page" sections={['language']} />
          </SettingsGroup>

          <SettingsGroup>
            <PreferenceSelectFields variant="page" sections={['theme', 'font']} />
            <ColorSchemeSelector />
            <ActivityDetailDefaultSection />
          </SettingsGroup>

          <SettingsAdvancedGate>
            <SettingsGroup title={a.developerGroupTitle}>
              <DeveloperOptionsSection />
            </SettingsGroup>
          </SettingsAdvancedGate>
        </div>
      )}
    </SettingsPageFrame>
  );
}
