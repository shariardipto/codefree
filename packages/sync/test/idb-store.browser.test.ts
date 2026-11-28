// SPDX-License-Identifier: Apache-2.0
import { openClientIdb } from '@codefree/db/client';
import { IndexedDbSyncStore } from '../src/index.js';
import { syncStoreContract } from './store-contract.js';

syncStoreContract(
  'IndexedDB',
  async () => new IndexedDbSyncStore(await openClientIdb(`sync-test-${crypto.randomUUID()}`)),
);
