import useSWR from 'swr';

import { useDesktopGatewayConnection } from '@/features/gateway/use-desktop-gateway-connection';
import {
  fetchCloudCompanionDevices,
  isCloudModeEnabled,
  type CloudCompanionDevice,
  type PairedCloudChromeDevice,
} from '@/lib/cloud-mode';
import { useGatewayStore } from '@/stores/gateway-store';

export const CLOUD_COMPANION_DEVICES_KEY = 'cloud-companion-devices';

const EMPTY_DEVICES: CloudCompanionDevice[] = [];
const EMPTY_CHROME: PairedCloudChromeDevice[] = [];

export function useCloudCompanionDevices(forceEnabled = false) {
  const storeCloudMode = useGatewayStore((s) => s.cloudMode);
  const { data: desktopConn } = useDesktopGatewayConnection();
  const cloudEnabled = forceEnabled || storeCloudMode || isCloudModeEnabled() || desktopConn?.mode === 'cloud';

  const swr = useSWR(
    cloudEnabled ? CLOUD_COMPANION_DEVICES_KEY : null,
    async () => {
      const res = await fetchCloudCompanionDevices();
      return res?.ok ? res : null;
    },
    {
      refreshInterval: 20_000,
      revalidateOnFocus: true,
      shouldRetryOnError: false,
    },
  );

  const devices = swr.data?.online ?? EMPTY_DEVICES;
  const pairedChrome = swr.data?.pairedChromeDevices ?? EMPTY_CHROME;

  return {
    cloudEnabled,
    devices,
    pairedChrome,
    isLoading: swr.isLoading,
    mutate: swr.mutate,
  };
}
