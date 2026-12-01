// SPDX-License-Identifier: Apache-2.0
// The frame around every signed-in page: the header, and the banner that says when the browser is offline
// (doc/07-clients.md, dashboard; UX rule 6: errors say what to do).
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useApp } from '../app/state.js';
import { desktopBridge } from '../lib/desktop.js';
import { Palette } from './palette.js';
import { Button } from './ui.js';

/** The same words in every client (UX rule 4): Providers → Models → Usage → Profiles → Tools → Devices. */
const NAV = [
  ['/dashboard', 'Dashboard'],
  ['/providers', 'Providers'],
  ['/models', 'Models'],
  ['/usage', 'Usage'],
  ['/profiles', 'Profiles'],
  ['/tools', 'Tools'],
  ['/devices', 'Devices'],
  ['/settings', 'Settings'],
] as const;

/** The desktop app adds its chat (ADR-040); the website runs no AI. */
const navFor = () =>
  desktopBridge() ? [...NAV.slice(0, 4), ['/chat', 'Chat'] as const, ...NAV.slice(4)] : NAV;

function OfflineBanner() {
  const { online } = useApp();
  if (online) return null;
  return (
    <div role="status" data-testid="offline-banner" className="cf-notice" data-tone="warning">
      You're offline. Changes need Codefree; try again when you're back.
    </div>
  );
}

/** The signed-in frame on the design system (ADR-052): a sidebar of pages, the page, and the Ctrl+K palette. */
export function Shell({ children }: { children: ReactNode }) {
  const app = useApp();
  return (
    <div className="cf cf-shell">
      <nav aria-label="Main" className="cf-sidebar">
        <Link to="/dashboard" className="cf-brand">
          Codefree
        </Link>
        {navFor().map(([to, label]) => (
          <Link key={to} to={to} activeProps={{ 'aria-current': 'page' }}>
            {label}
          </Link>
        ))}
        <div className="cf-sidebar-foot">
          <span className="cf-muted cf-email">{app.boot?.account.email}</span>
          <Button variant="ghost" onClick={() => void app.signOut()}>
            Sign out
          </Button>
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
        </div>
      </nav>
      <main className="cf-main">
        <OfflineBanner />
        <Palette />
        {children}
      </main>
    </div>
  );
}
