// SPDX-License-Identifier: Apache-2.0
// A stand-in for the codefree binary in the desktop tests: `version` answers, anything else fails like the CLI does.
const [command] = process.argv.slice(2);
if (command === 'version') {
  process.stdout.write(`9.9.9-test\n`);
  process.exit(0);
}
process.stderr.write(`Unknown command '${command}'.\n`);
process.exit(2);
