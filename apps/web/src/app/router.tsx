// SPDX-License-Identifier: Apache-2.0
// Routes (TanStack Router, code-based). Every page sits behind the gate: sign in, then create or unlock the vault.
// P1-13 adds the account pages and the public Privacy and Terms pages.
import { createRootRoute, createRoute, createRouter, Outlet } from '@tanstack/react-router';
import { Shell } from '../components/shell.js';
import { Button, Card, Notice } from '../components/ui.js';
import { HomePage } from '../pages/home.js';
import { SignInPage } from '../pages/sign-in.js';
import { UnlockPage } from '../pages/unlock.js';
import { VaultSetupPage } from '../pages/vault-setup.js';
import { useApp } from './state.js';

function Gate() {
  const app = useApp();
  switch (app.phase) {
    case 'loading':
      return (
        <p role="status" className="mt-12 text-center text-sm text-zinc-600 dark:text-zinc-400">
          Loading…
        </p>
      );
    case 'error':
      return (
        <Card title="Codefree can't be reached">
          <Notice tone="error">
            {app.error instanceof Error ? app.error.message : 'Something went wrong.'}
          </Notice>
          <Button onClick={() => location.reload()}>Try again</Button>
        </Card>
      );
    case 'signed-out':
      return <SignInPage />;
    case 'no-vault':
      return <VaultSetupPage />;
    case 'locked':
      return <UnlockPage />;
    case 'ready':
      return (
        <Shell>
          <Outlet />
        </Shell>
      );
  }
}

const rootRoute = createRootRoute({ component: Gate });
const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomePage });

export const router = createRouter({ routeTree: rootRoute.addChildren([homeRoute]) });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
