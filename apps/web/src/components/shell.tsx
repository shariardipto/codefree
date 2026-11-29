// SPDX-License-Identifier: Apache-2.0
// The frame around every signed-in page: the header, and the banner that says when sync is paused or the
// browser is offline (doc/07-clients.md, Playground offline; UX rule 6: errors say what to do).
import type { ReactNode } from 'react';
import { useApp } from '../app/state.js';
import { Button } from './ui.js';

function SyncBanner() {
  const { sync, online, syncNow } = useApp();
  let text: string | null = null;
  if (!online) text = "You're offline. Your changes are saved in this browser and sync when you're back.";
  else if (sync.state === 'paused') {
    const daily = sync.reason === 'daily_quota';
    const until = new Date(sync.until);
    text = daily
      ? `Sync paused until ${until.toISOString().slice(11, 16)} UTC (daily limit). Your changes are saved.`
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
        <a href="/" className="font-semibold">
          Codefree
        </a>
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
      <main className="flex-1 px-4 pb-12">{children}</main>
    </div>
  );
}
