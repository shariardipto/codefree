// SPDX-License-Identifier: Apache-2.0
// A stand-in for the codefree binary in the desktop tests: `version` answers, `bridge --stdio` answers as signed out
// (no request leaves it), anything else fails like the CLI does.
import { createInterface } from 'node:readline';

const [command] = process.argv.slice(2);
if (command === 'version') {
  process.stdout.write('9.9.9-test\n');
  process.exit(0);
}
if (command === 'bridge') {
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, kind } = JSON.parse(line);
    const answer =
      kind === 'session'
        ? { id, signedIn: false, server: 'https://codefree.example' }
        : {
            id,
            status: 401,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ error: { code: 'unauthenticated', message: 'Sign in with the CLI.' } }),
          };
    process.stdout.write(`${JSON.stringify(answer)}\n`);
  });
} else {
  process.stderr.write(`Unknown command '${command}'.\n`);
  process.exit(2);
}
