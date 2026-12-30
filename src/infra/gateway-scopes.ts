import {
  DEFAULT_BROWSER_EXTENSION_SCOPES,
  DEFAULT_MOBILE_SCOPES,
  GATEWAY_SCOPES,
  isGatewayScope,
  type GatewayScope,
} from '@xopcai/gateway-contract';

export {
  DEFAULT_BROWSER_EXTENSION_SCOPES,
  DEFAULT_MOBILE_SCOPES,
  GATEWAY_SCOPES,
  isGatewayScope,
  type GatewayScope,
};

const RETIRED_GATEWAY_SCOPES = new Set(['phone.view', 'phone.control']);

export function parseGatewayScopes(value: string): GatewayScope[] {
  const parsed = JSON.parse(value) as unknown;
  if (
    !Array.isArray(parsed) ||
    !parsed.every((item) => isGatewayScope(item) || (typeof item === 'string' && RETIRED_GATEWAY_SCOPES.has(item)))
  ) {
    throw new Error('Stored device scopes are invalid');
  }
  return [...new Set(parsed.filter(isGatewayScope))];
}

export function hasGatewayScope(
  granted: readonly GatewayScope[],
  required: GatewayScope,
): boolean {
  return granted.includes('gateway.admin') || granted.includes(required);
}
