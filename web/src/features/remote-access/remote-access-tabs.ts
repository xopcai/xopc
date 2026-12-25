export const PRIMARY_REMOTE_ACCESS_TABS = [
  'guide',
  'p2p-link',
  'public',
  'more',
] as const;

export const SECONDARY_REMOTE_ACCESS_TABS = [
  'tailscale',
  'lan',
  'reverse-proxy',
  'ssh',
] as const;

export const REMOTE_ACCESS_TABS = [
  'guide',
  'p2p-link',
  'public',
  'more',
  'tailscale',
  'reverse-proxy',
  'ssh',
  'lan',
] as const;

export type PrimaryRemoteAccessTabId = (typeof PRIMARY_REMOTE_ACCESS_TABS)[number];
export type SecondaryRemoteAccessTabId = (typeof SECONDARY_REMOTE_ACCESS_TABS)[number];
export type RemoteAccessTabId = (typeof REMOTE_ACCESS_TABS)[number];

export function isSecondaryRemoteAccessTab(tab: RemoteAccessTabId): tab is SecondaryRemoteAccessTabId {
  return (SECONDARY_REMOTE_ACCESS_TABS as readonly string[]).includes(tab);
}

export function toPrimaryRemoteAccessTab(tab: RemoteAccessTabId): PrimaryRemoteAccessTabId {
  if (tab === 'more' || isSecondaryRemoteAccessTab(tab)) {
    return 'more';
  }
  return tab;
}

export function parseRemoteAccessTab(raw: string | null): RemoteAccessTabId {
  if (raw && (REMOTE_ACCESS_TABS as readonly string[]).includes(raw)) {
    return raw as RemoteAccessTabId;
  }
  return 'guide';
}
