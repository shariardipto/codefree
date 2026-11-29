// SPDX-License-Identifier: Apache-2.0
// Imported first by main.tsx. The CSP forbids eval, and zod probes for it with Function('') the first time a
// schema is built, which the browser reports as a violation. jitless skips the probe.
import { config } from 'zod';

config({ jitless: true });
