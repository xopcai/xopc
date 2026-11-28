import { z } from 'zod';

import type { EndpointKind, EndpointToolDescriptor } from './index.js';

export const ARTIFACT_URI_PATTERN = '^artifact://sha256/[a-f0-9]{64}$';
export const ARTIFACT_SHA256_PATTERN = '^[a-f0-9]{64}$';
export const ARTIFACT_MAX_PATH_LENGTH = 4096;
export const ARTIFACT_MAX_URL_LENGTH = 2048;

export const artifactUriSchema = z.string().regex(new RegExp(ARTIFACT_URI_PATTERN));
export type ArtifactUri = z.infer<typeof artifactUriSchema>;

const relativePathSchema = {
  type: 'string',
  minLength: 1,
  maxLength: ARTIFACT_MAX_PATH_LENGTH,
} as const;

const presignedUrlSchema = {
  type: 'string',
  format: 'uri',
  minLength: 8,
  maxLength: ARTIFACT_MAX_URL_LENGTH,
} as const;

const sha256Schema = {
  type: 'string',
  pattern: ARTIFACT_SHA256_PATTERN,
} as const;

const artifactUriJsonSchema = {
  type: 'string',
  pattern: ARTIFACT_URI_PATTERN,
} as const;

export const ARTIFACT_EXPORT_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['relativePath', 'uploadUrl'],
  properties: {
    workspaceId: {
      type: 'string',
      pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$',
    },
    relativePath: relativePathSchema,
    uploadUrl: presignedUrlSchema,
    maxBytes: { type: 'integer', minimum: 1 },
  },
} as const;

export const ARTIFACT_EXPORT_OUTPUT_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: 1,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'value'],
    properties: {
      type: { const: 'json' },
      value: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['ok', 'error'],
            properties: {
              ok: { const: false },
              error: { type: 'string', pattern: '^ARTIFACT_[A-Z_]+$', maxLength: 100 },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['ok', 'result'],
            properties: {
              ok: { const: true },
              result: {
                type: 'object',
                additionalProperties: false,
                required: ['artifactUri', 'sha256', 'size', 'mimeType'],
                properties: {
                  artifactUri: artifactUriJsonSchema,
                  sha256: sha256Schema,
                  size: { type: 'integer', minimum: 0 },
                  mimeType: { type: 'string', minLength: 1, maxLength: 255 },
                },
              },
            },
          },
        ],
      },
    },
  },
} as const;

export const ARTIFACT_IMPORT_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['artifactUri', 'downloadUrl', 'expectedSha256', 'relativePath'],
  properties: {
    workspaceId: {
      type: 'string',
      pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$',
    },
    artifactUri: artifactUriJsonSchema,
    downloadUrl: presignedUrlSchema,
    expectedSha256: sha256Schema,
    expectedSize: { type: 'integer', minimum: 0 },
    relativePath: relativePathSchema,
  },
} as const;

export const ARTIFACT_IMPORT_OUTPUT_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: 1,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'value'],
    properties: {
      type: { const: 'json' },
      value: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['ok', 'error'],
            properties: {
              ok: { const: false },
              error: { type: 'string', pattern: '^ARTIFACT_[A-Z_]+$', maxLength: 100 },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['ok', 'result'],
            properties: {
              ok: { const: true },
              result: {
                type: 'object',
                additionalProperties: false,
                required: ['relativePath', 'sha256', 'size'],
                properties: {
                  relativePath: relativePathSchema,
                  sha256: sha256Schema,
                  size: { type: 'integer', minimum: 0 },
                },
              },
            },
          },
        ],
      },
    },
  },
} as const;

export const ARTIFACT_CAPABLE_ENDPOINT_KINDS = ['sandbox', 'desktop', 'mobile', 'bridge'] as const;
export type ArtifactCapableEndpointKind = (typeof ARTIFACT_CAPABLE_ENDPOINT_KINDS)[number];

export function endpointArtifactExportDescriptor(kind: ArtifactCapableEndpointKind & EndpointKind): EndpointToolDescriptor {
  const isSandbox = kind === 'sandbox';
  const isBridge = kind === 'bridge';
  return {
    name: `${kind}.artifact.export`,
    title: isSandbox ? 'Export a sandbox file to an artifact handle' : `Export a file from this ${kind} endpoint`,
    description: isSandbox
      ? 'Stream a file from the isolated cloud sandbox workspace to a presigned object-storage URL and return its immutable artifact://sha256/<hex> URI.'
      : 'Upload a file within an authorized directory to a presigned object-storage URL and return its immutable artifact://sha256/<hex> URI without routing file bytes through the Brain.',
    inputSchema: ARTIFACT_EXPORT_INPUT_SCHEMA,
    outputSchema: ARTIFACT_EXPORT_OUTPUT_SCHEMA,
    policyId: isSandbox ? 'sandbox.isolated-compute' : isBridge ? 'bridge.authorized-artifact' : 'personal.foreground-read',
    sensitivity: isSandbox ? 'public' : 'personal',
    effect: 'read',
    confirmation: isSandbox || isBridge ? 'never' : 'always',
    requiresForeground: !isSandbox && !isBridge,
    requiredPermissions: ['artifact-export'],
    timeoutMs: isSandbox ? 600_000 : 120_000,
    maxConcurrency: isSandbox ? 8 : 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };
}

export function endpointArtifactImportDescriptor(kind: ArtifactCapableEndpointKind & EndpointKind): EndpointToolDescriptor {
  const isSandbox = kind === 'sandbox';
  const isBridge = kind === 'bridge';
  return {
    name: `${kind}.artifact.import`,
    title: isSandbox ? 'Import an artifact handle into the sandbox workspace' : `Import an artifact file onto this ${kind} endpoint`,
    description: isSandbox
      ? 'Download an immutable artifact from a presigned URL, verify its SHA-256 digest, and materialize it inside the isolated cloud sandbox workspace.'
      : 'Download an immutable artifact from a presigned URL, verify its SHA-256 digest before writing, and place it inside an authorized directory.',
    inputSchema: ARTIFACT_IMPORT_INPUT_SCHEMA,
    outputSchema: ARTIFACT_IMPORT_OUTPUT_SCHEMA,
    policyId: isSandbox ? 'sandbox.isolated-compute' : isBridge ? 'bridge.authorized-artifact' : 'user.foreground-write',
    sensitivity: isSandbox ? 'public' : 'personal',
    effect: 'write',
    confirmation: isSandbox || isBridge ? 'never' : 'always',
    requiresForeground: !isSandbox && !isBridge,
    requiredPermissions: ['artifact-import'],
    timeoutMs: isSandbox ? 600_000 : 120_000,
    maxConcurrency: isSandbox ? 8 : 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };
}
