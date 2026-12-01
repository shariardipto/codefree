// SPDX-License-Identifier: Apache-2.0
// The Ctrl+K palette (doc/07-clients.md, UX rule 5): jump to a page or run an action from the keyboard. A native
// <dialog>, so focus, Escape and the backdrop behave as the browser does, with nothing injected (the CSP holds).
import { useNavigate } from '@tanstack/react-router';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../app/state.js';
import { desktopBridge } from '../lib/desktop.js';

interface Command {
  label: string;
  hint: string;
  run: () => void;
}

export function Palette() {
  const app = useApp();
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const commands = useMemo<Command[]>(() => {
    const go = (to: string) => () => void navigate({ to });
    return [
      { label: 'Providers', hint: 'Page', run: go('/providers') },
      { label: 'Keys', hint: 'Page', run: go('/keys') },
      { label: 'Profiles', hint: 'Page', run: go('/profiles') },
      // The chat is the desktop app's alone (ADR-040).
      ...(desktopBridge() ? [{ label: 'Chat', hint: 'Page', run: go('/playground') }] : []),
      { label: 'Tools', hint: 'Page', run: go('/tools') },
      { label: 'Devices', hint: 'Page', run: go('/devices') },
      { label: 'Settings', hint: 'Page', run: go('/settings') },
      { label: 'Sync now', hint: 'Action', run: () => app.syncNow() },
      { label: 'Lock now', hint: 'Action', run: () => void app.lock() },
      { label: 'Sign out', hint: 'Action', run: () => void app.signOut() },
    ];
  }, [navigate, app]);

  const shown = commands.filter((c) => c.label.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuery('');
        setActive(0);
        if (!dialog.current?.open) dialog.current?.showModal();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const run = (command: Command | undefined) => {
    if (!command) return;
    dialog.current?.close();
    command.run();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, shown.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(shown[active]);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-label="Command palette"
      className="mx-auto mt-24 w-full max-w-md rounded-lg border border-zinc-200 bg-white p-0 text-zinc-900 shadow-xl backdrop:bg-black/40 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
    >
      <input
        aria-label="Go to or run"
        aria-controls="palette-list"
        aria-activedescendant={shown[active] ? `palette-${active}` : undefined}
        placeholder="Go to or run…"
        className="w-full border-b border-zinc-200 bg-transparent px-4 py-3 text-sm outline-none dark:border-zinc-800"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
      />
      {shown.length === 0 && (
        <p className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-400">Nothing matches.</p>
      )}
      <div id="palette-list" role="listbox" aria-label="Commands" className="max-h-80 overflow-y-auto py-1">
        {shown.map((command, i) => (
          <div
            key={command.label}
            id={`palette-${i}`}
            role="option"
            tabIndex={-1}
            aria-selected={i === active}
            onClick={() => run(command)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') run(command);
            }}
            onMouseEnter={() => setActive(i)}
            className={`flex cursor-pointer justify-between px-4 py-2 text-sm ${i === active ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`}
          >
            <span>{command.label}</span>
            <span className="text-zinc-600 dark:text-zinc-400">{command.hint}</span>
          </div>
        ))}
      </div>
    </dialog>
  );
}
