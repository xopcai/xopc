import { Type } from '@sinclair/typebox';

export const IMAGE_RESOLUTIONS = ['1K', '2K', '4K'] as const;
export const IMAGE_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max', 'auto'] as const;
export const IMAGE_OUTPUT_FORMATS = ['png', 'jpeg', 'webp'] as const;
export const IMAGE_BACKGROUNDS = ['transparent', 'opaque', 'auto'] as const;

export const ImageResolutionSchema = Type.Union([
  Type.Literal('1K'),
  Type.Literal('2K'),
  Type.Literal('4K'),
], {
  description: 'Optional output resolution for models that support resolution tiers. Omit unless requested and supported.',
});

export const ImageQualitySchema = Type.Union([
  Type.Literal('low'),
  Type.Literal('medium'),
  Type.Literal('high'),
  Type.Literal('xhigh'),
  Type.Literal('max'),
  Type.Literal('auto'),
], {
  description: 'Optional quality tier (only supported by select models such as OpenAI/Ideogram). Omit unless explicitly needed and supported.',
});

export const ImageOutputFormatSchema = Type.Union([
  Type.Literal('png'),
  Type.Literal('jpeg'),
  Type.Literal('webp'),
], {
  description: 'Optional output image format. Omit unless explicitly needed.',
});

export const ImageBackgroundSchema = Type.Union([
  Type.Literal('transparent'),
  Type.Literal('opaque'),
  Type.Literal('auto'),
], {
  description: 'Optional background mode (transparent requires alpha support). Omit unless explicitly needed.',
});

/** Shared parameter properties for the `image_generation` tool. */
export function buildSharedImageGenerationProperties(maxCount: number) {
  return {
    prompt: Type.Optional(Type.String({ minLength: 1, maxLength: 4000, description: 'Visual prompt for generation or editing.' })),
    aspectRatio: Type.Optional(Type.String({ maxLength: 20, description: 'Optional aspect ratio (e.g. 1:1, 16:9, 9:16). Omit unless requested.' })),
    resolution: Type.Optional(ImageResolutionSchema),
    quality: Type.Optional(ImageQualitySchema),
    outputFormat: Type.Optional(ImageOutputFormatSchema),
    background: Type.Optional(ImageBackgroundSchema),
    count: Type.Optional(Type.Integer({ minimum: 1, maximum: maxCount, description: `Number of images (1–${maxCount}, default 1).` })),
  };
}
