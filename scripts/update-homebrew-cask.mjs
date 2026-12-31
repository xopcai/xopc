#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_SOURCE_REPO = 'xopcai/xopc';
export const DEFAULT_TAP_REPO = 'xopcai/homebrew-tap';
export const DEFAULT_CASK_PATH = 'Casks/xopc.rb';

const SHA256_RE = /^[a-f0-9]{64}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function normalizeRepoSlug(rawRepo, label = 'repository') {
  const repo = String(rawRepo ?? '').trim();
  if (!REPO_SLUG_RE.test(repo)) {
    throw new Error(`Invalid GitHub ${label} slug: "${rawRepo}"`);
  }
  return repo;
}

export function normalizeVersion(rawVersion) {
  const version = String(rawVersion ?? '').trim().replace(/^v/, '');
  if (!VERSION_RE.test(version)) {
    throw new Error(`Invalid xopc release version: "${rawVersion}"`);
  }
  return version;
}

export function normalizeSha256(rawSha256, label) {
  const value = String(rawSha256 ?? '')
    .trim()
    .replace(/^sha256:/i, '')
    .toLowerCase();
  if (!SHA256_RE.test(value)) {
    throw new Error(`Invalid SHA-256 digest for ${label}: "${rawSha256}"`);
  }
  return value;
}

export function renderHomebrewCask({
  version: rawVersion,
  arm64Sha256: rawArm64Sha256,
  x64Sha256: rawX64Sha256,
  sourceRepo = DEFAULT_SOURCE_REPO,
}) {
  const version = normalizeVersion(rawVersion);
  const arm64Sha256 = normalizeSha256(rawArm64Sha256, 'arm64');
  const x64Sha256 = normalizeSha256(rawX64Sha256, 'x64');
  const normalizedSourceRepo = normalizeRepoSlug(sourceRepo, 'source repository');

  return `cask "xopc" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${arm64Sha256}",
         intel: "${x64Sha256}"

  url "https://github.com/${normalizedSourceRepo}/releases/download/v#{version}/xopc-#{version}-#{arch}.dmg"
  name "xopc"
  desc "Open-source, local-first personal AI agent for work and everyday life"
  homepage "https://xopc.ai/"

  livecheck do
    url :url
    regex(/^v(\\d+(?:\\.\\d+)+)$/i)
    strategy :github_releases
  end

  auto_updates true
  depends_on macos: :ventura

  app "xopc.app"

  zap trash: [
    "~/Library/Application Support/xopc",
    "~/Library/Caches/ai.xopc.xopc",
    "~/Library/Caches/ai.xopc.xopc.ShipIt",
    "~/Library/Logs/xopc",
    "~/Library/Preferences/ai.xopc.xopc.plist",
    "~/Library/Saved Application State/ai.xopc.xopc.savedState",
  ]
end
`;
}

export async function sha256File(filePath) {
  return await new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', rejectHash);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

function findFileRecursive(rootDir, targetFileName) {
  const entries = readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isFile() && entry.name === targetFileName) {
      return fullPath;
    }
    if (entry.isDirectory()) {
      const nested = findFileRecursive(fullPath, targetFileName);
      if (nested) return nested;
    }
  }
  return null;
}

export async function resolveChecksumsFromDir(releaseDir, rawVersion) {
  const version = normalizeVersion(rawVersion);
  const resolvedDir = resolve(releaseDir);
  if (!existsSync(resolvedDir)) {
    throw new Error(`Release directory not found: ${resolvedDir}`);
  }

  const arm64Name = `xopc-${version}-arm64.dmg`;
  const x64Name = `xopc-${version}-x64.dmg`;
  const arm64Path = findFileRecursive(resolvedDir, arm64Name);
  const x64Path = findFileRecursive(resolvedDir, x64Name);

  if (!arm64Path) {
    throw new Error(`Missing macOS arm64 DMG (${arm64Name}) under ${resolvedDir}`);
  }
  if (!x64Path) {
    throw new Error(`Missing macOS x64 DMG (${x64Name}) under ${resolvedDir}`);
  }

  const [arm64Sha256, x64Sha256] = await Promise.all([
    sha256File(arm64Path),
    sha256File(x64Path),
  ]);

  return { version, arm64Sha256, x64Sha256, arm64Path, x64Path };
}

function githubHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'xopc-homebrew-cask-updater',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function resolveChecksumsFromRelease({
  sourceRepo = DEFAULT_SOURCE_REPO,
  tag,
  token,
  fetchImpl = fetch,
}) {
  const version = normalizeVersion(tag);
  const releaseTag = `v${version}`;
  const url = `https://api.github.com/repos/${sourceRepo}/releases/tags/${encodeURIComponent(releaseTag)}`;
  const response = await fetchImpl(url, { headers: githubHeaders(token) });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Failed to fetch release ${releaseTag} from ${sourceRepo} (${response.status}): ${body}`);
  }
  const release = await response.json();
  const assets = Array.isArray(release.assets) ? release.assets : [];

  const findDigest = (name) => {
    const asset = assets.find((entry) => entry?.name === name);
    if (!asset) {
      throw new Error(`Release ${releaseTag} is missing required macOS asset "${name}"`);
    }
    if (!asset.digest) {
      throw new Error(`Release asset "${name}" does not expose a SHA-256 digest in GitHub API response`);
    }
    return normalizeSha256(asset.digest, name);
  };

  return {
    version,
    arm64Sha256: findDigest(`xopc-${version}-arm64.dmg`),
    x64Sha256: findDigest(`xopc-${version}-x64.dmg`),
  };
}

export async function publishCaskToTap({
  tapRepo = DEFAULT_TAP_REPO,
  caskPath = DEFAULT_CASK_PATH,
  content,
  version: rawVersion,
  token,
  branch,
  fetchImpl = fetch,
}) {
  if (!token) {
    throw new Error('Missing GitHub token (set HOMEBREW_TAP_TOKEN or GH_TOKEN) to push Homebrew cask');
  }
  const normalizedTapRepo = normalizeRepoSlug(tapRepo, 'tap repository');
  const version = normalizeVersion(rawVersion);
  const encodedPath = caskPath.split('/').map(encodeURIComponent).join('/');
  const apiUrl = `https://api.github.com/repos/${normalizedTapRepo}/contents/${encodedPath}`;
  const readUrl = branch ? `${apiUrl}?ref=${encodeURIComponent(branch)}` : apiUrl;

  let existingSha;
  let existingContent = null;
  const getResp = await fetchImpl(readUrl, { headers: githubHeaders(token) });
  if (getResp.status === 200) {
    const existing = await getResp.json();
    existingSha = existing.sha;
    if (typeof existing.content === 'string') {
      existingContent = Buffer.from(existing.content.replace(/\n/g, ''), 'base64').toString('utf8');
    }
  } else if (getResp.status !== 404) {
    const body = await getResp.text();
    throw new Error(`Failed to read ${caskPath} from ${tapRepo} (${getResp.status}): ${body}`);
  }

  if (existingContent === content) {
    return { updated: false, sha: existingSha, version };
  }

  const payload = {
    message: `Update xopc cask to ${version}`,
    content: Buffer.from(content, 'utf8').toString('base64'),
    ...(existingSha ? { sha: existingSha } : {}),
    ...(branch ? { branch } : {}),
  };

  const putResp = await fetchImpl(apiUrl, {
    method: 'PUT',
    headers: {
      ...githubHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!putResp.ok) {
    const body = await putResp.text();
    throw new Error(`Failed to update ${caskPath} in ${tapRepo} (${putResp.status}): ${body}`);
  }

  const result = await putResp.json();
  return {
    updated: true,
    sha: result.content?.sha,
    commitSha: result.commit?.sha,
    version,
  };
}

function parseArgs(argv) {
  const options = {
    sourceRepo: DEFAULT_SOURCE_REPO,
    tapRepo: DEFAULT_TAP_REPO,
    caskPath: DEFAULT_CASK_PATH,
    push: false,
    stdout: false,
    fromGithubRelease: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`Missing value for option ${arg}`);
      }
      i += 1;
      return value;
    };

    switch (arg) {
      case '--version':
        options.version = next();
        break;
      case '--tag':
        options.tag = next();
        break;
      case '--release-dir':
        options.releaseDir = next();
        break;
      case '--arm64-sha256':
        options.arm64Sha256 = next();
        break;
      case '--x64-sha256':
        options.x64Sha256 = next();
        break;
      case '--source-repo':
        options.sourceRepo = next();
        break;
      case '--tap-repo':
        options.tapRepo = next();
        break;
      case '--cask-path':
        options.caskPath = next();
        break;
      case '--branch':
        options.branch = next();
        break;
      case '--output':
        options.output = next();
        break;
      case '--from-github-release':
        options.fromGithubRelease = true;
        break;
      case '--push':
        options.push = true;
        break;
      case '--stdout':
        options.stdout = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function printUsage() {
  console.log(`Usage: node scripts/update-homebrew-cask.mjs [options]

Generate and optionally publish the xopc Homebrew Cask (Casks/xopc.rb).

Options:
  --version <x.y.z>        Release version (or pass --tag v<x.y.z>)
  --tag <vX.Y.Z>           GitHub release tag (implies version)
  --release-dir <dir>      Compute SHA-256 from local xopc-<ver>-{arm64,x64}.dmg files
  --from-github-release    Read SHA-256 digests from GitHub Release assets
  --arm64-sha256 <hex>     Explicit arm64 DMG SHA-256 digest
  --x64-sha256 <hex>       Explicit x64 DMG SHA-256 digest
  --source-repo <o/r>      Source repo (default: ${DEFAULT_SOURCE_REPO})
  --tap-repo <o/r>         Target Homebrew tap repo (default: ${DEFAULT_TAP_REPO})
  --cask-path <path>       Cask path inside tap repo (default: ${DEFAULT_CASK_PATH})
  --branch <name>          Optional branch on the tap repository
  --output <path>          Write rendered Cask to a local file
  --stdout                 Print rendered Cask to stdout
  --push                   Publish Cask to the tap repo via GitHub Contents API
`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  const rawVersion = options.version ?? options.tag;
  if (!rawVersion) {
    throw new Error('Either --version or --tag is required');
  }
  const version = normalizeVersion(rawVersion);
  if (options.version && options.tag && normalizeVersion(options.tag) !== version) {
    throw new Error(`Conflicting --version (${options.version}) and --tag (${options.tag})`);
  }
  const readToken = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.HOMEBREW_TAP_TOKEN;
  const writeToken = process.env.HOMEBREW_TAP_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN;

  let arm64Sha256 = options.arm64Sha256;
  let x64Sha256 = options.x64Sha256;

  if (options.releaseDir) {
    const resolved = await resolveChecksumsFromDir(options.releaseDir, version);
    arm64Sha256 = resolved.arm64Sha256;
    x64Sha256 = resolved.x64Sha256;
  } else if (options.fromGithubRelease || (!arm64Sha256 && !x64Sha256)) {
    const resolved = await resolveChecksumsFromRelease({
      sourceRepo: options.sourceRepo,
      tag: options.tag ?? `v${version}`,
      token: readToken,
    });
    arm64Sha256 = resolved.arm64Sha256;
    x64Sha256 = resolved.x64Sha256;
  }

  const cask = renderHomebrewCask({
    version,
    arm64Sha256,
    x64Sha256,
    sourceRepo: options.sourceRepo,
  });

  if (options.output) {
    const outPath = resolve(options.output);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, cask, 'utf8');
    console.error(`Wrote Homebrew cask to ${outPath}`);
  }

  if (options.push) {
    const result = await publishCaskToTap({
      tapRepo: options.tapRepo,
      caskPath: options.caskPath,
      content: cask,
      version,
      token: writeToken,
      branch: options.branch,
    });
    if (result.updated) {
      console.error(`Published ${options.caskPath} (${version}) to ${options.tapRepo} (${result.commitSha ?? 'ok'})`);
    } else {
      console.error(`${options.caskPath} in ${options.tapRepo} is already up to date for ${version}`);
    }
  }

  if (options.stdout || (!options.output && !options.push)) {
    process.stdout.write(cask);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`update-homebrew-cask: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
