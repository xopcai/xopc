import type { Config } from '../../config/schema.js';

/** Resolve a single explicit setup target without enabling it for any agent. */
export function resolveMcpSetupConfig(config: Config, _serverId: string): Config {
  return config;
}
