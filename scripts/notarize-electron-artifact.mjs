// Submit the existing signed artifact without rebuilding it or printing credentials.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { loadElectronSigningEnv } from './electron-signing-env.mjs';

const TRANSIENT_NOTARY_ERROR = /connectTimeout|deadlineExceeded|HTTPClientError|NSURLErrorDomain|timed out|Connection reset|ECONNRESET|ETIMEDOUT|502|503|504|Service Unavailable|temporarily unavailable/i;

const root = resolve(import.meta.dirname, '..');
const env = loadElectronSigningEnv(root);
const [action = 'submit', target, output = '/tmp/xopc-notary-result.json', ...flags] = process.argv.slice(2);
const wait = action === 'submit' && flags.length === 1 && flags[0] === '--wait';
if (!['submit', 'info', 'log', 'history'].includes(action) || !target || (flags.length > 0 && !wait)) {
  throw new Error('Usage: node scripts/notarize-electron-artifact.mjs submit|info|log artifact-or-id output.json [--wait]');
}
let auth;
if (env.APPLE_KEYCHAIN_PROFILE) auth = ['--keychain-profile', env.APPLE_KEYCHAIN_PROFILE, ...(env.APPLE_KEYCHAIN ? ['--keychain', env.APPLE_KEYCHAIN] : [])];
else if (env.APPLE_API_KEY && env.APPLE_API_KEY_ID) auth = ['--key', env.APPLE_API_KEY, '--key-id', env.APPLE_API_KEY_ID, ...(env.APPLE_API_ISSUER ? ['--issuer', env.APPLE_API_ISSUER] : [])];
else if (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID) auth = ['--apple-id', env.APPLE_ID, '--password', env.APPLE_APP_SPECIFIC_PASSWORD, '--team-id', env.APPLE_TEAM_ID];
else throw new Error('Notarization credentials are missing');
const args = ['notarytool', action, ...(action === 'history' ? [] : [target]), ...auth, ...(action === 'log' ? [output] : ['--output-format', 'json', '--no-progress']), ...(wait ? ['--wait', '--timeout', '30m'] : [])];
const redact = text => {
  let value = text || '';
  for (const secret of [env.APPLE_APP_SPECIFIC_PASSWORD, env.CSC_KEY_PASSWORD]) if (secret) value = value.replaceAll(secret, '[REDACTED]');
  return value;
};
const maxAttempts = action === 'submit' ? 3 : 1;
let result;
for (let attempt = 1; attempt <= maxAttempts; attempt++) {
  result = spawnSync('xcrun', args, { env, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 });
  if (result.status === 0) break;
  const combined = redact(result.stderr || result.stdout);
  if (attempt < maxAttempts && TRANSIENT_NOTARY_ERROR.test(combined)) {
    const backoffSeconds = attempt * 15;
    process.stderr.write(`Transient notarytool failure (attempt ${attempt}/${maxAttempts}); retrying in ${backoffSeconds}s:\n${combined}\n`);
    await delay(backoffSeconds * 1000);
    continue;
  }
  process.stderr.write(combined);
  process.exit(result.status ?? 1);
}
if (action !== 'log') {
  const data = JSON.parse(result.stdout);
  writeFileSync(output, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ id: data.id, status: data.status, message: data.message, name: data.name }));
  if (wait && data.status !== 'Accepted') process.exitCode = 1;
} else console.log(`Notarization log saved: ${output}`);
