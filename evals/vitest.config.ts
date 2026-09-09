import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['src/**/*.spec.ts'],
    exclude: ['**/node_modules/**', 'src/*.integration.spec.ts'],
    environment: 'node',
  },
});
