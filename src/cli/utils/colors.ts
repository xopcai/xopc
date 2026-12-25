/**
 * Simple color utilities for CLI output.
 * Respects `NO_COLOR`, `FORCE_COLOR`, and non-TTY stdout so piped/agent output stays clean.
 */

function shouldUseColor(): boolean {
	if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') {
		return false;
	}
	if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== '0') {
		return true;
	}
	return Boolean(process.stdout.isTTY);
}

function wrap(code: number): (s: string) => string {
	return (s: string) => (shouldUseColor() ? `\x1b[${code}m${s}\x1b[0m` : s);
}

export const colors = {
	green: wrap(32),
	red: wrap(31),
	yellow: wrap(33),
	cyan: wrap(36),
	blue: wrap(34),
	bold: wrap(1),
	gray: wrap(90),
};

export function colorizeStatus(hasKey: boolean): string {
	return hasKey ? colors.green('✓') : colors.red('✗');
}
