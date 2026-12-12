import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  // Keep the starter on the flat config export that actually runs under the pinned ESLint/Next toolchain.
  ...nextCoreWebVitals,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "release/**",
    "dist/**",
    "next-env.d.ts",
    ".zwork/**",
    // Vendored pixel-art office (MIT, pixel-agents). Its React patterns predate
    // the React Compiler lint rules (refs updated during render, etc.) and the
    // code is kept close to upstream so it can be re-synced.
    "src/pixel-agents/**",
  ]),
]);
