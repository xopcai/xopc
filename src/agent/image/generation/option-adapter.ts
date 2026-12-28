import {
  isSupportedImageSize,
  normalizeImageGeometry,
  type ImageGeometry,
} from '@xopcai/image-providers';

import { getImageGenerationProvider } from './provider-registry.js';
import type {
  ImageGenerationBackground,
  ImageGenerationOutputFormat,
  ImageGenerationProviderCapabilities,
  ImageGenerationQuality,
  ImageGenerationResolution,
} from './types.js';

const QUALITY_SCALE: ReadonlyArray<Exclude<ImageGenerationQuality, 'auto'>> = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

const TARGET_PIXELS = 1024 * 1024;

export interface AdaptableImageOptions {
  size?: string;
  aspectRatio?: string;
  resolution?: ImageGenerationResolution;
  quality?: ImageGenerationQuality;
  outputFormat?: ImageGenerationOutputFormat;
  background?: ImageGenerationBackground;
}

/**
 * Resolve exact capabilities for a `provider/model` reference when registered.
 * Returns `undefined` for unknown providers or unregistered model IDs.
 */
export function resolveImageModelCapabilities(
  modelRef: string | null | undefined,
): ImageGenerationProviderCapabilities | undefined {
  const trimmed = modelRef?.trim();
  if (!trimmed) return undefined;
  const slash = trimmed.indexOf('/');
  if (slash <= 0 || slash >= trimmed.length - 1) return undefined;
  const providerId = trimmed.slice(0, slash);
  const modelId = trimmed.slice(slash + 1);
  const provider = getImageGenerationProvider(providerId);
  if (!provider) return undefined;
  if (provider.modelCapabilities?.[modelId]) {
    return provider.modelCapabilities[modelId];
  }
  return provider.models.includes(modelId) ? provider.capabilities : undefined;
}

/**
 * Adapt soft, provider-specific optional parameters (such as `quality`, default `background`,
 * unsupported `resolution`, or pixel-bounded `aspectRatio`) to the target model's declared
 * capabilities, while preserving hard user constraints (like `background: "transparent"`,
 * explicit `size`, or declared format/resolution mismatches) for strict validation.
 */
export function adaptImageOptionsForCapabilities<T extends AdaptableImageOptions>(
  request: T,
  caps: ImageGenerationProviderCapabilities | undefined,
  editing = false,
): T {
  if (!caps) return request;

  const mode = editing ? caps.edit : caps.generate;
  const geometry = editing && caps.edit?.geometry ? caps.edit.geometry : caps.geometry;
  let next: AdaptableImageOptions = { ...request };

  // 1. Quality: drop when unsupported or 'auto' is unsupported; clamp tier when a subset is supported.
  if (request.quality) {
    const supportedQualities = caps.output?.qualities ?? [];
    if (!supportedQualities.includes(request.quality)) {
      if (supportedQualities.length === 0 || request.quality === 'auto') {
        delete next.quality;
      } else {
        const mapped = mapQualityToClosestSupported(request.quality, supportedQualities);
        if (mapped) {
          next.quality = mapped;
        } else {
          delete next.quality;
        }
      }
    }
  }

  // 2. Background: drop 'auto' (and default 'opaque' when model exposes no background selector);
  // preserve 'transparent' so strict validation rejects it when alpha is unsupported.
  if (request.background) {
    const supportedBackgrounds = caps.output?.backgrounds ?? [];
    if (!supportedBackgrounds.includes(request.background)) {
      if (request.background === 'auto' || (request.background === 'opaque' && supportedBackgrounds.length === 0)) {
        delete next.background;
      }
    }
  }

  // 3. Output format: drop only when the model declares no format list at all.
  if (request.outputFormat) {
    const supportedFormats = caps.output?.formats ?? [];
    if (supportedFormats.length === 0) {
      delete next.outputFormat;
    }
  }

  // 4. Resolution: translate to `size` for size-tier models (e.g. Seedream / Wan),
  // or drop when the model exposes no resolution selector at all.
  if (request.resolution) {
    const supportedResolutions = geometry?.resolutions ?? [];
    if (!mode?.supportsResolution) {
      if (
        !next.size
        && !next.aspectRatio
        && mode?.supportsSize
        && geometry?.sizes?.includes(request.resolution)
      ) {
        next.size = request.resolution;
        delete next.resolution;
      } else if (supportedResolutions.length === 0) {
        delete next.resolution;
      }
    }
  }

  // 5. Geometry: first apply standard exact-size normalization, then resolve exact pixel dimensions
  // for pixel-bounded models (e.g. OpenAI / DashScope / FLUX / Zhipu / TokenHub).
  next = normalizeImageGeometry(next, caps, editing);
  if (
    typeof next.aspectRatio === 'string'
    && !mode?.supportsAspectRatio
    && mode?.supportsSize
    && !next.size
    && !next.resolution
    && geometry?.pixels
  ) {
    const resolvedSize = resolveExactPixelSizeForAspectRatio(next.aspectRatio, geometry);
    if (resolvedSize) {
      delete next.aspectRatio;
      next.size = resolvedSize;
    }
  }

  return next as T;
}

export function formatImageCapabilitiesSummary(caps: ImageGenerationProviderCapabilities): string {
  const parts: string[] = [];
  if (caps.generate?.maxCount && caps.generate.maxCount > 1) {
    parts.push(`maxCount=${caps.generate.maxCount}`);
  }
  if (caps.generate?.supportsAspectRatio && caps.geometry?.aspectRatios?.length) {
    parts.push(`aspectRatios=[${caps.geometry.aspectRatios.join(', ')}]`);
  } else if (caps.generate?.supportsSize) {
    if (caps.geometry?.pixels) {
      parts.push('aspectRatios=flexible(pixels)');
    } else if (caps.geometry?.sizes?.length) {
      parts.push(`sizes=[${caps.geometry.sizes.join(', ')}]`);
    }
  }
  if (caps.generate?.supportsResolution && caps.geometry?.resolutions?.length) {
    parts.push(`resolutions=[${caps.geometry.resolutions.join(', ')}]`);
  }
  if (caps.output?.qualities?.length) {
    parts.push(`qualities=[${caps.output.qualities.join(', ')}]`);
  }
  if (caps.output?.formats?.length) {
    parts.push(`formats=[${caps.output.formats.join(', ')}]`);
  }
  if (caps.output?.backgrounds?.length) {
    parts.push(`backgrounds=[${caps.output.backgrounds.join(', ')}]`);
  }
  if (caps.edit?.enabled) {
    parts.push('edit=supported');
  }
  return parts.join('; ');
}

export function formatImageCapabilityError(
  message: string,
  modelRef: string,
  caps: ImageGenerationProviderCapabilities,
): string {
  const summary = formatImageCapabilitiesSummary(caps);
  return summary
    ? `${message}. Active model ${modelRef} supports: ${summary}. Omit unsupported optional parameters.`
    : `${message}. Omit unsupported optional parameters for ${modelRef}.`;
}

function mapQualityToClosestSupported(
  requested: Exclude<ImageGenerationQuality, 'auto'>,
  supported: ReadonlyArray<ImageGenerationQuality>,
): ImageGenerationQuality | undefined {
  const targetIdx = QUALITY_SCALE.indexOf(requested);
  if (targetIdx < 0) return undefined;

  let best: ImageGenerationQuality | undefined;
  let bestDistance = Infinity;
  for (const candidate of supported) {
    if (candidate === 'auto') continue;
    const candidateIdx = QUALITY_SCALE.indexOf(candidate);
    if (candidateIdx < 0) continue;
    const distance = Math.abs(candidateIdx - targetIdx);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function lcm(a: number, b: number): number {
  return (a / gcd(a, b)) * b;
}

function resolveExactPixelSizeForAspectRatio(
  aspectRatio: string,
  geometry: ImageGeometry,
): string | undefined {
  const bounds = geometry.pixels;
  if (!bounds || bounds.step <= 0) return undefined;
  const match = /^(\d+):(\d+)$/.exec(aspectRatio.trim());
  if (!match) return undefined;
  const rawW = Number(match[1]);
  const rawH = Number(match[2]);
  if (!Number.isSafeInteger(rawW) || !Number.isSafeInteger(rawH) || rawW <= 0 || rawH <= 0) {
    return undefined;
  }

  const divisor = gcd(rawW, rawH);
  const rw = rawW / divisor;
  const rh = rawH / divisor;
  if (Math.max(rw / rh, rh / rw) > bounds.maxRatio) return undefined;

  const step = bounds.step;
  const kStep = lcm(step / gcd(rw, step), step / gcd(rh, step));
  const minK = Math.max(
    bounds.minEdge / rw,
    bounds.minEdge / rh,
    Math.sqrt(bounds.minPixels / (rw * rh)),
  );
  const maxK = Math.min(
    bounds.maxEdge / rw,
    bounds.maxEdge / rh,
    Math.sqrt(bounds.maxPixels / (rw * rh)),
  );

  const kLow = Math.ceil(minK / kStep) * kStep;
  const kHigh = Math.floor(maxK / kStep) * kStep;
  if (kLow <= 0 || kLow > kHigh) return undefined;

  const targetPixels = Math.min(bounds.maxPixels, Math.max(bounds.minPixels, TARGET_PIXELS));
  const idealK = Math.sqrt(targetPixels / (rw * rh));
  const clampedIdeal = Math.min(kHigh, Math.max(kLow, idealK));

  const candidates = new Set<number>([
    Math.max(kLow, Math.floor(clampedIdeal / kStep) * kStep),
    Math.min(kHigh, Math.ceil(clampedIdeal / kStep) * kStep),
  ]);

  let bestSize: string | undefined;
  let bestDelta = Infinity;
  for (const k of candidates) {
    if (k < kLow || k > kHigh) continue;
    const width = rw * k;
    const height = rh * k;
    const candidate = `${width}x${height}`;
    if (!isSupportedImageSize(candidate, geometry)) continue;
    const delta = Math.abs(width * height - targetPixels);
    if (delta < bestDelta) {
      bestDelta = delta;
      bestSize = candidate;
    }
  }
  return bestSize;
}
