export {
  BrowserSessionManager,
  type BrowserLiveSink,
  type BrowserPreferredTarget,
  type BrowserSessionManagerOptions,
} from './engine/browser-session-manager.js';
export {
  BrowserCodeEngine,
  type BrowserScriptOutcome,
  type BrowserScriptRunOptions,
} from './engine/browser-engine.js';
export {
  GuardedBrowserInterrupt,
  GuardedPageController,
  type BrowserTakeoverRequest,
  type GuardedNetworkEntry,
  type GuardedPageOptions,
} from './engine/guarded-page.js';
export { PlaywrightLiveHandle } from './engine/playwright-live-handle.js';
export {
  VirtualCdpServer,
  type CdpAttachedTabConstraint,
  type CdpRelayEvent,
  type CdpRelayTabInfo,
  type CdpTabBackend,
} from './cdp-relay/virtual-cdp-server.js';
export { ExtensionCdpBackend } from './cdp-relay/extension-cdp-backend.js';
export {
  findChromeBrowserEndpoint,
  findDesktopManagedBrowserEndpoint,
  launchUnifiedPlaywrightSession,
  type LaunchUnifiedSessionOptions,
  type UnifiedBrowserBackendKind,
  type UnifiedPlaywrightSession,
} from './cdp-relay/session-launcher.js';
export {
  BrowserHostFactsLedger,
  formatBrowserHostFacts,
  type BrowserHostArtifact,
  type BrowserHostBlockedEvent,
  type BrowserHostFacts,
  type BrowserHostTakeoverEvent,
} from './host-facts.js';
export {
  BrowserUploadStaging,
  isPathWithinAllowedRoots,
  isSensitiveUploadPath,
} from './upload-staging.js';
export type {
  BrowserDriver,
  BrowserInteractiveInput,
  BrowserInteractiveKey,
  BrowserOverlayStatus,
  BrowserPrimitiveInput,
  ManagedBrowserFrame,
  ManagedBrowserLiveHandle,
  ManagedBrowserViewport,
  ManagedWebRtcPublisherCallbacks,
  ManagedWebRtcPublisherSession,
} from './drivers/browser-driver.js';
export { classifyBrowserRisk } from './policy/browser-policy.js';
export { verifyBrowserExpectation } from './verification/expectation.js';
export {
  BrowserNotReadyError,
  buildBrowserSetupDeepLink,
  checkBrowserReadiness,
  isElectronEmbeddedGateway,
  type BrowserDriverKind,
  type BrowserNotReadyReason,
  type BrowserSetupHint,
} from './readiness.js';
export {
  assertBrowserUrlAllowed,
  checkPostRedirectUrl,
  containsApiKeyPattern,
  evaluateDomainPolicy,
  isAlwaysBlockedUrl,
  isProtectedPaymentUrl,
  matchesDomainRule,
  type BrowserDomainPolicy,
  type BrowserDomainPolicyDecision,
} from './url-policy.js';
