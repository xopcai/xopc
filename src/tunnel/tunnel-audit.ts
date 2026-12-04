import { createLogger } from '../utils/logger.js';

const log = createLogger('TunnelAudit');

export type TunnelAuditEvent =
  | 'tunnel.consent'
  | 'tunnel.start'
  | 'tunnel.stop'
  | 'tunnel.release'
  | 'tunnel.start_denied'
  | 'tunnel.browser.pairing_issued'
  | 'tunnel.browser.signed_in'
  | 'tunnel.browser.revoked'
  | 'tunnel.registration_authorized';

export function logTunnelAudit(
  event: TunnelAuditEvent,
  fields: Record<string, unknown>,
  message: string,
): void {
  log.info({ phase: event, ...fields }, message);
}
