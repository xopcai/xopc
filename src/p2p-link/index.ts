export {
  configureP2pLinkFromGatewayConfig,
  maybeAutoStartP2pLinkFromConfig,
  stopP2pLinkExposure,
  wireP2pLinkEventsToGateway,
} from './gateway-lifecycle.js';
export { resolveP2pLinkDaemonBinary } from './p2p-link-binary.js';
export {
  bindDeviceP2pEndpoint,
  getDeviceP2pEndpointId,
  isValidP2pEndpointId,
  listAllowedP2pEndpointIds,
  loadP2pPeerBindings,
  normalizeP2pEndpointId,
  resolveP2pLinkKeyPath,
  resolveP2pLinkPeersPath,
  unbindDeviceP2pEndpoint,
} from './p2p-link-peers.js';
export {
  getP2pLinkService,
  P2pLinkService,
  resetP2pLinkServiceForTests,
} from './p2p-link-service.js';
export type {
  P2pLinkPairedPeer,
  P2pLinkPeerBinding,
  P2pLinkServiceConfig,
  P2pLinkState,
  P2pLinkStatus,
  P2pPeerPathEntry,
  P2pPeerPathKind,
  P2pPeerPathSnapshot,
} from './p2p-link-types.js';
