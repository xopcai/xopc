import { sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const bundleId = 'ai.xopc.xopc';
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function hasAppleCredentials(env = process.env) {
  return Boolean(env.APP_STORE_CONNECT_API_KEY && env.APP_STORE_CONNECT_API_ISSUER && env.APP_STORE_CONNECT_PRIVATE_KEY_BASE64);
}

function appleToken(env) {
  const iat = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'ES256', kid: env.APP_STORE_CONNECT_API_KEY, typ: 'JWT' });
  const payload = encode({ iss: env.APP_STORE_CONNECT_API_ISSUER, iat, exp: iat + 300, aud: 'appstoreconnect-v1' });
  const unsigned = `${header}.${payload}`;
  const key = Buffer.from(env.APP_STORE_CONNECT_PRIVATE_KEY_BASE64, 'base64');
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${signature.toString('base64url')}`;
}

export function createAppleApi(env = process.env, fetchImpl = fetch) {
  if (!hasAppleCredentials(env)) throw new Error('App Store Connect API credentials are required');
  return async (path, { query = {}, method = 'GET', data } = {}) => {
    const url = new URL(`https://api.appstoreconnect.apple.com/v1/${path}`);
    url.search = new URLSearchParams(query);
    const response = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${appleToken(env)}`,
        ...(data && { 'Content-Type': 'application/json' }),
      },
      body: data && JSON.stringify({ data }),
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`App Store Connect returned HTTP ${response.status} for ${method} ${path}`);
    return response.json();
  };
}

export async function resolveAppId(request) {
  const { data: apps } = await request('apps', { query: { 'filter[bundleId]': bundleId } });
  if (apps.length !== 1) throw new Error(`Expected one App Store Connect app for ${bundleId}`);
  return apps[0].id;
}

export async function readTestFlightBuild({ version, buildNumber }, { env = process.env, fetchImpl = fetch, checkAvailability = true } = {}) {
  const get = createAppleApi(env, fetchImpl);
  const appId = await resolveAppId(get);
  const { data: builds, included = [] } = await get('builds', { query: {
    'filter[app]': appId,
    'filter[version]': buildNumber,
    'filter[preReleaseVersion.version]': version,
    'filter[preReleaseVersion.platform]': 'IOS',
    ...(checkAvailability ? { include: 'buildBetaDetail,betaGroups', 'limit[betaGroups]': 50 } : {}),
  } });
  if (builds.length > 1) throw new Error('App Store Connect returned multiple builds for the exact app version and build number');
  if (builds.length === 0) return null;
  const build = builds[0];
  const { processingState, uploadedDate } = build.attributes;
  const result = { buildId: build.id, processingState, uploadedAt: uploadedDate, installable: false };
  if (checkAvailability && processingState === 'VALID' && !build.attributes.expired) {
    const detail = included.find((resource) => resource.type === 'buildBetaDetails');
    const groups = included.filter((resource) => resource.type === 'betaGroups');
    result.internalBuildState = detail?.attributes.internalBuildState ?? null;
    result.betaGroupCount = groups.length;
    result.installable = result.internalBuildState === 'IN_BETA_TESTING' &&
      groups.some((group) => group.attributes.isInternalGroup);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const identity = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const checkAvailability = !process.argv.includes('--processing-only');
  console.log(JSON.stringify(await readTestFlightBuild(identity, { checkAvailability })));
}
