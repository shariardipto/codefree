// SPDX-License-Identifier: Apache-2.0
// @codefree/cli: the `codefree` command. The binary entry is main.ts; this is the library surface for tests and tools.
export { HELP, runCli } from './cli.js';
export { CliError, ExitCode } from './errors.js';
export { createLocalGateway, DEFAULT_GATEWAY_PORT, type LocalGateway } from './gateway-runtime.js';
export { type CliIo, MemoryIo } from './io.js';
export { FileSecretStore, KeychainSecretStore, MemorySecretStore, type SecretStore } from './secrets.js';
export type { Clock, GatewayHost, Services } from './services.js';
