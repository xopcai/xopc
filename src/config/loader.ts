import { existsSync, mkdirSync, promises as fsPromises } from 'fs';
import { dirname } from 'path';
import { writeTextAtomic } from '../infra/write-file-atomic.js';
import { type Config, ConfigSchema } from './schema.js';
import { resolveConfigPath } from './paths.js';
import { config } from 'dotenv';
import { createLogger } from '../utils/logger.js';
import { assertChannelPluginConfigs } from './validate-channel-configs.js';
import { setActivePlatformDiscovery } from '../platform/resolution.js';
import { readConfigFileSnapshot } from './config-file.js';

const log = createLogger('ConfigLoader');

/** Load `.env` unless explicitly suppressed by the dev launcher (`XOPC_DISABLE_DOTENV=1`). */
export function loadDotenvIfAllowed(): void {
  if (process.env.XOPC_DISABLE_DOTENV === '1') {
    return;
  }
  const customEnvPath = process.env.XOPC_ENV_FILE?.trim();
  // dotenv ≥17 logs to stdout on every `config()` unless quiet; `loadConfig` runs from many call sites.
  config(customEnvPath ? { path: customEnvPath, quiet: true } : { quiet: true });
}

/** Number of backup files to keep */
const CONFIG_BACKUP_COUNT = 10;



function activateConfig(configValue: Config): Config {
  setActivePlatformDiscovery(configValue.platform.mode === 'connected' ? configValue.platform.discovery : undefined);
  return configValue;
}

/**
 * Rotate config backups before writing new config.
 * Creates a backup chain: xopc.json.bak, xopc.json.bak.1, xopc.json.bak.2, etc.
 */
async function rotateConfigBackups(configPath: string): Promise<void> {
  if (CONFIG_BACKUP_COUNT <= 1) {
    return;
  }

  const backupBase = `${configPath}.bak`;
  const maxIndex = CONFIG_BACKUP_COUNT - 1;

  // Delete oldest backup
  try {
    await fsPromises.unlink(`${backupBase}.${maxIndex}`);
  } catch {
    // best-effort: file may not exist
  }

  // Rotate existing backups: .bak.2 -> .bak.3, .bak.1 -> .bak.2, etc.
  for (let index = maxIndex - 1; index >= 1; index--) {
    try {
      await fsPromises.rename(`${backupBase}.${index}`, `${backupBase}.${index + 1}`);
    } catch {
      // best-effort: file may not exist
    }
  }

  // Move .bak to .bak.1
  try {
    await fsPromises.rename(backupBase, `${backupBase}.1`);
  } catch {
    // best-effort: file may not exist
  }
}

/**
 * Load configuration from file
 * @param configPath Optional custom config path, defaults to XOPC_CONFIG_PATH or ~/.xopc/xopc.json
 */
export function loadConfig(configPath?: string): Config {
  loadDotenvIfAllowed();

  const path = configPath || process.env.XOPC_CONFIG_PATH || resolveConfigPath();

  if (existsSync(path)) {
    try {
      const snapshot = readConfigFileSnapshot(path);
      const cfg = snapshot.config;
      assertChannelPluginConfigs(cfg);
      snapshot.persistUpgrade();
      return activateConfig(cfg);
    } catch (error) {
      log.error({ err: error, path }, `Failed to load config`);
      throw error;
    }
  }

  const cfg = ConfigSchema.parse(undefined);
  assertChannelPluginConfigs(cfg);
  return activateConfig(cfg);
}

/**
 * Save configuration to file
 * @param config Configuration object to save
 * @param configPath Optional custom config path
 */
export async function saveConfig(
  config: Config,
  configPath?: string,
  options?: { deferChannelPluginValidation?: boolean },
): Promise<void> {
  const path = configPath || process.env.XOPC_CONFIG_PATH || resolveConfigPath();

  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const validated = ConfigSchema.parse(config);
  if (!options?.deferChannelPluginValidation) assertChannelPluginConfigs(validated);
  const content = JSON.stringify(validated, null, 2);

  // Backup existing config before writing
  if (existsSync(path)) {
    await rotateConfigBackups(path);
    try {
      // Copy current config to .bak as the latest backup
      await fsPromises.copyFile(path, `${path}.bak`);
    } catch {
      // best-effort: backup copy may fail
    }
  }

  await writeTextAtomic(path, content);
}

export { resolveConfigPath } from './paths.js';
