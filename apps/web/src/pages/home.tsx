// SPDX-License-Identifier: Apache-2.0
// The first page after unlock. The account pages (Providers, Keys, Profiles, Devices…) arrive in P1-13.
import { useEffect, useState } from 'react';
import { useApp } from '../app/state.js';
import { EncryptedBadge } from '../components/ui.js';
import { clientIdb } from '../lib/store.js';

export function HomePage() {
  const app = useApp();
  const [items, setItems] = useState<number | null>(null);

  useEffect(() => {
    let current = true;
    void clientIdb()
      .then((idb) => idb.list('sync_record'))
      .then((rows) => {
        if (current) setItems(rows.filter((r) => !r.deleted).length);
      });
    return () => {
      current = false;
    };
  }, [app.sync]);

  return (
    <section className="mx-auto mt-10 flex w-full max-w-2xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">Your vault is unlocked</h1>
      <p>
        <EncryptedBadge />
      </p>
      <p className="text-sm text-zinc-700 dark:text-zinc-300">
        {items === null
          ? 'Reading this browser’s copy…'
          : `${items} encrypted item${items === 1 ? '' : 's'} on this device.`}
      </p>
      <p className="text-sm text-zinc-700 dark:text-zinc-300">
        Next: add a provider key with the CLI (<code>codefree providers add groq</code>) and it shows up here.
      </p>
    </section>
  );
}
