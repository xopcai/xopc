import { useEffect, useState } from 'react';
import { ProactivitySettingsSchema, type ProactivitySettings } from '@xopcai/gateway-contract';

import { PopoverSelect } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { SettingsGroup } from '@/features/settings/settings-group';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

function supportedTimezones(): string[] {
  try {
    return ['UTC', ...Intl.supportedValuesOf('timeZone')];
  } catch {
    return ['UTC', 'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Taipei', 'Asia/Tokyo',
      'Asia/Seoul', 'Asia/Singapore', 'Asia/Kolkata', 'Asia/Dubai', 'Europe/London',
      'Europe/Paris', 'Europe/Berlin', 'America/New_York', 'America/Chicago',
      'America/Denver', 'America/Los_Angeles', 'Australia/Sydney', 'Pacific/Auckland'];
  }
}

const browserTimezones = supportedTimezones();

export function ProactivitySetting({ zh }: { zh: boolean }) {
  const [settings, setSettings] = useState<ProactivitySettings>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [timezoneQuery, setTimezoneQuery] = useState('');
  const normalizedTimezoneQuery = timezoneQuery.trim().toLowerCase().replaceAll('_', ' ');
  const timezoneOptions = [...new Set([...browserTimezones, settings?.timezone].filter((value): value is string => Boolean(value)))].sort()
    .filter(timezone => timezone.replaceAll('_', ' ').toLowerCase().includes(normalizedTimezoneQuery))
    .map(timezone => ({ value: timezone, label: timezone.replaceAll('_', ' '), group: timezone.split('/')[0] }));
  useEffect(() => {
    let active = true;
    void fetchJson<{ ok: boolean; payload: unknown }>(apiUrl('/api/proactivity/settings')).then(response => {
      if (active && response.ok) setSettings(ProactivitySettingsSchema.parse(response.payload));
    }).catch(cause => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, []);
  async function save(patch: Partial<ProactivitySettings>) {
    if (!settings || busy) return;
    setBusy(true); setError('');
    try {
      const response = await fetchJson<{ ok: boolean; payload: unknown }>(apiUrl('/api/proactivity/settings'), {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...settings, ...patch }),
      });
      if (response.ok) setSettings(ProactivitySettingsSchema.parse(response.payload));
    } catch (cause) {
      setError(String(cause));
      const response = await fetchJson<{ ok: boolean; payload: unknown }>(apiUrl('/api/proactivity/settings')).catch(() => null);
      if (response?.ok) setSettings(ProactivitySettingsSchema.parse(response.payload));
    } finally { setBusy(false); }
  }
  const hourOptions = Array.from({ length: 24 }, (_, hour) => ({
    value: String(hour),
    label: `${String(hour).padStart(2, '0')}:00`,
  }));

  return (
    <SettingsGroup title={zh ? '主动联系' : 'Proactive messages'}>
      {!settings && !error ? (
        <div className="space-y-3 px-4 py-3.5 sm:px-5">
          <Skeleton className="h-10 w-full rounded-lg" />
          <Skeleton className="h-10 w-full rounded-lg" />
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>
      ) : settings ? (
        <>
          <div className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5 sm:px-5">
            <div className="min-w-0 flex-1 text-sm font-medium text-fg">{zh ? '主动方式' : 'Participation'}</div>
            <div className="min-w-0 shrink-0 sm:w-56">
              <PopoverSelect
                placeholder={zh ? '选择主动方式' : 'Choose participation'}
                ariaLabel={zh ? '主动方式' : 'Participation'}
                value={settings.mode}
                disabled={busy}
                allowEmpty={false}
                options={[
                  { value: 'off', label: zh ? '关闭主动联系' : 'Off' },
                  { value: 'follow_up', label: zh ? '仅明确跟进' : 'Requested follow-ups' },
                  { value: 'balanced', label: zh ? '适度主动' : 'Thoughtful participation' },
                ]}
                onChange={mode => void save({ mode: mode as ProactivitySettings['mode'] })}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5 sm:px-5">
            <div className="min-w-0 flex-1 text-sm font-medium text-fg">{zh ? '免打扰时段' : 'Quiet hours'}</div>
            <div className="flex shrink-0 items-center gap-2">
              <PopoverSelect
                placeholder={zh ? '开始' : 'From'}
                ariaLabel={zh ? '免打扰开始' : 'Quiet from'}
                value={String(settings.quietStart)}
                disabled={busy}
                allowEmpty={false}
                triggerClassName="w-[6.5rem]"
                options={hourOptions}
                onChange={hour => void save({ quietStart: Number(hour) })}
              />
              <span className="text-xs text-fg-subtle" aria-hidden>–</span>
              <PopoverSelect
                placeholder={zh ? '结束' : 'Until'}
                ariaLabel={zh ? '免打扰结束' : 'Quiet until'}
                value={String(settings.quietEnd)}
                disabled={busy}
                allowEmpty={false}
                triggerClassName="w-[6.5rem]"
                options={hourOptions}
                onChange={hour => void save({ quietEnd: Number(hour) })}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5 sm:px-5">
            <div className="min-w-0 flex-1 text-sm font-medium text-fg">{zh ? '时区' : 'Timezone'}</div>
            <div className="min-w-0 shrink-0 sm:w-56">
              <PopoverSelect
                placeholder={zh ? '选择时区' : 'Choose timezone'}
                ariaLabel={zh ? '时区' : 'Timezone'}
                value={settings.timezone}
                selectedLabel={settings.timezone.replaceAll('_', ' ')}
                options={timezoneOptions}
                disabled={busy}
                allowEmpty={false}
                searchPlaceholder={zh ? '搜索时区或城市' : 'Search timezone or city'}
                searchValue={timezoneQuery}
                onSearchChange={setTimezoneQuery}
                statusMessage={timezoneOptions.length ? undefined : zh ? '没有匹配的时区' : 'No matching timezones'}
                onChange={timezone => {
                  setTimezoneQuery('');
                  if (timezone !== settings.timezone) void save({ timezone });
                }}
              />
            </div>
          </div>
        </>
      ) : null}
      {error && <p role="alert" className="px-4 py-2.5 text-xs text-danger-fg sm:px-5">{error}</p>}
    </SettingsGroup>
  );
}
