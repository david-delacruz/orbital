/// <reference types="node" />
// This is a Node-side build-tooling test (not browser code), so it needs ambient Node types.
// packages/ui's tsconfig intentionally scopes `types` to ["vitest/globals"] for the rest of
// the (browser) package; @types/node is already present at the workspace root (a transitive
// devDependency of other packages) -- this reference pulls it in for this file only, without
// adding a new dependency or widening the package's global tsconfig types.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Regression guard for the "blank white page" bug: @orbital/core's full barrel
// (dist/index.js) transitively imports Node.js builtins -- node:http via
// prometheus-sink.ts, node:fs/node:os/node:path/node:child_process via audit-log and the
// @ai-craft/* transitive deps pulled in by model-router.ts/run-observer.ts. Vite
// externalizes any Node builtin it resolves while building the browser bundle, and the
// externalized stub throws the instant client code touches it -- crashing the whole React
// app before it can mount (`Module "http" has been externalized for browser compatibility.
// Cannot access "http.createServer" in client code.`). packages/ui's production entry
// chain must never resolve a bare Node builtin specifier. A value (non-type-only) import
// from @orbital/core's package ROOT -- instead of a browser-safe subpath such as
// '@orbital/core/verdict' -- risks reintroducing this exact crash.

const uiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const viteBin = path.join(uiRoot, 'node_modules', '.bin', 'vite');
const coreVerdictDist = path.resolve(uiRoot, '../core/dist/verdict.js');

describe('packages/ui production build (browser-safety regression)', () => {
  it('Regression: never resolves a Node.js builtin module while building the browser bundle', () => {
    // Spawn with a clean env: vitest's own process sets VITEST=true / NODE_ENV=test, and
    // when a child `vite build` inherits those it silently changes Vite's own resolve
    // behavior (verified: with them inherited, the exact externalization warnings this test
    // guards against never appear at all, defeating the test). A real `pnpm -F @orbital/ui
    // build` run (the production path this guards) never has those vars set, so clearing
    // them here reproduces the real build environment, not the vitest-host environment.
    const childEnv = { ...process.env };
    delete childEnv.VITEST;
    delete childEnv.NODE_ENV;

    const result = spawnSync(viteBin, ['build', '--logLevel', 'warn'], {
      cwd: uiRoot,
      encoding: 'utf8',
      env: childEnv,
    });

    expect(result.status).toBe(0);

    const combinedOutput = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const nodeBuiltinExternalizedWarnings = combinedOutput
      .split('\n')
      .filter((line) => line.includes('externalized for browser compatibility'));

    expect(nodeBuiltinExternalizedWarnings).toEqual([]);
  }, 30000);

  it('Variant: the @orbital/core/verdict subpath build itself never imports a Node.js builtin', () => {
    // Distinct from the test above: this checks the architectural boundary contract
    // directly at the source artifact, independent of whether a given consumer's bundler
    // happens to tree-shake the unused code away. Walks tsup's own emitted relative
    // imports (e.g. the shared "./chunk-*.js") so a future regression leaking a node:
    // builtin into a shared chunk is caught even though verdict.js's own top-level
    // content wouldn't mention it directly. Requires `pnpm -F @orbital/core build` to
    // have run first (same precondition the ui build itself already has).
    expect(existsSync(coreVerdictDist)).toBe(true);

    const nodeBuiltinPattern = /from\s*["']node:[a-z/]+["']|require\(\s*["']node:[a-z/]+["']\s*\)/g;
    const relativeImportPattern = /from\s*["'](\.\/[^"']+)["']/g;
    const coreDistDir = path.dirname(coreVerdictDist);
    const visited = new Set<string>();
    const nodeBuiltinImports: string[] = [];

    const queue = [coreVerdictDist];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      const content = readFileSync(file, 'utf8');
      nodeBuiltinImports.push(...(content.match(nodeBuiltinPattern) ?? []).map((m: string) => `${path.basename(file)}: ${m}`));
      for (const match of content.matchAll(relativeImportPattern)) {
        queue.push(path.resolve(coreDistDir, match[1]));
      }
    }

    expect(nodeBuiltinImports).toEqual([]);
  });
});
