// SPDX-License-Identifier: Apache-2.0
// What the whole app needs to know: who is signed in, and whether the browser is online (ADR-041: no vault, no
// unlock). The settings document and usage are queries any page reads; a change goes through `useChange`. The gate
// in router.tsx picks the page from the phase.
import type { SettingsChange } from '@codefree/sync';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { type Bootstrap, signOut as endSession, fetchBootstrap } from '../lib/session.js';
import {
  fetchSettings,
  fetchUsage,
  type KeyChanges,
  type SettingsView,
  saveChanges,
} from '../lib/settings.js';

export type Phase = 'loading' | 'error' | 'signed-out' | 'ready';

export interface AppState {
  phase: Phase;
  error: unknown;
  boot: Bootstrap | null;
  online: boolean;
  signOut(): Promise<void>;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const value = useContext(Ctx);
  if (!value) throw new Error('useApp outside AppProvider');
  return value;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const boot = useQuery({
    queryKey: ['bootstrap'],
    queryFn: () => fetchBootstrap(0),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const [online, setOnline] = useState(() => navigator.onLine);

  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  const signOut = useCallback(async () => {
    await endSession();
    // Nothing of the account stays in this page; the gate then shows Sign in.
    queryClient.removeQueries({ queryKey: ['settings'] });
    queryClient.removeQueries({ queryKey: ['usage'] });
    queryClient.setQueryData(['bootstrap'], null);
  }, [queryClient]);

  const phase: Phase = boot.isPending
    ? 'loading'
    : boot.isError
      ? 'error'
      : boot.data
        ? 'ready'
        : 'signed-out';

  const value = useMemo<AppState>(
    () => ({ phase, error: boot.error, boot: boot.data ?? null, online, signOut }),
    [phase, boot.error, boot.data, online, signOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * The settings document and the keys' hints. Read on load and on focus at most every 10 minutes (ADR-042), and
 * after every change made here.
 */
export function useSettings() {
  const { phase } = useApp();
  return useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    enabled: phase === 'ready',
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: true,
  });
}

/** Makes changes to the settings (and keys), then shows the result. */
export function useChange() {
  const queryClient = useQueryClient();
  return useCallback(
    async (changes: readonly SettingsChange[], keys: KeyChanges = {}) => {
      const current = queryClient.getQueryData<SettingsView>(['settings']) ?? (await fetchSettings());
      try {
        await saveChanges(current, changes, keys);
      } finally {
        await queryClient.invalidateQueries({ queryKey: ['settings'] });
      }
    },
    [queryClient],
  );
}

/** The account's usage totals (ADR-043): uploaded once a day by each device. */
export function useUsage(days: number) {
  const { phase } = useApp();
  return useQuery({
    queryKey: ['usage', days],
    queryFn: () => fetchUsage(days),
    enabled: phase === 'ready',
    staleTime: 10 * 60_000,
  });
}
