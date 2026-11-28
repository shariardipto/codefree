import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import { neutralProjects, TEST_INCLUDE } from '../../vitest.neutral.js';

// Crypto also runs in Chromium (Gate A check 3). CI uses Playwright's Chromium; locally you may set
// CODEFREE_BROWSER_CHANNEL=msedge (or chrome) to use an installed Chromium-based browser instead.
const channel = process.env.CODEFREE_BROWSER_CHANNEL;

export default defineConfig({
  test: {
    projects: [
      ...neutralProjects(),
      {
        extends: true,
        test: {
          name: 'chromium',
          include: TEST_INCLUDE,
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(channel ? { launchOptions: { channel } } : {}),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
});
