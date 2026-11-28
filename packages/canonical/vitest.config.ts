import { defineConfig } from 'vitest/config';
import { neutralProjects } from '../../vitest.neutral.js';

// Golden files are written by the Node project only (workerd has no file system for snapshots).
export default defineConfig({
  test: { projects: neutralProjects({ workerdExclude: ['test/golden.test.ts'] }) },
});
