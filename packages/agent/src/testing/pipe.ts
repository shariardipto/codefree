// SPDX-License-Identifier: Apache-2.0
// Two connected MessagePipes in memory, for testing an engine served over JSON-RPC without a process.
import { Channel, type MessagePipe } from '../rpc.js';

export function pipePair(): { client: MessagePipe; server: MessagePipe; close(): void } {
  const toServer = new Channel<string>();
  const toClient = new Channel<string>();
  return {
    client: { send: (message) => toServer.push(message), messages: toClient },
    server: { send: (message) => toClient.push(message), messages: toServer },
    close: () => {
      toServer.close();
      toClient.close();
    },
  };
}
