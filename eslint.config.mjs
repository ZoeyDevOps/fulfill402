// Lint configuration for the workspace (docs/CI_AND_RELEASE.md). Typescript sources only; generated and
// local artefacts are ignored. Rules are the recommended sets, so a finding is a real defect rather than a
// style preference — formatting is prettier's job (.prettierrc.json).
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/.local/**",
      "**/test-results/**",
      "**/playwright-report/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parserOptions: { ecmaVersion: 2023, sourceType: "module" },
      globals: { console: "readonly", process: "readonly", Buffer: "readonly", __dirname: "readonly" },
    },
    rules: {
      // The suites assert with node:assert and deliberately keep unused catch bindings for the failure path.
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none" }],
    },
  },
  {
    files: ["**/test/**", "**/*.test.ts", "**/*.test.tsx", "**/tests/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);
