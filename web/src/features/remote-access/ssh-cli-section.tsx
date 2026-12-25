import { Terminal } from 'lucide-react';
import useSWR from 'swr';

import { CopyTextRow } from '@/components/ui/copy-text-row';
import { Skeleton } from '@/components/ui/skeleton';
import { RemoteAccessConnectionGuide } from '@/features/remote-access/remote-access-connection-guide';
import { fetchGatewayListener, GATEWAY_LISTENER_KEY } from '@/features/settings/gateway-config-api';
import {
  SettingsFormSection,
  SettingsFormSectionHeader,
} from '@/features/settings/settings-form-section';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

export function SshCliSection({ embedded = false }: { embedded?: boolean }) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const t = m.remoteAccess.ssh;
  const { data: listener, isLoading } = useSWR(GATEWAY_LISTENER_KEY, fetchGatewayListener);
  const localPort = 18790;
  const remotePort = listener?.port ?? localPort;
  const command = `xopc gateway ssh-tunnel --target user@your-host --local-port ${localPort} --remote-port ${remotePort}`;

  return (
    <>
      <SettingsFormSection>
        <SettingsFormSectionHeader icon={Terminal} title={t.title} subtitle={t.subtitle} />
        <div className="space-y-3">
          <p className="text-sm text-fg-muted">{t.hint}</p>
          {isLoading ? <Skeleton className="h-9 w-full" aria-busy="true" /> : (
            <CopyTextRow text={command} labels={{ copy: t.copy, copied: t.copied, copyFailed: m.clipboard.copyFailed }} />
          )}
          {!isLoading && !listener ? <p className="text-xs text-fg-subtle">{t.portFallback}</p> : null}
        </div>
      </SettingsFormSection>
      {embedded ? <RemoteAccessConnectionGuide method="ssh" addresses={[{ url: `http://127.0.0.1:${localPort}` }]} /> : null}
    </>
  );
}
