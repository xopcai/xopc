/**
 * Detects static ESM import cycles between emitted JS chunks.
 *
 * Circular static chunk imports cause evaluation-order-dependent runtime crashes
 * (e.g. `TypeError: X is not a function` when a CJS factory `var` binding in a
 * cyclic chunk is called before that chunk finishes evaluating, or TDZ errors on
 * `const`/`class` bindings).
 */
export function findStaticChunkCycles(bundle) {
  const importsByChunk = new Map();
  for (const [key, item] of Object.entries(bundle)) {
    if (!item || item.type !== 'chunk') continue;
    const name = item.fileName || key;
    const deps = Array.isArray(item.imports) ? item.imports : [];
    importsByChunk.set(name, deps);
  }

  // Standard 3-color DFS to find deterministic elementary cycles.
  const UNVISITED = 0;
  const VISITING = 1;
  const VISITED = 2;
  const state = new Map();
  const stack = [];
  const stackIndex = new Map();
  const seenCycles = new Set();
  const cycles = [];

  const canonicalKey = (cycle) => {
    const nodes = cycle.slice(0, -1);
    if (nodes.length === 0) return '';
    let minIdx = 0;
    for (let i = 1; i < nodes.length; i++) {
      if (nodes[i] < nodes[minIdx]) minIdx = i;
    }
    const rotated = [...nodes.slice(minIdx), ...nodes.slice(0, minIdx)];
    return rotated.join(' -> ');
  };

  const dfs = (node) => {
    state.set(node, VISITING);
    stackIndex.set(node, stack.length);
    stack.push(node);

    for (const dep of importsByChunk.get(node) ?? []) {
      if (!importsByChunk.has(dep)) continue;
      const depState = state.get(dep) ?? UNVISITED;
      if (depState === UNVISITED) {
        dfs(dep);
      } else if (depState === VISITING) {
        const start = stackIndex.get(dep);
        if (start !== undefined) {
          const cycle = [...stack.slice(start), dep];
          const key = canonicalKey(cycle);
          if (!seenCycles.has(key)) {
            seenCycles.add(key);
            cycles.push(cycle);
          }
        }
      }
    }

    stack.pop();
    stackIndex.delete(node);
    state.set(node, VISITED);
  };

  const sortedNames = [...importsByChunk.keys()].sort();
  for (const name of sortedNames) {
    if ((state.get(name) ?? UNVISITED) === UNVISITED) {
      dfs(name);
    }
  }

  return cycles;
}

/** Fail the Vite/Rolldown build if emitted JS chunks contain static ESM import cycles. */
export function noCircularChunksPlugin() {
  return {
    name: 'xopc:no-circular-chunks',
    generateBundle(_options, bundle) {
      const cycles = findStaticChunkCycles(bundle);
      if (cycles.length === 0) return;
      const formatted = cycles.map((cycle, index) => `  ${index + 1}. ${cycle.join(' -> ')}`).join('\n');
      this.error(
        `Detected ${cycles.length} circular static ESM chunk import cycle(s):\n${formatted}\n` +
          'Circular chunks cause evaluation-order-dependent TypeError/ReferenceError crashes at runtime. ' +
          'Inspect build.rollupOptions.output.codeSplitting in web/vite.config.ts.',
      );
    },
  };
}
