import { Type } from '@sinclair/typebox';

export const IMAGE_RESOLUTIONS = ['1K', '2K', '4K'] as const;
export const IMAGE_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max', 'auto'] as const;
export const IMAGE_OUTPUT_FORMATS = ['png', 'jpeg', 'webp'] as const;
export const IMAGE_BACKGROUNDS = ['transparent', 'opaque', 'auto'] as const;

export const ImageResolutionSchema = Type.Union([
  Type.Literal('1K'),
  Type.Literal('2K'),
  Type.Literal('4K'),
]);

export const ImageQualitySchema = Type.Union([
  Type.Literal('low'),
  Type.Literal('medium'),
  Type.Literal('high'),
  Type.Literal('xhigh'),
  Type.Literal('max'),
  Type.Literal('auto'),
]);

export const ImageOutputFormatSchema = Type.Union([
  Type.Literal('png'),
  Type.Literal('jpeg'),
  Type.Literal('webp'),
]);

export const ImageBackgroundSchema = Type.Union([
  Type.Literal('transparent'),
  Type.Literal('opaque'),
  Type.Literal('auto'),
]);

/** Shared parameter properties across sync (workspace) and async (chat card) `image_generation` tools. */
export function buildSharedImageGenerationProperties(maxCount: number) {
  return {
    prompt: Type.Optional(Type.String({ minLength: 1, maxLength: 4000, description: 'Visual prompt for generation or editing.' })),
    aspectRatio: Type.Optional(Type.String({ maxLength: 20, description: 'Aspect ratio (e.g. 1:1, 16:9, 9:16).' })),
    resolution: Type.Optional(ImageResolutionSchema),
    quality: Type.Optional(ImageQualitySchema),
    outputFormat: Type.Optional(ImageOutputFormatSchema),
    background: Type.Optional(ImageBackgroundSchema),
    count: Type.Optional(Type.Integer({ minimum: 1, maximum: maxCount, description: `Number of images (1–${maxCount}, default 1).` })),
  };
}
