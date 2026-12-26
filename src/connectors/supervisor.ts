import type { Config } from '../config/schema.js';
import { withGatewayConfigWriteLock } from '../gateway/hono/lib/config-write-lock.js';
import { createLogger } from '../utils/logger.js';
import { testConnectorInstance } from './health.js';
import { listConnectorInstances } from './instances.js';
import { recordConnectorHealthUsage } from './usage.js';

const log = createLogger('Connectors:Supervisor');
const MAX_CONCURRENT_HEALTH_CHECKS = 3;

export type ConnectorSupervisorOptions = {
  getConfig: () => Config;
  saveConfig: (config: Config) => Promise<{ saved: boolean; error?: string }>;
  configLockTarget?: object;
  intervalMs?: number;
  initialDelayMs?: number;
};

export type ConnectorSupervisor = {
  runNow(): Promise<void>;
  stop(): void;
};

function resolveIntervalMs(input?: number): number {
  const env = Number(process.env.XOPC_CONNECTOR_SUPERVISOR_INTERVAL_MS ?? '');
  const value = input ?? (Number.isFinite(env) && env > 0 ? env : 60_000);
  return Math.max(10_000, Math.min(value, 30 * 60_000));
}

export function startConnectorSupervisor(options: ConnectorSupervisorOptions): ConnectorSupervisor {
  const intervalMs = resolveIntervalMs(options.intervalMs);
  const lockTarget = options.configLockTarget ?? {};
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let stopped = false;

  async function runNow(): Promise<void> {
    if (running || stopped) return;
    running = true;
    try {
      const snapshotConfig = options.getConfig();
      const mcpInstances = listConnectorInstances(snapshotConfig).filter(
        (instance) => instance.enabled && instance.materialized.type === 'mcp',
      );
      if (mcpInstances.length === 0) return;

      const results: Array<{
        instanceId: string;
        previousStatus: string | undefined;
        previousError: string | undefined;
        result: Awaited<ReturnType<typeof testConnectorInstance>>;
      }> = [];

      let nextIndex = 0;
      const worker = async () => {
        while (!stopped) {
          const current = mcpInstances[nextIndex++];
          if (!current || current.materialized.type !== 'mcp') return;
          try {
            const result = await testConnectorInstance(snapshotConfig, current.materialized.serverId);
            results.push({
              instanceId: current.instanceId,
              previousStatus: current.usage?.lastHealthStatus,
              previousError: current.lastError,
              result,
            });
            if (!result.ok) {
              log.warn(
                { instanceId: current.instanceId, status: result.status, errorMessage: result.error },
                `Connector health check failed: ${result.status}`,
              );
            }
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            log.warn({ instanceId: current.instanceId, errorMessage }, `Connector supervisor check failed: ${errorMessage}`);
          }
        }
      };

      const concurrency = Math.min(MAX_CONCURRENT_HEALTH_CHECKS, mcpInstances.length);
      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      if (results.length === 0 || stopped) return;

      let statusChanged = false;
      await withGatewayConfigWriteLock(lockTarget, async () => {
        const liveConfig = options.getConfig();
        for (const item of results) {
          recordConnectorHealthUsage(liveConfig, item.instanceId, item.result);
          if (item.previousStatus !== item.result.status || item.previousError !== item.result.error) {
            statusChanged = true;
          }
        }
        // Only write xopc.json to disk when health status/error actually transitioned.
        if (statusChanged) {
          const saved = await options.saveConfig(liveConfig);
          if (!saved.saved) {
            log.warn({ errorMessage: saved.error }, `Connector supervisor could not save health state: ${saved.error}`);
          }
        }
      });
    } finally {
      running = false;
    }
  }

  const initialDelayMs = options.initialDelayMs ?? 15_000;
  timer = setTimeout(() => {
    void runNow();
    timer = setInterval(() => void runNow(), intervalMs);
  }, Math.max(0, initialDelayMs));
  timer.unref?.();

  return {
    runNow,
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
