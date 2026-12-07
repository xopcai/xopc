export type P2pLinkState = 'stopped' | 'starting' | 'running' | 'reconnecting' | 'error';

export type P2pPeerPathKind =
  | 'direct_lan'
  | 'direct_ipv6'
  | 'direct_ipv4'
  | 'relay'
  | 'unknown';

export type P2pPeerPathEntry = {
  kind: P2pPeerPathKind;
  selected: boolean;
  remote_addr: string;
  rtt_ms: number;
};

export type P2pPeerPathSnapshot = {
  remote_endpoint_id: string;
  selected_kind: P2pPeerPathKind;
  selected_remote_addr: string | null;
  rtt_ms: number | null;
  paths: P2pPeerPathEntry[];
};

export type P2pLinkPeerBinding = {
  deviceId: string;
  endpointId: string;
  boundAt: string;
};

export type P2pLinkStatus = {
  enabled: boolean;
  state: P2pLinkState;
  endpointId: string | null;
  relayUrls: string[];
  discoveryUrl: string | null;
  disableRelays: boolean;
  pid: number | null;
  startedAt: string | null;
  lastError: string | null;
  allowedPeerCount: number;
  activePeers: P2pPeerPathSnapshot[];
  binaryAvailable: boolean;
  config: {
    autoStart: boolean;
    relayUrls: string[];
    discoveryUrl: string;
    disableRelays: boolean;
  };
};

export type P2pLinkServiceConfig = {
  enabled: boolean;
  autoStart: boolean;
  relayUrls: string[];
  discoveryUrl: string;
  disableRelays: boolean;
  gatewayHost?: string;
  keyPath?: string;
  peersPath?: string;
  binaryPath?: string;
};
