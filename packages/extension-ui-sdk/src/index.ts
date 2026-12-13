export { createExtensionClient, type CreateExtensionClientOptions } from './client.js';
export { registerInboxBannerElement, type InboxBannerElementOptions } from './blocks/inbox-banner.js';
export { registerStandardSpaceBlocks } from './blocks/standard-blocks.js';
export type { ProductReferenceLocator } from '@xopcai/gateway-contract';
export { Transport, type TransportOptions } from './transport.js';
export {
  ExtensionErrorCode,
  type ExtensionClient,
  type ExtensionEventMessage,
  type ExtensionRequest,
  type ExtensionToHostMessage,
  type HostEnvironmentInfo,
  type HostEventMessage,
  type HostInit,
  type HostResponse,
  type HostToExtensionMessage,
  type StreamHandler,
  type ThemeInfo,
} from './types.js';
