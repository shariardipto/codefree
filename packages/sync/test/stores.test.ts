// SPDX-License-Identifier: Apache-2.0
import { MemorySyncStore } from '../src/index.js';
import { syncStoreContract } from './store-contract.js';

syncStoreContract('memory', async () => new MemorySyncStore());
