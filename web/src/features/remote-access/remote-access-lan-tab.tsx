import { ArrowRight, RefreshCw, Server } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { PopoverSelect } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { RemoteAccessConnectionGuide } from '@/features/remote-access/remote-access-connection-guide';
import { fetchGatewayListener, GATEWAY_LISTENER_KEY, type GatewayCorsOriginCandidate } from '@/features/settings/gateway-config-api';
import {
  SettingsFormSection,
  SettingsFormSectionHeader,
} from '@/features/settings/settings-form-section';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { cn } from '@/lib/cn';

function LanConnection({ candidates }: { candidates: GatewayCorsOriginCandidate[] }) {
  const language = useLocaleStore((s) => s.language);
  const lan = messages(language).remoteAccess.lan;
  const [selectedUrl, setSelectedUrl] = useState('');
  const address = candidates.find(({ url }) => url === selectedUrl) ?? candidates[0];
  if (!address) return null;

  return (
    <RemoteAccessConnectionGuide
      method="lan"
      addresses={[{ url: address.url, label: lan.address }]}
      addressPicker={candidates.length > 1 ? (
        <PopoverSelect
          ariaLabel={lan.chooseAddress}
          placeholder={lan.chooseAddress}
          value={address.url}
          options={candidates.map(({ url, address, interfaceName }) => ({ value: url, label: `${address} · ${interfaceName}` }))}
          allowEmpty={false}
          onChange={setSelectedUrl}
        />
      ) : undefined}
    />
  );
}

export function RemoteAccessLanTab() {
  const language = useLocaleStore((s) => s.language);
  const lan = messages(language).remoteAccess.lan;
  const { data, error, isLoading, isValidating, mutate } = useSWR(GATEWAY_LISTENER_KEY, fetchGatewayListener);
  const candidates = error ? [] : data?.lanCandidates ?? [];
  const status = error ? 'failed'
    : candidates.length > 0 ? 'listening'
    : !data ? 'unavailable'
    : data.localOnly && data.configuredForLan ? 'restart'
    : data.localOnly ? 'localOnly'
    : 'noAddress';
  const configureLabel = status === 'localOnly' || status === 'noAddress' ? lan.configure : lan.link;

  return (
    <div className="flex flex-col gap-4">
      <SettingsFormSection>
        <SettingsFormSectionHeader icon={Server} title={lan.title} subtitle={lan.subtitle} />
        <div className="space-y-3">
          <div role="status" aria-busy={isLoading}>
            {isLoading ? <div className="space-y-2"><Skeleton className="h-4 w-28" /><Skeleton className="h-4 w-2/3" /></div> : (
              <>
                <p className={cn('text-sm font-medium text-fg', status === 'listening' && 'text-success-fg', status === 'restart' && 'text-warning-fg')}>
                  {lan.status[status].title}
                </p>
                {status === 'listening' ? null : <p className="mt-1 text-sm text-fg-muted">{lan.status[status].detail}</p>}
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant={candidates.length > 0 ? 'secondary' : 'primary'}>
              <Link to="/settings/gateway?tab=network&edit=listener">
                {isLoading ? lan.link : configureLabel}<ArrowRight className="size-4" aria-hidden />
              </Link>
            </Button>
            <Button variant="ghost" disabled={isValidating} onClick={() => void mutate().catch(() => {})}>
              <RefreshCw className={cn('size-4', isValidating && 'animate-spin motion-reduce:animate-none')} aria-hidden />
              {lan.checkAgain}
            </Button>
          </div>
        </div>
      </SettingsFormSection>
      {candidates.length > 0 ? <LanConnection candidates={candidates} /> : null}
    </div>
  );
}
