// SPDX-License-Identifier: Apache-2.0
// Routes (TanStack Router, code-based) and the gate in front of them: Privacy and Terms are public; everything else
// needs a session, nothing more (no vault or unlock since Phase 5: ADR-041).
import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  useLocation,
} from '@tanstack/react-router';
import { Shell } from '../components/shell.js';
import { Button, Card, Notice } from '../components/ui.js';
import { desktopBridge } from '../lib/desktop.js';
import { ChatPage } from '../pages/chat.js';
import { ConnectEditorPage, DeviceApprovePage, DevicesPage } from '../pages/devices.js';
import { GalleryPage } from '../pages/gallery.js';
import { HomePage } from '../pages/home.js';
import { PrivacyPage, TermsPage } from '../pages/legal.js';
import { ModelsPage } from '../pages/models.js';
import { ModelDetailPage } from '../pages/models-table.js';
import { ProfilesPage } from '../pages/profiles.js';
import { ProvidersPage } from '../pages/providers.js';
import { SettingsPage } from '../pages/settings.js';
import { SetupPage, ToolPage } from '../pages/setup.js';
import { SignInPage } from '../pages/sign-in.js';
import { UsagePage } from '../pages/usage.js';
import { useApp } from './state.js';

const PUBLIC = new Set(['/privacy', '/terms', '/gallery']);
const SESSION_ONLY = new Set(['/device', '/connect/vscode']);

function Gate() {
  const app = useApp();
  const { pathname } = useLocation();
  if (PUBLIC.has(pathname)) return <Outlet />;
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
  }
  if (SESSION_ONLY.has(pathname)) return <Outlet />;
  return (
    <Shell>
      <Outlet />
    </Shell>
  );
}

const rootRoute = createRootRoute({ component: Gate });

// On the website, `/` is the static landing page (src/site.ts); the app starts at /dashboard. The desktop app
// serves the app at `/` too.
const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomePage });
const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dashboard',
  component: HomePage,
});
/** Sign in and Sign up: the gate shows the sign-in page; once signed in, the dashboard. */
const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/signin',
  component: () => <Navigate to="/dashboard" />,
});
const providersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/providers',
  component: ProvidersPage,
});
const chatRoute = createRoute({ getParentRoute: () => rootRoute, path: '/chat', component: ChatPage });
const modelsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/models', component: ModelsPage });
const modelRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/model',
  component: ModelDetailPage,
});
const usageRoute = createRoute({ getParentRoute: () => rootRoute, path: '/usage', component: UsagePage });
const profilesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/profiles',
  component: ProfilesPage,
});
const setupRoute = createRoute({ getParentRoute: () => rootRoute, path: '/tools', component: SetupPage });
const devicesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/devices',
  component: DevicesPage,
});
const deviceApproveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/device',
  component: DeviceApprovePage,
});
const connectEditorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/connect/vscode',
  component: ConnectEditorPage,
});
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: SettingsPage,
});
const privacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/privacy',
  component: PrivacyPage,
});
const termsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/terms', component: TermsPage });
const toolRoute = createRoute({ getParentRoute: () => rootRoute, path: '/tool', component: ToolPage });
const galleryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/gallery',
  component: GalleryPage,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    homeRoute,
    dashboardRoute,
    signInRoute,
    providersRoute,
    modelsRoute,
    modelRoute,
    usageRoute,
    // The website runs no AI (ADR-040): the chat is the desktop app's alone.
    ...(desktopBridge() ? [chatRoute] : []),
    profilesRoute,
    setupRoute,
    devicesRoute,
    deviceApproveRoute,
    connectEditorRoute,
    settingsRoute,
    privacyRoute,
    termsRoute,
    toolRoute,
    galleryRoute,
  ]),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
