import { networkInterfaces } from 'node:os';

/** True when the bind address is local-only (127.x, localhost, ::1). */
export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) {
    return true;
  }
  const normalized = host.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1'
  );
}

/** True when the gateway listens on all interfaces. */
export function isAllInterfacesHost(host: string | undefined): boolean {
  if (!host) {
    return false;
  }
  const normalized = host.trim();
  return normalized === '0.0.0.0' || normalized === '::' || normalized === '*';
}

export type LanGatewayCandidate = {
  url: string;
  address: string;
  interfaceName: string;
};

/** Non-internal IPv4 addresses that can serve this gateway on the local network. */
export function enumerateLanGatewayCandidates(port: number): LanGatewayCandidate[] {
  const seen = new Set<string>();
  const candidates: LanGatewayCandidate[] = [];

  for (const [interfaceName, addresses] of Object.entries(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal || seen.has(address.address)) continue;
      seen.add(address.address);
      candidates.push({
        address: address.address,
        interfaceName,
        url: `http://${address.address}:${port}`,
      });
    }
  }

  return candidates;
}
