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
    <div
      role="status"
      data-testid="offline-banner"
      className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
    >
      You're offline. Changes need Codefree; try again when you're back.
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const app = useApp();
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between gap-4 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <Link to="/" className="font-semibold">
          Codefree
        </Link>
        <nav aria-label="Main" className="flex flex-wrap gap-1 text-sm">
          {navFor().map(([to, label]) => (
            <Link
              key={to}
              to={to}
              className="rounded-md px-2 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              activeProps={{ 'aria-current': 'page', className: 'font-semibold underline' }}
            >
              {label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2 text-sm">
          <span className="hidden text-zinc-600 sm:inline dark:text-zinc-400">{app.boot?.account.email}</span>
          <Button variant="ghost" onClick={() => void app.signOut()}>
            Sign out
          </Button>
        </div>
      </header>
      <OfflineBanner />
      <Palette />
      <main className="flex-1 px-4 pb-12">{children}</main>
      <footer className="flex gap-4 px-4 py-4 text-sm text-zinc-600 dark:text-zinc-400">
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
      </footer>
    </div>
  );
}
