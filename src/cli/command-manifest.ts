export type RootHelpOption = {
  flags: string;
  description: string;
};

export type RootHelpCommand = {
  name: string;
  description: string;
};

export const ROOT_COMMAND_DESCRIPTION = 'Ultra-Lightweight Personal AI Assistant. Run `xopc` with no command to open the local TUI.';

export const ROOT_HELP_OPTIONS: RootHelpOption[] = [
  { flags: '-V, --version', description: 'output the version number' },
  { flags: '--verbose', description: 'Enable verbose logging (default: false)' },
  { flags: '--config <path>', description: 'Config file path' },
  { flags: '--workspace <path>', description: 'Workspace directory' },
  { flags: '-h, --help', description: 'display help for command' },
];

export const ROOT_HELP_COMMANDS: RootHelpCommand[] = [
  { name: 'init [options]', description: 'Advanced / scripting: initialize state directories, config, and agent workspace' },
  { name: 'setup [options]', description: 'Advanced / scripting: create the config file and workspace without the model wizard' },
  { name: 'profile', description: 'Manage xopc state profiles (~/.xopc vs ~/.xopc-<name>)' },
  { name: 'backup', description: 'Create, verify, and restore encrypted offline state backups' },
  { name: 'onboard [options]', description: 'Main first-run wizard. Use --quick to configure a model and launch locally' },
  { name: 'channels', description: 'Messaging channel configuration' },
  { name: 'auth', description: 'Manage authentication credentials' },
  { name: 'agent [options]', description: 'Chat with the AI agent' },
  { name: 'tui [options]', description: 'Interactive terminal UI (pi-tui)' },
  { name: 'resume [options] [conversationId]', description: 'Resume a previous TUI session' },
  { name: 'tunnel', description: 'Manage FRP remote access tunnel' },
  { name: 'gateway [options]', description: 'Start the xopc gateway server' },
  { name: 'history', description: 'Export XOPC session history for external tools' },
  { name: 'session', description: 'Session management commands' },
  { name: 'project', description: 'Manage long-running projects' },
  { name: 'doctor [options]', description: 'Check xopc installation health and diagnose common issues' },
  { name: 'docs', description: 'Print generated documentation matched to the installed xopc version' },
  { name: 'support', description: 'Create a redacted diagnostic report for an xopc problem' },
  { name: 'runtime', description: 'Manage agent runtimes' },
  { name: 'device-host [options]', description: 'Publish explicitly installed device-local MCP capabilities to a Gateway' },
  { name: 'sandbox-host [options]', description: 'Connect an isolated stateless sandbox workspace daemon to a Gateway' },
  { name: 'mcp', description: 'Manage native pi MCP servers and expose Gateway capabilities' },
  { name: 'platform', description: 'Connect to XOPC Cloud or an enterprise platform' },
  { name: 'update [options]', description: 'Check for and install xopc updates' },
  { name: 'logs', description: 'Manage and query logs' },
  { name: 'config', description: 'View and edit configuration' },
  { name: 'image', description: 'Inspect image provider availability' },
  { name: 'models', description: 'List and manage models and model auth' },
  { name: 'providers', description: 'Manage LLM provider credentials (user-friendly hub over `xopc auth`)' },
  { name: 'voice', description: 'Configure text-to-speech (TTS) output' },
  { name: 'search', description: 'Manage web-search providers (brave / tavily / bing / searxng / deepseek)' },
  { name: 'import [options] [source]', description: 'Select skills, context and projects to import from another AI app' },
  { name: 'skills', description: 'Manage skills' },
  { name: 'connectors', description: 'Browse and install verified connector capabilities from xopc-store' },
  { name: 'app', description: 'Verify and package xopc-store local apps (type=app)' },
  { name: 'tailscale', description: 'Tailscale status for gateway remote access' },
  { name: 'browser', description: 'Browser Control v2 diagnostics and extension setup' },
  { name: 'agents', description: 'Manage agents' },
  { name: 'extensions', description: 'Manage extensions' },
  { name: 'help [command]', description: 'display help for command' },
];

function formatRows(rows: Array<{ label: string; description: string }>): string {
  const labelWidth = Math.max(...rows.map((row) => row.label.length)) + 2;
  return rows.map((row) => `  ${row.label.padEnd(labelWidth)}${row.description}`).join('\n');
}

export function formatRootHelp(): string {
  const options = formatRows(ROOT_HELP_OPTIONS.map((option) => ({ label: option.flags, description: option.description })));
  const commands = formatRows(
    ROOT_HELP_COMMANDS.map((command) => ({ label: command.name, description: command.description })),
  );
  return `Usage: xopc [options] [command]

${ROOT_COMMAND_DESCRIPTION}

Options:
${options}

Commands:
${commands}`;
}
