import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface ChannelStatus {
  name: string;
  enabled: boolean;
  connected: boolean;
  connecting?: boolean;
  reconnectRequired?: boolean;
  connectionIssue?: 'credentials_rejected' | 'connection_rejected' | 'retrying';
  connectionIssueAccountId?: string;
}

export async function getChannels(): Promise<ChannelStatus[]> {
  const result = await fetchJson<{ ok: boolean; payload: { channels: ChannelStatus[] } }>(
    apiUrl('/api/channels/status'),
  );
  return result.payload?.channels || [];
}
