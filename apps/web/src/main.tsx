// SPDX-License-Identifier: Apache-2.0
// The web app (doc/07-clients.md, web app): the dashboard, and in the desktop app, its chat. Served from the API's
// origin with a strict CSP (doc/10-security.md), so: no inline scripts or styles, and text never goes in as HTML.
import './no-eval.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { router } from './app/router.js';
import { AppProvider } from './app/state.js';
import { applyTheme, watchSystemTheme } from './lib/theme.js';
import '@codefree/ui/styles.css';
import './styles.css';

applyTheme();
watchSystemTheme();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AppProvider>
          <RouterProvider router={router} />
        </AppProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
