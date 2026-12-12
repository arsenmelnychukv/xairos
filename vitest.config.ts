import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['test/pb-setup.ts'],
    testTimeout: 20000,
    // Parallel sessions keep full repo copies under .claude/worktrees; their tests are not ours.
    exclude: [...configDefaults.exclude, '.claude/**'],
  },
});
