import tseslint from 'typescript-eslint';

export default [
  // Global ignores
  {
    ignores: [
      "dist/**",
      ".cache/",
      ".xopc-evals/**",
      "docs/**",
      "node_modules/**",
      "web/**",
      "apps/**",
      "**/*.js",
      "**/*.js.map",
      "**/*.d.ts",
      "**/*.d.ts.map",
      "*.js",
      "*.mjs",
    ],
  },
  // TypeScript source files in src/
  {
    files: ["src/**/*.ts"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parser: tseslint.parser,
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "off",
      "no-console": "off",
    },
  },
];
