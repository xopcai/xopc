import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { dependencyInventoryPlugin } from '../scripts/electron-dependency-inventory.mjs';
import { noCircularChunksPlugin } from '../scripts/vite-chunk-cycle-guard.mjs';

import webPkg from './package.json' with { type: 'json' };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const gatewayTarget = 'http://127.0.0.1:18790';

function tryGitSha(): string {
  try {
    return execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

export default defineConfig(({ mode }) => ({
  define: {
    __XOPC_WEB_VERSION__: JSON.stringify(webPkg.version),
    __XOPC_WEB_COMMIT__: JSON.stringify(process.env.VITE_XOPC_WEB_COMMIT ?? tryGitSha()),
    __XOPC_WEB_BUILD_TIME__: JSON.stringify(process.env.VITE_XOPC_WEB_BUILD_TIME ?? new Date().toISOString()),
  },
  plugins: [
    dependencyInventoryPlugin(repoRoot),
    noCircularChunksPlugin(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: '../dist/gateway/static/root',
    emptyOutDir: true,
    // The Gateway console CSP permits same-origin fonts.
    assetsInlineLimit: (filePath) => /\.(?:woff2?|ttf|otf|eot)$/i.test(filePath) ? false : undefined,
    // Production gateway UI ships inside Electron; sourcemaps add ~20MB with no runtime benefit.
    sourcemap: mode !== 'production' || process.env.VITE_SOURCEMAP === '1',
    target: 'es2022',
    rollupOptions: {
      output: {
        // Keep route imports lazy, but avoid hundreds of small module requests
        // queued behind the Gateway's per-origin HTTP/1.1 connection limit.
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /node_modules[/\\](react|react-dom|react-router-dom)[/\\]/, priority: 4 },
            { name: 'vendor-swr', test: /node_modules[/\\]swr[/\\]/, priority: 3 },
            { name: 'vendor-icons', test: /node_modules[/\\]lucide-react[/\\]/, priority: 3 },
            // Keep eager language registration independent of route chunk evaluation order.
            { name: 'vendor-markdown', test: /node_modules[/\\](highlight\.js|marked|marked-highlight)[/\\]/, priority: 3 },
            { name: 'shell', tags: ['$initial'], priority: 2 },
            // Do not merge lazy route subgroups with `entriesAwareMergeThreshold`:
            // Rolldown merges small subgroups without preserving DAG order, which
            // creates circular static ESM chunk imports and breaks CJS factory
            // bindings at evaluation time (e.g. `TypeError: X is not a function`).
          ],
        },
      },
    },
  },
  server: {
    port: 3000,
    open: false,
    proxy: {
      '^/s(?:/|$)': { target: gatewayTarget, changeOrigin: true },
      '/api': {
        target: gatewayTarget,
        // Phone tickets bind to the browser-facing origin, including the dev proxy port.
        changeOrigin: false,
        ws: true,
      },
      '/health': {
        target: gatewayTarget,
        changeOrigin: true,
      },
      '/api/health': {
        target: gatewayTarget,
        changeOrigin: true,
      },
      '/status': {
        target: gatewayTarget,
        changeOrigin: true,
      },
    },
  },
}));
