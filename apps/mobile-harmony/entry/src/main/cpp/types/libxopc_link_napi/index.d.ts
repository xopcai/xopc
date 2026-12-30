export const isAvailable: () => boolean;
export const start: (configJson: string, runtimeKey?: string) => Promise<string>;
export const ensurePeerProxy: (peerJson: string, runtimeKey?: string) => Promise<string>;
export const notifyNetworkChanged: (runtimeKey?: string) => Promise<string>;
export const peerPath: (endpointId: string, runtimeKey?: string) => Promise<string>;
export const generateSecretKeyHex: () => string;
export const close: (runtimeKey?: string) => Promise<void>;

export const voiceOpen: (configJson: string, runtimeKey?: string) => Promise<string>;
export const voiceStartAudio: (sampleRateIn?: number, sampleRateOut?: number) => Promise<string>;
export const voiceStopAudio: () => Promise<void>;
export const voiceSetMuted: (muted: boolean) => boolean;
export const voiceBargeInFade: (streamId: number, fadeMs?: number) => number;
export const voiceUpdateEpoch: (epoch: number) => number;
export const voiceGetStats: () => string;
export const voiceClose: () => Promise<void>;

export const noteAacOpen: (fd: number, sampleRate?: number, bitRate?: number) => number;
export const noteAacFeed: (handleId: number, pcm: ArrayBuffer) => boolean;
export const noteAacFinish: (handleId: number) => Promise<boolean>;
export const noteAacAbort: (handleId: number) => void;

export const netCreate: () => number;
export const netCommand: (handle: number, commandJson: string) => string;
export const netDestroy: (handle: number) => void;
