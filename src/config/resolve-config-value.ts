/**
 * Resolve configuration values that may be shell commands, environment variables, or literals.
 * Used by model-registry.ts for apiKey and headers resolution.
 */

import { execFileSync } from 'child_process';

import { isCloudCellMode } from '../infra/cloud-cell-mode.js';

// Cache configuration
const MAX_CACHE_SIZE = 100;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface CacheEntry {
	value: string | undefined;
	timestamp: number;
}

// Cache for shell command results with LRU eviction
const commandResultCache = new Map<string, CacheEntry>();

// Allowed safe commands for API key resolution (whitelist approach)
// Only password manager commands are allowed. File reading commands (cat, head, tail, echo)
// have been removed to prevent arbitrary file access. Use 'file:' prefix or env vars instead.
const ALLOWED_COMMANDS = [
	'op', // 1Password CLI
	'security', // macOS Keychain
	'pass', // pass password manager
	'gpg', // GPG
];

// Dangerous characters/patterns that should never be allowed
const DANGEROUS_PATTERNS = [
	/[\r\n\0]/, // Newlines / null bytes
	/[;&|]/, // Command chaining
	/>/, // Output redirection
	/</, // Input redirection
	/\$\(/, // Command substitution
	/`/, // Backtick substitution
	/\$\{.*\}/, // Variable expansion with braces
	/\*\*?/, // Glob expansion
	/\.\./, // Path traversal
];

/**
 * Parse a simple command string into argv tokens without invoking a shell.
 * Supports single and double quotes; rejects unterminated quotes.
 */
function parseCommandArgv(command: string): { argv?: string[]; error?: string } {
	const argv: string[] = [];
	let current = '';
	let quote: '"' | "'" | null = null;
	let inToken = false;

	for (let i = 0; i < command.length; i++) {
		const ch = command[i]!;
		if (quote) {
			if (ch === quote) {
				quote = null;
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			inToken = true;
			continue;
		}
		if (/\s/.test(ch)) {
			if (inToken) {
				argv.push(current);
				current = '';
				inToken = false;
			}
			continue;
		}
		current += ch;
		inToken = true;
	}

	if (quote) {
		return { error: 'Command contains an unterminated quote' };
	}
	if (inToken) {
		argv.push(current);
	}
	if (argv.length === 0) {
		return { error: 'Command is empty' };
	}
	return { argv };
}

/**
 * Clean expired cache entries and enforce size limit (LRU eviction)
 */
function maintainCache(): void {
	const now = Date.now();

	// Remove expired entries
	for (const [key, entry] of commandResultCache.entries()) {
		if (now - entry.timestamp > CACHE_TTL_MS) {
			commandResultCache.delete(key);
		}
	}

	// LRU eviction if still over limit
	if (commandResultCache.size > MAX_CACHE_SIZE) {
		const sortedEntries = [...commandResultCache.entries()].sort(
			(a, b) => a[1].timestamp - b[1].timestamp
		);
		const entriesToDelete = sortedEntries.slice(0, sortedEntries.length - MAX_CACHE_SIZE);
		for (const [key] of entriesToDelete) {
			commandResultCache.delete(key);
		}
	}
}

/**
 * Validate if a command is safe to execute
 */
function isSafeCommand(command: string): { safe: boolean; argv?: string[]; error?: string } {
	if (isCloudCellMode()) {
		return { safe: false, error: 'Shell command resolution is disabled in XOPC Cloud' };
	}

	// Check for dangerous patterns
	for (const pattern of DANGEROUS_PATTERNS) {
		if (pattern.test(command)) {
			return { safe: false, error: 'Command contains potentially dangerous characters' };
		}
	}

	const parsed = parseCommandArgv(command.trim());
	if (!parsed.argv) {
		return { safe: false, error: parsed.error ?? 'Invalid command' };
	}

	const baseCommand = parsed.argv[0]!;

	// Check if base command is in allowed list
	if (!ALLOWED_COMMANDS.includes(baseCommand)) {
		return {
			safe: false,
			error: `Command "${baseCommand}" is not in the allowed list. Allowed: ${ALLOWED_COMMANDS.join(', ')}`,
		};
	}

	return { safe: true, argv: parsed.argv };
}

/**
 * Resolve a config value (API key, header value, etc.) to an actual value.
 * - If starts with "!", executes the rest as a shell command and uses stdout (cached)
 * - If matches an environment variable name (all uppercase with underscores), uses env value
 * - Otherwise treats as literal value
 */
export function resolveConfigValue(config: string): string | undefined {
	if (config.startsWith('!')) {
		return executeCommand(config);
	}
	// Check if it's an environment variable name pattern (all uppercase with underscores)
	if (/^[A-Z][A-Z0-9_]*$/.test(config)) {
		const envValue = process.env[config];
		if (envValue !== undefined) {
			return envValue;
		}
	}
	// Treat as literal value
	return config;
}

function executeCommand(commandConfig: string): string | undefined {
	// Maintain cache before operations
	maintainCache();

	// Check cache
	const cached = commandResultCache.get(commandConfig);
	if (cached) {
		const now = Date.now();
		if (now - cached.timestamp <= CACHE_TTL_MS) {
			return cached.value;
		}
		// Expired, will be replaced
	}

	const command = commandConfig.slice(1);

	// Security check
	const safety = isSafeCommand(command);
	if (!safety.safe || !safety.argv) {
		console.error(`[Security] Blocked unsafe command: ${safety.error}`);
		return undefined;
	}

	const [binary, ...args] = safety.argv;
	let result: string | undefined;
	try {
		const output = execFileSync(binary!, args, {
			encoding: 'utf-8',
			timeout: 10000,
			stdio: ['ignore', 'pipe', 'ignore'],
			shell: false,
		});
		result = output.trim() || undefined;
	} catch (err) {
		// Log error for debugging but don't expose details
		console.error(`[Config] Command execution failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
		result = undefined;
	}

	// Store with timestamp
	commandResultCache.set(commandConfig, {
		value: result,
		timestamp: Date.now(),
	});
	return result;
}

/**
 * Resolve all header values using the same resolution logic as API keys.
 */
export function resolveHeaders(
	headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
	if (!headers) return undefined;
	const resolved: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		const resolvedValue = resolveConfigValue(value);
		if (resolvedValue) {
			resolved[key] = resolvedValue;
		}
	}
	return Object.keys(resolved).length > 0 ? resolved : undefined;
}

/** Clear the config value command cache. Exported for testing. */
export function clearConfigValueCache(): void {
	commandResultCache.clear();
}

/** Get cache statistics for monitoring */
export function getCacheStats(): { size: number; maxSize: number; ttlMs: number } {
	return {
		size: commandResultCache.size,
		maxSize: MAX_CACHE_SIZE,
		ttlMs: CACHE_TTL_MS,
	};
}

/**
 * Test API key resolution without caching (for UI testing)
 * SECURITY: This function validates commands against a whitelist
 */
export function testApiKeyResolution(
	value: string,
	options?: { allowedEnvVars?: ReadonlySet<string> },
): {
	type: 'literal' | 'env' | 'command';
	configured: boolean;
	error?: string;
} {
	if (value.startsWith('!')) {
		const command = value.slice(1);

		// Security validation
		const safety = isSafeCommand(command);
		if (!safety.safe || !safety.argv) {
			return {
				type: 'command',
				configured: false,
				error: `Security: ${safety.error}`,
			};
		}

		const [binary, ...args] = safety.argv;
		try {
			const output = execFileSync(binary!, args, {
				encoding: 'utf-8',
				timeout: 10000,
				stdio: ['ignore', 'pipe', 'ignore'],
				shell: false,
			});
			const resolved = output.trim();
			return {
				type: 'command',
				configured: resolved.length > 0,
				...(resolved.length === 0 ? { error: 'Command produced empty output' } : {}),
			};
		} catch (err) {
			return {
				type: 'command',
				configured: false,
				error: err instanceof Error ? err.message : 'Command failed',
			};
		}
	}

	if (/^[A-Z][A-Z0-9_]*$/.test(value)) {
		if (options?.allowedEnvVars && !options.allowedEnvVars.has(value)) {
			return {
				type: 'env',
				configured: false,
				error: `Environment variable ${value} is not an allowed provider API key variable`,
			};
		}
		const envValue = process.env[value]?.trim();
		if (envValue) {
			return {
				type: 'env',
				configured: true,
			};
		}
		return {
			type: 'env',
			configured: false,
			error: `Environment variable ${value} is not set`,
		};
	}

	return {
		type: 'literal',
		configured: value.trim().length > 0,
	};
}

/**
 * Get the list of allowed commands (for documentation/UI)
 */
export function getAllowedCommands(): string[] {
	return [...ALLOWED_COMMANDS];
}
