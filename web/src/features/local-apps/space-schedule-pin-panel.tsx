import { CalendarClock, Pin, Smartphone, Trash2 } from 'lucide-react';
import { useState } from 'react';
import useSWR from 'swr';

import type { ReplaceableMobileTab, SpaceVisibilitySchedule } from '@xopcai/gateway-contract';
import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { getSpacesLayout, patchSpacesLayout } from './api';

const WEEKDAY_LABELS_ZH = ['日', '一', '二', '三', '四', '五', '六'];
const WEEKDAY_LABELS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const TAB_LABELS: Record<ReplaceableMobileTab, { zh: string; en: string }> = {
  conversations: { zh: '对话', en: 'Chats' },
  workbench: { zh: '工作台', en: 'Work' },
  notes: { zh: '笔记', en: 'Notes' },
  library: { zh: '资料库', en: 'Library' },
};

function formatMinute(minute: number): string {
  const h = Math.floor(minute / 60).toString().padStart(2, '0');
  const m = (minute % 60).toString().padStart(2, '0');
  return `${h}:${m}`;
}

export function SpaceSchedulePinPanel({
  extensionId,
  zh,
}: {
  extensionId: string;
  zh: boolean;
}) {
  const { data: layout, isLoading, mutate } = useSWR('spaces-layout', getSpacesLayout);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [weekdays, setWeekdays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [startHour, setStartHour] = useState('9');
  const [endHour, setEndHour] = useState('18');

  if (isLoading || !layout) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-20 rounded-lg" />
        <Skeleton className="h-28 rounded-lg" />
      </div>
    );
  }

  const isDesktopPinned = layout.desktopPins.includes(extensionId);
  const mobileEntry = layout.mobilePins.find((item) => item.extensionId === extensionId);
  const schedules = layout.schedules[extensionId] ?? [];

  async function applyPatch(patch: Parameters<typeof patchSpacesLayout>[0]) {
    setSaving(true);
    setError(null);
    try {
      const updated = await patchSpacesLayout(patch);
      await mutate(updated, { revalidate: false });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  function onToggleDesktopPin() {
    const next = isDesktopPinned
      ? layout!.desktopPins.filter((id) => id !== extensionId)
      : [...layout!.desktopPins, extensionId];
    void applyPatch({ desktopPins: next });
  }

  function onSetMobilePin(slotValue: string) {
    const withoutCurrent = layout!.mobilePins.filter((item) => item.extensionId !== extensionId);
    if (slotValue === 'none') {
      void applyPatch({ mobilePins: withoutCurrent });
      return;
    }
    const slot = slotValue === '1' ? 1 : 0;
    const withoutSlot = withoutCurrent.filter((item) => item.slot !== slot);
    void applyPatch({
      mobilePins: [...withoutSlot, { slot, extensionId, mode: schedules.length > 0 ? 'scheduled' : 'fixed' }],
    });
  }

  function onChangeReplacedTab(index: number, tab: ReplaceableMobileTab) {
    const next = [...layout!.replacedMobileTabs];
    next[index] = tab;
    void applyPatch({ replacedMobileTabs: next });
  }

  function onAddSchedule() {
    const startMinute = Math.max(0, Math.min(23, Number(startHour))) * 60;
    const endMinute = Math.max(startMinute + 60, Math.min(24, Number(endHour)) * 60);
    const nextRule: SpaceVisibilitySchedule = {
      id: `rule-${Date.now()}`,
      enabled: true,
      weekdays: weekdays.length ? weekdays : [1, 2, 3, 4, 5],
      startMinute,
      endMinute,
      priorityOnAttention: true,
    };
    void applyPatch({
      schedules: {
        ...layout!.schedules,
        [extensionId]: [...schedules, nextRule],
      },
    });
  }

  function onRemoveSchedule(ruleId: string) {
    void applyPatch({
      schedules: {
        ...layout!.schedules,
        [extensionId]: schedules.filter((rule) => rule.id !== ruleId),
      },
    });
  }

  return (
    <div className="space-y-5">
      <div className="space-y-2.5">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
          <Pin className="size-3.5 text-accent" />
          {zh ? '桌面侧栏固定' : 'Desktop sidebar pin'}
        </h3>
        <Button
          type="button"
          variant={isDesktopPinned ? 'primary' : undefined}
          className="h-8 w-full text-xs"
          disabled={saving}
          onClick={onToggleDesktopPin}
        >
          {isDesktopPinned ? (zh ? '已固定到桌面侧栏（点击取消）' : 'Pinned to desktop sidebar') : (zh ? '固定到桌面侧栏' : 'Pin to desktop sidebar')}
        </Button>
      </div>

      <div className="space-y-2.5 border-t border-edge-subtle pt-4">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
          <Smartphone className="size-3.5 text-accent" />
          {zh ? '手机底栏远程编排（最多 2 槽）' : 'Mobile bottom bar pins (max 2)'}
        </h3>
        <p className="text-[11px] leading-4 text-fg-muted">
          {zh
            ? 'Ada 永久锁定第 1 槽；Pin Space 到手机底栏时，被替换的原生入口会自动升至手机侧栏顶部。'
            : 'Ada stays locked in slot 1. Replaced native tabs automatically move to the top of the mobile sidebar.'}
        </p>
        <Select
          aria-label={zh ? '手机底栏槽位' : 'Mobile bottom bar slot'}
          value={mobileEntry ? String(mobileEntry.slot) : 'none'}
          onChange={(event) => onSetMobilePin(event.target.value)}
        >
          <SelectOption value="none">{zh ? '未固定到底栏（仅在侧栏）' : 'Sidebar only (not pinned)'}</SelectOption>
          <SelectOption value="0">{zh ? '手机底栏 · 自定义槽位 1' : 'Mobile bottom bar · Custom slot 1'}</SelectOption>
          <SelectOption value="1">{zh ? '手机底栏 · 自定义槽位 2' : 'Mobile bottom bar · Custom slot 2'}</SelectOption>
        </Select>

        {layout.replacedMobileTabs.length > 0 ? (
          <div className="space-y-2 rounded-lg bg-surface-inset p-2.5">
            <p className="text-[11px] font-medium text-fg">
              {zh ? '被替换移入侧栏的原生 Tab' : 'Native tabs moved to sidebar'}
            </p>
            {layout.replacedMobileTabs.map((tab, index) => (
              <Select
                key={index}
                aria-label={`${zh ? '替换槽位' : 'Replaced tab'} ${index + 1}`}
                value={tab}
                onChange={(event) => onChangeReplacedTab(index, event.target.value as ReplaceableMobileTab)}
              >
                {(['library', 'notes', 'workbench', 'conversations'] as ReplaceableMobileTab[]).map((candidate) => (
                  <SelectOption key={candidate} value={candidate}>
                    {zh ? TAB_LABELS[candidate].zh : TAB_LABELS[candidate].en}
                  </SelectOption>
                ))}
              </Select>
            ))}
          </div>
        ) : null}
      </div>

      <div className="space-y-2.5 border-t border-edge-subtle pt-4">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
          <CalendarClock className="size-3.5 text-accent" />
          {zh ? '场景与时段自动显隐调度' : 'Contextual visibility schedule'}
        </h3>
        {schedules.length ? (
          <ul className="space-y-1.5">
            {schedules.map((rule) => (
              <li key={rule.id} className="flex items-center justify-between gap-2 rounded-lg border border-edge-subtle bg-surface-base px-2.5 py-2 text-[11px]">
                <span className="truncate text-fg">
                  {rule.weekdays.map((d) => (zh ? WEEKDAY_LABELS_ZH[d] : WEEKDAY_LABELS_EN[d])).join(' ')} · {formatMinute(rule.startMinute)}–{formatMinute(rule.endMinute)}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveSchedule(rule.id)}
                  className="rounded p-1 text-fg-subtle hover:bg-surface-hover hover:text-danger"
                  aria-label={zh ? '移除规则' : 'Remove rule'}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[11px] text-fg-muted">{zh ? '暂无定时规则，始终按手动固定状态显示。' : 'No schedule rules yet.'}</p>
        )}

        <div className="flex flex-wrap gap-1">
          {[0, 1, 2, 3, 4, 5, 6].map((day) => {
            const active = weekdays.includes(day);
            return (
              <button
                key={day}
                type="button"
                onClick={() =>
                  setWeekdays((prev) =>
                    prev.includes(day) ? prev.filter((item) => item !== day) : [...prev, day].sort(),
                  )
                }
                className={`h-7 min-w-7 rounded-md px-1.5 text-[11px] font-medium transition-colors ${
                  active ? 'bg-accent text-on-accent' : 'bg-surface-inset text-fg-muted hover:bg-surface-hover'
                }`}
              >
                {zh ? WEEKDAY_LABELS_ZH[day] : WEEKDAY_LABELS_EN[day]}
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Select aria-label={zh ? '开始时间' : 'Start hour'} value={startHour} onChange={(event) => setStartHour(event.target.value)}>
            {Array.from({ length: 24 }).map((_, h) => (
              <SelectOption key={h} value={String(h)}>{`${String(h).padStart(2, '0')}:00`}</SelectOption>
            ))}
          </Select>
          <Select aria-label={zh ? '结束时间' : 'End hour'} value={endHour} onChange={(event) => setEndHour(event.target.value)}>
            {Array.from({ length: 24 }).map((_, i) => (
              <SelectOption key={i + 1} value={String(i + 1)}>{`${String(i + 1).padStart(2, '0')}:00`}</SelectOption>
            ))}
          </Select>
        </div>
        <Button type="button" variant="ghost" className="h-8 w-full text-xs" disabled={saving} onClick={onAddSchedule}>
          {zh ? '添加时段规则' : 'Add schedule rule'}
        </Button>
      </div>

      {error ? <p className="text-xs text-danger" role="alert">{error}</p> : null}
    </div>
  );
}
