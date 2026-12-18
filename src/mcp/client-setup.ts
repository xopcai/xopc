import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const MCP_AGENT_CLIENTS = ['claude-code', 'cursor', 'codex', 'claude-desktop'] as const;
export type McpAgentClientId = (typeof MCP_AGENT_CLIENTS)[number];

export interface DetectedAgentClient {
  id: McpAgentClientId;
  label: string;
  detected: boolean;
  configPath: string;
  format: 'json' | 'toml';
}

export interface McpClientSnippet {
  client: McpAgentClientId;
  label: string;
  configPath: string;
  format: 'json' | 'toml';
  snippet: string;
  cliCommand?: string;
}

export function isMcpAgentClientId(value: string): value is McpAgentClientId {
  return (MCP_AGENT_CLIENTS as readonly string[]).includes(value);
}

export function resolveXopcExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const envBin = env.XOPC_BIN?.trim();
  if (envBin) return envBin;
  const pathEntries = (env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
  const binName = process.platform === 'win32' ? 'xopc.cmd' : 'xopc';
  for (const dir of pathEntries) {
    const candidate = join(dir, binName);
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore unreadable PATH entries.
    }
  }
  return 'xopc';
}

function claudeDesktopConfigPath(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA ?? join(home, 'AppData', 'Roaming');
    return join(appData, 'Claude', 'claude_desktop_config.json');
  }
  return join(home, '.config', 'Claude', 'claude_desktop_config.json');
}

export function detectInstalledAgentClients(
  options: { homeDir?: string; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): DetectedAgentClient[] {
  const home = options.homeDir ?? homedir();
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  const customClaudeDir = env.CLAUDE_CONFIG_DIR?.trim();
  const claudeDir = customClaudeDir || join(home, '.claude');
  const claudeJson = customClaudeDir ? join(claudeDir, '.claude.json') : join(home, '.claude.json');
  const cursorDir = join(home, '.cursor');
  const cursorMcpJson = join(cursorDir, 'mcp.json');
  const codexDir = env.CODEX_HOME?.trim() || join(home, '.codex');
  const codexToml = join(codexDir, 'config.toml');
  const desktopJson = claudeDesktopConfigPath(home, platform, env);
  const desktopDir = dirname(desktopJson);

  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      detected: existsSync(claudeDir) || existsSync(claudeJson),
      configPath: claudeJson,
      format: 'json',
    },
    {
      id: 'cursor',
      label: 'Cursor',
      detected: existsSync(cursorDir) || existsSync(cursorMcpJson),
      configPath: cursorMcpJson,
      format: 'json',
    },
    {
      id: 'codex',
      label: 'Codex',
      detected: existsSync(codexDir) || existsSync(codexToml),
      configPath: codexToml,
      format: 'toml',
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      detected: existsSync(desktopDir) || existsSync(desktopJson),
      configPath: desktopJson,
      format: 'json',
    },
  ];
}

export function buildMcpServeArgs(port: number): string[] {
  return port === 18790
    ? ['mcp', 'serve', '--stdio']
    : ['mcp', 'serve', '--stdio', '--port', String(port)];
}

export function buildMcpClientSnippet(params: {
  client: McpAgentClientId;
  port: number;
  token?: string;
  xopcBin?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}): McpClientSnippet {
  const clients = detectInstalledAgentClients({
    homeDir: params.homeDir,
    platform: params.platform,
    env: params.env,
  });
  const meta = clients.find((c) => c.id === params.client)!;
  const command = params.xopcBin ?? resolveXopcExecutable(params.env);
  const args = buildMcpServeArgs(params.port);
  const tokenValue = params.token ?? '${XOPC_MCP_TOKEN}';

  if (params.client === 'codex') {
    const lines = [
      '[mcp_servers.xopc]',
      `command = ${JSON.stringify(command)}`,
      `args = ${JSON.stringify(args)}`,
      params.token
        ? `env = { XOPC_MCP_TOKEN = ${JSON.stringify(params.token)} }`
        : 'env_vars = ["XOPC_MCP_TOKEN"]',
    ];
    return {
      client: params.client,
      label: meta.label,
      configPath: meta.configPath,
      format: 'toml',
      snippet: lines.join('\n'),
      cliCommand: `codex mcp add xopc --env XOPC_MCP_TOKEN=${JSON.stringify(tokenValue)} -- ${command} ${args.join(' ')}`,
    };
  }

  const jsonSnippet = JSON.stringify(
    {
      mcpServers: {
        xopc: {
          command,
          args,
          env: { XOPC_MCP_TOKEN: tokenValue },
        },
      },
    },
    null,
    2,
  );

  return {
    client: params.client,
    label: meta.label,
    configPath: meta.configPath,
    format: 'json',
    snippet: jsonSnippet,
    ...(params.client === 'claude-code'
      ? { cliCommand: `claude mcp add xopc -e XOPC_MCP_TOKEN=${JSON.stringify(tokenValue)} -- ${command} ${args.join(' ')}` }
      : {}),
  };
}

const XOPC_TOML_SECTION_RE = /^\s*\[\s*mcp_servers\.(?:xopc|"xopc"|'xopc')(?:\.[^\]#]+)?\s*\](?:\s*#.*)?$/;
const ANY_TOML_SECTION_RE = /^\s*\[/;

/**
 * Replace `[mcp_servers.xopc]` and any nested `[mcp_servers.xopc.*]` subtables
 * (such as `[mcp_servers.xopc.env]`) so re-writing never leaves conflicting TOML tables.
 */
function upsertTomlMcpServer(existing: string, block: string): string {
  const lines = existing.split(/\r?\n/);
  const kept: string[] = [];
  let skippingXopcSection = false;
  let inserted = false;

  for (const line of lines) {
    if (XOPC_TOML_SECTION_RE.test(line)) {
      if (!inserted) {
        if (kept.length > 0 && kept[kept.length - 1]!.trim() !== '') {
          kept.push('');
        }
        kept.push(block.trim());
        inserted = true;
      }
      skippingXopcSection = true;
      continue;
    }
    if (skippingXopcSection) {
      if (ANY_TOML_SECTION_RE.test(line)) {
        skippingXopcSection = false;
        if (kept.length > 0 && kept[kept.length - 1]!.trim() !== '') {
          kept.push('');
        }
        kept.push(line);
      }
      continue;
    }
    kept.push(line);
  }

  if (!inserted) {
    const base = kept.join('\n').trimEnd();
    return base ? `${base}\n\n${block.trim()}\n` : `${block.trim()}\n`;
  }
  return `${kept.join('\n').trimEnd()}\n`;
}

function writeSecretFileAtomic(targetPath: string, content: string): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, content, { mode: 0o600, flag: 'wx' });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, targetPath);
    chmodSync(targetPath, 0o600);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

export interface InstallMcpClientResult {
  client: McpAgentClientId;
  label: string;
  configPath: string;
  action: 'written' | 'dry-run';
  serverName: string;
  command: string;
  args: string[];
}

export function installMcpClientConfig(params: {
  client: McpAgentClientId;
  port: number;
  token: string;
  xopcBin?: string;
  configPath?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  dryRun?: boolean;
}): InstallMcpClientResult {
  const clients = detectInstalledAgentClients({
    homeDir: params.homeDir,
    platform: params.platform,
    env: params.env,
  });
  const meta = clients.find((c) => c.id === params.client)!;
  const targetPath = params.configPath ?? meta.configPath;
  const command = params.xopcBin ?? resolveXopcExecutable(params.env);
  const args = buildMcpServeArgs(params.port);

  if (params.dryRun) {
    return {
      client: params.client,
      label: meta.label,
      configPath: targetPath,
      action: 'dry-run',
      serverName: 'xopc',
      command,
      args,
    };
  }

  if (meta.format === 'toml') {
    const existing = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : '';
    const snippet = buildMcpClientSnippet({
      client: 'codex',
      port: params.port,
      token: params.token,
      xopcBin: command,
      homeDir: params.homeDir,
      platform: params.platform,
      env: params.env,
    }).snippet;
    writeSecretFileAtomic(targetPath, upsertTomlMcpServer(existing, snippet));
  } else {
    let root: Record<string, unknown> = {};
    if (existsSync(targetPath)) {
      const raw = readFileSync(targetPath, 'utf8').trim();
      if (raw) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          throw new Error(
            `Failed to parse existing JSON config at ${targetPath}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(`Expected JSON object in ${targetPath}`);
        }
        root = parsed as Record<string, unknown>;
      }
    }
    const existingServers =
      root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
        ? (root.mcpServers as Record<string, unknown>)
        : {};
    root.mcpServers = {
      ...existingServers,
      xopc: {
        command,
        args,
        env: { XOPC_MCP_TOKEN: params.token },
      },
    };
    writeSecretFileAtomic(targetPath, `${JSON.stringify(root, null, 2)}\n`);
  }

  return {
    client: params.client,
    label: meta.label,
    configPath: targetPath,
    action: 'written',
    serverName: 'xopc',
    command,
    args,
  };
}
