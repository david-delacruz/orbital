import { defineConfig } from 'vitest/config';

// Explicit second config for the real kind-cluster exit-gate spec (P2.15) — excluded from
// evals/vitest.config.ts's default `pnpm test` include (CI never has a kind cluster; see that
// file's own `exclude` entry). This config runs ONLY the integration spec, on demand, via
// `pnpm -F evals exec vitest run --config vitest.integration.config.ts`.
export default defineConfig({
  test: {
    globals: true,
    include: [
      'src/exit-gate.integration.spec.ts',
      'src/exit-gate-phase3.integration.spec.ts',
      'src/exit-gate-phase4.integration.spec.ts',
      'src/exit-gate-apply-recommendations.integration.spec.ts',
      'src/exit-gate-network-orbit.integration.spec.ts',
      'src/exit-gate-identity-orbit.integration.spec.ts',
      'src/exit-gate-posture-orbit.integration.spec.ts',
    ],
    environment: 'node',
    // Hooks shell out to kind/kubectl/helm on a shared runner; the 10 s default flaked twice in the release `kind` job.
    hookTimeout: 120_000,
  },
});
