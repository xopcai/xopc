import { defineConfig } from 'vitest/config';
import ts from 'typescript';

export default defineConfig({
  resolve: { extensions: ['.mjs', '.js', '.ts', '.tsx', '.json', '.ets'] },
  plugins: [
    {
      name: 'arkts-native-so-stub',
      resolveId(id) {
        if (id === 'libxopc_link_napi.so') return '\0virtual:libxopc_link_napi.so';
        if (id === '@kit.AbilityKit') return '\0virtual:kit-ability';
      },
      load(id) {
        if (id === '\0virtual:libxopc_link_napi.so') return 'export default undefined;';
        if (id === '\0virtual:kit-ability') {
          return `export const bundleManager = {
            BundleFlag: { GET_BUNDLE_INFO_DEFAULT: 0 },
            getBundleInfoForSelfSync: () => ({ versionName: '0.1.0-test', versionCode: 1 }),
          };`;
        }
      },
    },
    {
      name: 'arkts-service-tests',
      transform(source, id) {
        if (!id.endsWith('.ets')) return;
        return ts.transpileModule(source, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
          fileName: id.replace(/\.ets$/, '.ts'),
        }).outputText;
      },
    },
  ],
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
