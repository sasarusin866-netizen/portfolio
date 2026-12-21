import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Playwright-спеки лежат рядом и запускаются через `pnpm test:e2e`.
    include: ['tests/**/*.test.ts'],
  },
});
