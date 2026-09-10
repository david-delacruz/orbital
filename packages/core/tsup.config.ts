import { defineConfig } from 'tsup';

export default defineConfig({
  // 'verdict' is a second, browser-safe entry point: packages/ui needs `orbitsInvolved`
  // (a real value import), but the root barrel (`index`) transitively re-exports
  // prometheus-sink.ts (node:http) and audit-log (fs) -- loading it client-side crashes
  // Vite's browser build. `src/verdict/index.ts` and everything it imports has zero
  // node-builtin dependencies (verified: no `from 'node:*'` anywhere under src/verdict/,
  // and its only cross-module import, audit-log/types.js, is type-only). See
  // packages/core/package.json's `exports` map for how this is published.
  entry: { index: 'src/index.ts', verdict: 'src/verdict/index.ts' },
  format: ['esm'],
  dts: true,
  clean: true,
});
