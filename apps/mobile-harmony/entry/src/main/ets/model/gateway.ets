export interface XopcRoute { id: string; kind: string; url: string; p2pLink?: XopcP2pLinkInvitation; }
export interface XopcP2pLinkInvitation {
  endpointId: string;
  relayUrl: string;
  discoveryUrl?: string;
  directAddrs?: string[];
}
export interface XopcInvitation {
  version: number;
  pairingToken: string;
  gatewayId: string;
  gatewayPublicKey: string;
  origins: string[];
  p2pLink?: XopcP2pLinkInvitation;
  expiresAt: number;
}
export interface XopcPublicKey { kty: string; crv: string; x: string; y: string; }
export interface XopcDevice {
  displayName: string;
  platform: string;
  publicKeyJwk: XopcPublicKey;
  p2pEndpointId?: string;
}
export interface XopcPairingBody {
  gatewayId: string;
  requestId: string;
  pairingToken: string;
  timestamp: number;
  nonce: string;
  device?: XopcDevice;
  idempotencyKey?: string;
  initialRefreshToken?: string;
  signature?: string;
}
export interface XopcSignedEnvelope { signedPayload: string; signature: string; }
export interface XopcPairingStatus {
  requestId: string; status: string; confirmationCode: string;
  expiresAt: number; deviceId?: string;
}
export interface XopcGatewayIdentity { id: string; name: string; }
export interface XopcPairingResponse {
  request: XopcPairingStatus; gateway: XopcGatewayIdentity; nonce: string;
  routes?: XopcRoute[]; scopes?: string[];
}
export type XopcNetworkEnvironment = 'offline' | 'wifi' | 'cellular' | 'other';
export type XopcProfileKind = 'selfHosted' | 'cloud';
export interface XopcProfile {
  gatewayId: string; name: string; gatewayPublicKey: string; deviceId: string;
  routes: XopcRoute[]; activeRouteId: string; pinnedRoute?: boolean;
  kind?: XopcProfileKind; cloudEmail?: string;
}
export interface XopcGatewayProbe {
  gatewayId: string; status: string; latencyMs: number; routeUrl: string; checkedAt: number; version: string;
}
export interface XopcPairingJournal {
  invitation: XopcInvitation; requestId: string; idempotencyKey: string;
  initialRefreshToken: string; device: XopcDevice; origin: string;
}
export interface XopcTokens {
  accessToken: string; accessTokenExpiresAt: number;
  refreshToken: string; refreshTokenExpiresAt: number;
}
export interface XopcRefreshAttempt { refreshToken: string; nextRefreshToken: string; requestId: string; }
export interface XopcRefreshBody extends XopcRefreshAttempt { timestamp: number; nonce: string; signature: string; requestProofVersion?: number; }
export interface XopcIdentityProof { purpose: string; gatewayId: string; nonce: string; expiresAt: number; serverTime?: number; }
export interface XopcRefreshProof extends XopcIdentityProof { requestId: string; tokens: XopcTokens; requestProofVersion?: number; }
export interface XopcNonceBody { nonce: string; }
export interface XopcProbeBody { pairingId: string; }
export interface XopcProbeProof { gatewayId: string; pairingId: string; issuedAt: number; }
