import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';

import type { EndpointToolRuntime } from '../../endpoint-tools/runtime.js';
import { getDevice } from '../../storage/sqlite/device-access-repository.js';
import { getBoundEndpointPrincipalId } from '../../storage/sqlite/endpoint-principal-repository.js';
import { findDesktopManagedBrowserEndpoint } from '../drivers/desktop-managed-driver.js';
import { isElectronEmbeddedGateway } from '../readiness.js';

/** A selected task target wins over the message source, including when it becomes unavailable. */
export function remoteBrowserEndpoint(runtime: EndpointToolRuntime, owner: string, origin: TurnOrigin): string | undefined {
  const desktop = (id: string) => {
    const endpoint = runtime.registry.get(id);
    if (endpoint?.executionAuthority) return endpoint.kind === 'desktop';
    if (endpoint && endpoint.kind !== 'desktop') return false;
    const principalId = endpoint?.principalId ?? getBoundEndpointPrincipalId(id);
    return Boolean(principalId && getDevice(principalId)?.platform === 'desktop');
  };
  const binding = runtime.targets.get(owner);
  if (binding) {
    const endpoint = runtime.targets.resolve(owner);
    if (!endpoint) throw new Error('BROWSER_TARGET_OFFLINE');
    if (!binding.capabilityTool && endpoint.kind === 'browser') return undefined;
    // A local Computer Use session can pin the same desktop that hosts the managed browser.
    // Keep that desktop on the local browser path instead of requesting remote-device execution.
    if (!binding.capabilityTool
      && origin.type === 'endpoint' && origin.endpointId === endpoint.endpointId
      && binding.connectionId === endpoint.connectionId
      && endpoint.kind === 'desktop' && endpoint.localTransport && !endpoint.executionAuthority
      && isElectronEmbeddedGateway()
      && findDesktopManagedBrowserEndpoint(runtime) === endpoint.endpointId) return undefined;
    if (!desktop(endpoint.endpointId)) throw new Error('BROWSER_TARGET_UNSUPPORTED');
    return endpoint.endpointId;
  }
  return origin.type === 'endpoint' && desktop(origin.endpointId) ? origin.endpointId : undefined;
}
