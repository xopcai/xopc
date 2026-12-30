import { open, readFile } from 'node:fs/promises';

import {
  applyAigcComplianceToMediaBuffer,
  shouldEmbedImplicitMetadata,
  type AigcCreationKind,
} from '../compliance/aigc-metadata.js';
import type { ResolvedCompliancePolicy } from '../compliance/profiles.js';
import { assertSafeUrl } from '../infra/http/ssrf-guard.js';
import {
  deleteGeneratedArtifact,
  generatedArtifactExists,
  readGeneratedMediaArtifact,
  writeGeneratedMediaArtifact,
} from '../media/generation/artifact-store.js';
import { resolveMediaBufferPath } from '../media/store.js';
import type { MusicProvider } from './provider.js';

const MAX_AUDIO_BYTES = 24 * 1024 * 1024;

function musicArtifactFilename(id: string): string {
  return `music-${id}.mp3`;
}

export function musicArtifactPath(id: string): string {
  return resolveMediaBufferPath(musicArtifactFilename(id), 'outbound');
}

export async function musicArtifactExists(id: string): Promise<boolean> {
  return generatedArtifactExists(musicArtifactPath(id), MAX_AUDIO_BYTES);
}

export async function deleteMusicArtifact(id: string): Promise<void> {
  await deleteGeneratedArtifact(musicArtifactFilename(id));
}

export async function saveMusicArtifact(
  id: string,
  provider: MusicProvider,
  source: string,
  canPublish: () => boolean,
  key?: string,
  compliance?: {
    policy: ResolvedCompliancePolicy;
    isCloudOrigin?: boolean;
    contentProducerOverride?: string;
  },
): Promise<void> {
  const url = new URL(source);
  const download = provider.downloadAudio && key
    ? () => provider.downloadAudio!(key, url)
    : undefined;
  if (url.protocol !== 'https:' || url.username || url.password || url.port || (!download && !provider.allowsAudioHost(url.hostname))) {
    throw new Error('Music provider returned an untrusted audio URL.');
  }
  await assertSafeUrl(url);

  const response = download
    ? await download()
    : await fetch(url, { signal: AbortSignal.timeout(45_000), redirect: 'error' });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_AUDIO_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Music download failed or exceeded the size limit.');
  }

  await writeGeneratedMediaArtifact(
    musicArtifactPath(id),
    response.body as ReadableStream<Uint8Array>,
    {
      maxBytes: MAX_AUDIO_BYTES,
      sizeLimitError: 'Generated music exceeds the size limit.',
      publishMode: 'link',
      inspectAndFinalize: async (file, size) => {
        const header = Buffer.alloc(10);
        const { bytesRead } = await file.read(header);
        if (bytesRead !== header.length) throw new Error('Music provider returned incomplete MP3 audio.');
        let frameOffset = 0;
        if (header.subarray(0, 3).toString('ascii') === 'ID3') {
          const tagSize = header.subarray(6, 10);
          if (tagSize.some(byte => byte > 0x7f)) throw new Error('Music provider returned an invalid ID3 tag.');
          const footerSize = header[3] === 4 && (header[5] & 0x10) !== 0 ? 10 : 0;
          frameOffset = tagSize.reduce((length, byte) => (length << 7) | byte, 0) + 10 + footerSize;
        }
        const frame = Buffer.alloc(4);
        const frameRead = await file.read(frame, 0, frame.length, frameOffset);
        if (frameRead.bytesRead !== frame.length || size <= frameOffset + frame.length
          || frame[0] !== 0xff || (frame[1] & 0xe6) !== 0xe2 || (frame[1] & 0x18) === 0x08
          || (frame[2] & 0xf0) === 0xf0 || (frame[2] & 0x0c) === 0x0c) {
          throw new Error('Music provider returned invalid MP3 audio.');
        }
      },
      beforePublish: async (temporary) => {
        if (!canPublish()) return false;
        if (compliance && shouldEmbedImplicitMetadata(compliance.policy, { isCloudOrigin: compliance.isCloudOrigin })) {
          const rawAudio = await readFile(temporary);
          const compliant = applyAigcComplianceToMediaBuffer(rawAudio, 'audio/mpeg', {
            policy: compliance.policy,
            produceId: `music:${id}`,
            isCloudOrigin: compliance.isCloudOrigin,
            contentProducerOverride: compliance.contentProducerOverride,
          });
          if (compliant.modified && compliant.buffer.length <= MAX_AUDIO_BYTES) {
            const handle = await open(temporary, 'w', 0o600);
            try {
              await handle.writeFile(compliant.buffer);
              await handle.sync();
            } finally {
              await handle.close();
            }
          }
        }
      },
    },
  );
}

export async function readMusicArtifact(
  id: string,
  rangeHeader?: string,
  download = false,
  headOnly = false,
  options?: { aigcKind?: AigcCreationKind },
): Promise<Response> {
  return readGeneratedMediaArtifact(musicArtifactPath(id), {
    maxBytes: MAX_AUDIO_BYTES,
    contentType: 'audio/mpeg',
    downloadFilename: 'music.mp3',
    rangeHeader,
    download,
    headOnly,
    aigcKind: options?.aigcKind,
  });
}
