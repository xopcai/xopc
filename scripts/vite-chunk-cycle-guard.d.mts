import type { Plugin } from 'vite';

export type BundleChunkLike = {
  type: string;
  fileName?: string;
  imports?: readonly string[];
};

export function findStaticChunkCycles(bundle: Record<string, BundleChunkLike>): string[][];
export function noCircularChunksPlugin(): Plugin;
