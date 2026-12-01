import { defineConfig } from 'vitest/config';
import { neutralProjects } from '../../vitest.neutral.js';

// The free list's files are read from disk, which workerd has no access to.
export default defineConfig({
  test: { projects: neutralProjects({ workerdExclude: ['test/free-list.test.ts'] }) },
});
