import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/stub-servers/serve.ts'],
  format: ['esm'],
  dts: true,
  clean: true,
});
