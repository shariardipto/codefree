// SPDX-License-Identifier: Apache-2.0
// Gate A check 3 (Bun leg): run with `pnpm --filter @codefree/crypto test:bun`.
import { checkVectors } from './check-vectors.js';

declare const Bun: { version: string };
declare const process: { exit(code: number): never };

const failures = await checkVectors();
if (failures.length > 0) {
  console.error(`crypto vectors FAILED in Bun ${Bun.version}:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`crypto vectors OK in Bun ${Bun.version}`);
