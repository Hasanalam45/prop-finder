import { defineConfig } from 'vitest/config';

// Tests cover the pure core (src/core) and src/license.ts, which don't import `vscode`.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
