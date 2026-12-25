import { useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { ManagedDevice } from './management-api';

interface DeviceAuthorization {
  id: string;
  conversationId: string;
  targetEndpointId: string;
  toolName: string;
  expiresAt: number;
  state: string;
}

async function grantRequest(method = 'GET', id?: string): Promise<DeviceAuthorization[]> {
  const response = await apiFetch(apiUrl('/api/endpoint-tools/target-authorizations' + (id ? '/' + encodeURIComponent(id) : '')), {
    method,
  });
  if (!response.ok) throw new Error(response.status === 403 ? 'owner' : 'unavailable');
  const result = await response.json();
  return result.payload;
}

/** Shows only currently active one-time cross-device grants so the owner can inspect or revoke them; new requests are approved inline in chat. */
export function DeviceAuthorizationPanel({ devices, zh }: { devices: ManagedDevice[]; zh: boolean }) {
  const grants = useSWR<DeviceAuthorization[]>('device-single-call-grants', () => grantRequest(), {
    refreshInterval: 5000,
    shouldRetryOnError: false,
  });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const active = grants.data ?? [];
  if (grants.error || active.length === 0) return null;

  return (
    <section className="mb-5 rounded-xl border border-edge bg-surface-base p-4">
      <h3 className="font-semibold text-fg">{zh ? '进行中的跨设备单次授权' : 'Active single-call device authorizations'}</h3>
      <p className="mt-1 text-sm text-fg-muted">
        {zh
          ? '跨设备定位会在对话中按需就地授权；下方仅显示当前生效中的单次授权，可随时撤销。'
          : 'Cross-device location requests are approved inline in chat. Active one-time grants appear here until used, expired, or revoked.'}
      </p>
      <div className="mt-3 space-y-2">
        {active.map(grant => {
          const deviceName = devices.find(device => device.endpoints.some(endpoint => endpoint.endpointId === grant.targetEndpointId))?.displayName
            ?? (zh ? '设备' : 'Device');
          return (
            <div key={grant.id} className="flex items-center justify-between gap-2 text-sm text-fg-muted">
              <span>
                {deviceName} · {grant.state === 'running' ? (zh ? '执行中' : 'Running') : (zh ? '等待本次调用' : 'Awaiting one call')}
              </span>
              <Button
                disabled={busyId !== null}
                onClick={() => {
                  setBusyId(grant.id);
                  setFailed(false);
                  void grantRequest('DELETE', grant.id)
                    .then(() => grants.mutate())
                    .catch(() => setFailed(true))
                    .finally(() => setBusyId(null));
                }}
              >
                {zh ? '撤销' : 'Revoke'}
              </Button>
            </div>
          );
        })}
      </div>
      {failed ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {zh ? '撤销授权失败，请重试。' : 'Failed to revoke authorization. Try again.'}
        </p>
      ) : null}
    </section>
  );
}
