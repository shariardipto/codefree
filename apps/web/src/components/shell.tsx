// SPDX-License-Identifier: Apache-2.0
// The frame around every signed-in page: the header, and the banner that says when sync is paused or the
// browser is offline (doc/07-clients.md, Playground offline; UX rule 6: errors say what to do).
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useApp } from '../app/state.js';
import { desktopBridge } from '../lib/desktop.js';
import { Palette } from './palette.js';
import { Button } from './ui.js';

/** The same words in every client (UX rule 4): Providers → Keys → Profiles → Tools → Devices. */
const NAV = [
  ['/providers', 'Providers'],
  ['/keys', 'Keys'],
  ['/profiles', 'Profiles'],
  ['/tools', 'Tools'],
  ['/devices', 'Devices'],
  ['/settings', 'Settings'],
] as const;

/** The desktop app adds its chat (ADR-040); the website runs no AI. */
const navFor = () =>
  desktopBridge() ? [...NAV.slice(0, 3), ['/playground', 'Chat'] as const, ...NAV.slice(3)] : NAV;

function SyncBanner() {
  const { sync, online, syncNow } = useApp();
  let text: string | null = null;
  if (!online) text = "You're offline. Your changes are saved in this browser and sync when you're back.";
  else if (sync.state === 'paused') {
    const until = new Date(sync.until);
    text =
      sync.reason === 'daily_quota'
        ? `Sync paused until ${until.toISOString().slice(11, 16)} UTC (daily limit). Your changes are saved.`
        : sync.reason === 'rate_limited'
          ? 'Sync paused for a minute (too many requests). Your changes are saved.'
          : 'Sync paused: Codefree can’t be reached right now. Your changes are saved and will sync later.';
  } else if (sync.state === 'stopped' && sync.reason !== 'signed out') {
    text = `Sync stopped: ${sync.reason}. Sign out and in again if this persists.`;
  }
  if (!text) return null;
  return (
    <div
      role="status"
      data-testid="sync-banner"
      className="flex items-center justify-between gap-4 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
    >
      <span>{text}</span>
      {online && (
        <Button variant="ghost" onClick={syncNow}>
          Retry
        </Button>
      )}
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
          <Button variant="secondary" onClick={() => void app.lock()}>
            Lock
          </Button>
          <Button variant="ghost" onClick={() => void app.signOut()}>
            Sign out
          </Button>
        </div>
      </header>
      <SyncBanner />
      <Palette />
      <main className="flex-1 px-4 pb-12">{children}</main>
      <footer className="flex gap-4 px-4 py-4 text-sm text-zinc-600 dark:text-zinc-400">
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
      </footer>
    </div>
  );
}
