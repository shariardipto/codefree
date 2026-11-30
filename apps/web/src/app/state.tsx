// SPDX-License-Identifier: Apache-2.0
// What the whole app needs to know: who is signed in, whether the vault is set up and unlocked, and how sync is
// doing. The gate in router.tsx picks the page from this.
import type { ItemKeys, SyncStatus } from '@codefree/sync';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { readItems } from '../lib/items.js';
import { resumeRotation } from '../lib/rotation.js';
import { type Bootstrap, signOut as endSession, fetchBootstrap } from '../lib/session.js';
import { clearEverything, forgetVaultKey, loadVaultKey } from '../lib/store.js';
import { type PrimedPull, startSync, syncedRev, type WebSync } from '../lib/sync.js';

export type Phase = 'loading' | 'error' | 'signed-out' | 'no-vault' | 'locked' | 'ready';

export interface AppState {
  phase: Phase;
  error: unknown;
  boot: Bootstrap | null;
  vaultKey: CryptoKey | null;
  /** The vault key with the account and version bound into each item (null while locked). */
  keys: ItemKeys | null;
  /** This browser's device id, carried by the records it writes. */
  deviceId: string;
  sync: SyncStatus;
  online: boolean;
  /** The vault was created or unlocked here. */
  unlocked(key: CryptoKey): void;
  /** Vault setup finished: the account now has a vault. */
  vaultCreated(key: CryptoKey): Promise<void>;
  lock(): Promise<void>;
  signOut(): Promise<void>;
  syncNow(): void;
  /** Items were written: push them soon, and show them now. */
  changed(): void;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const value = useContext(Ctx);
  if (!value) throw new Error('useApp outside AppProvider');
  return value;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [primed, setPrimed] = useState<PrimedPull | undefined>();
  const boot = useQuery({
    queryKey: ['bootstrap'],
    queryFn: async () => {
      const since = await syncedRev();
      const data = await fetchBootstrap(since);
      setPrimed(data ? { since, changes: data.changes, at: Date.now() } : undefined);
      return data;
    },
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
    startSync(setSync, primed).then((s) => {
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
  }, [vaultKey, primed]);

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
          : !keyChecked && !vaultKey
            ? 'loading' // re-checks while a key is unlocked (after a rotation) keep the page up
            : vaultKey
              ? 'ready'
              : 'locked';

  // After every sync run, show what it brought.
  useEffect(() => {
    if (sync.state === 'idle') void queryClient.invalidateQueries({ queryKey: ['items'] });
  }, [sync, queryClient]);

  const keys = useMemo<ItemKeys | null>(
    () =>
      vaultKey && account && keyVersion !== undefined ? { key: vaultKey, userId: account, keyVersion } : null,
    [vaultKey, account, keyVersion],
  );

  const changed = useCallback(() => {
    webSync?.changed();
    void queryClient.invalidateQueries({ queryKey: ['items'] });
  }, [webSync, queryClient]);

  // A vault key rotation that stopped halfway is finished on the next unlock (lib/rotation.ts).
  const deviceId = boot.data?.device?.id ?? 'web';
  useEffect(() => {
    if (!keys) return;
    void resumeRotation(keys, deviceId)
      .then((fixed) => {
        if (fixed > 0) void queryClient.invalidateQueries({ queryKey: ['items'] });
      })
      .catch(() => {});
  }, [keys, deviceId, queryClient]);

  const value = useMemo<AppState>(
    () => ({
      phase,
      error: boot.error,
      boot: boot.data ?? null,
      vaultKey,
      keys,
      deviceId,
      sync,
      online,
      unlocked: setVaultKey,
      vaultCreated,
      lock,
      signOut,
      syncNow: () => void webSync?.engine.sync(),
      changed,
    }),
    [
      phase,
      boot.error,
      boot.data,
      vaultKey,
      keys,
      sync,
      online,
      vaultCreated,
      lock,
      signOut,
      webSync,
      changed,
    ],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The decrypted items, refreshed after writes and syncs. */
export function useItems() {
  const { keys } = useApp();
  return useQuery({
    queryKey: ['items', keys?.userId, keys?.keyVersion],
    queryFn: () => readItems(keys as ItemKeys),
    enabled: keys !== null,
  });
}
