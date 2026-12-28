import type { Config } from '../config/schema.js';
import { createLogger } from '../utils/logger.js';
import { getP2pLinkService } from './p2p-link-service.js';

const log = createLogger('P2pLink');

type P2pLinkEventSink = { emit(type: string, payload: unknown): void };

let wired = false;

/** Publish `p2p-link.status` on the gateway realtime bus whenever P2P link state changes. */
export function wireP2pLinkEventsToGateway(service: P2pLinkEventSink): void {
  if (wired) return;
  wired = true;

  const p2pLink = getP2pLinkService();
  p2pLink.on('p2p-link:status', (status) => {
    service.emit('p2p-link.status', status);
  });
}

export function configureP2pLinkFromGatewayConfig(config: Config): void {
  const section = config.p2pLink;
  getP2pLinkService().configure({
    enabled: section?.enabled ?? false,
    autoStart: section?.autoStart ?? false,
    relayUrls: section?.relayUrls ?? ['https://relay.xopc.ai/'],
    discoveryUrl: section?.discoveryUrl ?? 'https://discovery.xopc.ai/pkarr',
    disableRelays: section?.disableRelays ?? false,
    gatewayHost: '127.0.0.1',
  });
}

export async function maybeAutoStartP2pLinkFromConfig(
  config: Config,
  port?: number,
): Promise<void> {
  configureP2pLinkFromGatewayConfig(config);
  if (!config.p2pLink?.enabled || !config.p2pLink.autoStart) return;

  const service = getP2pLinkService();
  const { state } = service.getStatus();
  if (state === 'running' || state === 'starting' || state === 'reconnecting') {
    return;
  }

  const targetPort = service.getIngressPort() ?? port;
  try {
    await service.start(targetPort);
    const boundPort = service.getIngressPort() ?? targetPort;
    log.info({ port: boundPort, phase: 'p2p_link_autostart' }, 'xopc-link auto-started after gateway HTTP listen');
  } catch (err) {
    const em = err instanceof Error ? err.message : String(err);
    log.warn({ err, port: targetPort, errorMessage: em, phase: 'p2p_link_autostart' }, `xopc-link auto-start skipped: ${em}`);
  }
}

export async function stopP2pLinkExposure(): Promise<void> {
  await getP2pLinkService().stop();
}
