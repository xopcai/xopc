import {
  appendMp4AigcMetadataToFile,
  type AigcCreationKind,
} from '../compliance/aigc-metadata.js';
import type { ResolvedCompliancePolicy } from '../compliance/profiles.js';
import {
  deleteGeneratedArtifact,
  generatedArtifactExists,
  readGeneratedMediaArtifact,
  writeGeneratedMediaArtifact,
} from '../media/generation/artifact-store.js';
import { resolveMediaBufferPath } from '../media/store.js';

const VIDEO_ARTIFACT_MAX_BYTES = 256 * 1024 * 1024;

function videoArtifactFilename(jobId: string): string {
  return `wan-${jobId}.mp4`;
}

export function videoArtifactPath(jobId: string): string {
  return resolveMediaBufferPath(videoArtifactFilename(jobId), 'outbound');
}

export async function deleteVideoArtifact(jobId: string): Promise<void> {
  await deleteGeneratedArtifact(videoArtifactFilename(jobId));
}

export async function videoArtifactExists(jobId: string): Promise<boolean> {
  return generatedArtifactExists(videoArtifactPath(jobId), VIDEO_ARTIFACT_MAX_BYTES);
}

export async function storeVideoArtifact(
  jobId: string,
  response: Response,
  compliance?: {
    policy: ResolvedCompliancePolicy;
    isCloudOrigin?: boolean;
    contentProducerOverride?: string;
  },
): Promise<void> {
  await writeGeneratedMediaArtifact(
    videoArtifactPath(jobId),
    response.body as ReadableStream<Uint8Array>,
    {
      maxBytes: VIDEO_ARTIFACT_MAX_BYTES,
      sizeLimitError: 'Generated video exceeds the media size limit',
      publishMode: 'rename',
      inspectAndFinalize: async (file, size) => {
        const header = Buffer.alloc(12);
        const { bytesRead } = await file.read(header);
        if (bytesRead < header.length || header.toString('ascii', 4, 8) !== 'ftyp') {
          throw new Error('Video provider returned an invalid MP4');
        }
        if (compliance) {
          await appendMp4AigcMetadataToFile(file, size, {
            policy: compliance.policy,
            produceId: `video:${jobId}`,
            isCloudOrigin: compliance.isCloudOrigin,
            contentProducerOverride: compliance.contentProducerOverride,
          });
        }
      },
    },
  );
}

export async function readVideoArtifact(
  jobId: string,
  rangeHeader?: string,
  download = false,
  headOnly = false,
  options?: { aigcKind?: AigcCreationKind },
): Promise<Response> {
  return readGeneratedMediaArtifact(videoArtifactPath(jobId), {
    maxBytes: VIDEO_ARTIFACT_MAX_BYTES,
    contentType: 'video/mp4',
    downloadFilename: 'generated-video.mp4',
    rangeHeader,
    download,
    headOnly,
    aigcKind: options?.aigcKind,
  });
}
