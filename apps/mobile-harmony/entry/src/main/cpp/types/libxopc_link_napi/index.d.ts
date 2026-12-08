export const isAvailable: () => boolean;
export const start: (configJson: string, runtimeKey?: string) => Promise<string>;
export const ensurePeerProxy: (peerJson: string, runtimeKey?: string) => Promise<string>;
export const notifyNetworkChanged: (runtimeKey?: string) => Promise<string>;
export const peerPath: (endpointId: string, runtimeKey?: string) => Promise<string>;
export const generateSecretKeyHex: () => string;
export const close: (runtimeKey?: string) => Promise<void>;
