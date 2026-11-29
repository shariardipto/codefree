// SPDX-License-Identifier: Apache-2.0
// What the whole app needs to know: who is signed in, whether the vault is set up and unlocked, and how sync is
// doing. The gate in router.tsx picks the page from this.
import type { SyncStatus } from '@codefree/sync';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { type Bootstrap, signOut as endSession, fetchBootstrap } from '../lib/session.js';
import { clearEverything, forgetVaultKey, loadVaultKey } from '../lib/store.js';
import { startSync, type WebSync } from '../lib/sync.js';

export type Phase = 'loading' | 'error' | 'signed-out' | 'no-vault' | 'locked' | 'ready';

export interface AppState {
  phase: Phase;
  error: unknown;
  boot: Bootstrap | null;
  vaultKey: CryptoKey | null;
  sync: SyncStatus;
  online: boolean;
  /** The vault was created or unlocked here. */
  unlocked(key: CryptoKey): void;
  /** Vault setup finished: the account now has a vault. */
  vaultCreated(key: CryptoKey): Promise<void>;
  lock(): Promise<void>;
  signOut(): Promise<void>;
  syncNow(): void;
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
    queryFn: fetchBootstrap,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const account = boot.data?.account.id;
  const keyVersion = boot.data?.vault?.key_version;

  const [vaultKey, setVaultKey] = useState<CryptoKey | null>(null);
  const [keyChecked, setKeyChecked] = useState(false);
  const [sync, setSync] = useState<SyncStatus>({ state: 'idle' });
  const [online, setOnline] = useState(() => navigator.onLine);
  const [webSync, setWebSync] = useState<WebSync | null>(null);

  // Is this browser already unlocked for this account's vault?
  useEffect(() => {
    let cancelled = false;
    setKeyChecked(false);
    if (!account || keyVersion === undefined) {
      setVaultKey(null);
      setKeyChecked(true);
      return;
    }
    loadVaultKey(account, keyVersion)
      .then((key) => {
        if (!cancelled) setVaultKey(key);
      })
      .catch(() => {
        if (!cancelled) setVaultKey(null);
      })
      .finally(() => {
        if (!cancelled) setKeyChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [account, keyVersion]);

  // Sync runs while the vault is unlocked.
  useEffect(() => {
    if (!vaultKey) return;
    let current: WebSync | null = null;
    let cancelled = false;
    startSync(setSync).then((s) => {
      if (cancelled) s.stop();
      else {
        current = s;
        setWebSync(s);
      }
    });
    return () => {
      cancelled = true;
      current?.stop();
      setWebSync(null);
    };
  }, [vaultKey]);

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

  const lock = useCallback(async () => {
    await forgetVaultKey();
    setVaultKey(null);
  }, []);

  const signOut = useCallback(async () => {
    webSync?.stop();
    await endSession();
    await clearEverything();
    setVaultKey(null);
    queryClient.setQueryData(['bootstrap'], null);
  }, [queryClient, webSync]);

  const vaultCreated = useCallback(
    async (key: CryptoKey) => {
      setVaultKey(key);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    },
    [queryClient],
  );

  const phase: Phase = boot.isPending
    ? 'loading'
    : boot.isError
      ? 'error'
      : !boot.data
        ? 'signed-out'
        : !boot.data.vault
          ? vaultKey
            ? 'loading' // just created; waiting for the account to show it
            : 'no-vault'
          : !keyChecked
            ? 'loading'
            : vaultKey
              ? 'ready'
              : 'locked';

  const value = useMemo<AppState>(
    () => ({
      phase,
      error: boot.error,
      boot: boot.data ?? null,
      vaultKey,
      sync,
      online,
      unlocked: setVaultKey,
      vaultCreated,
      lock,
      signOut,
      syncNow: () => void webSync?.engine.sync(),
    }),
    [phase, boot.error, boot.data, vaultKey, sync, online, vaultCreated, lock, signOut, webSync],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
