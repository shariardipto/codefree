// SPDX-License-Identifier: Apache-2.0
// A small MCP server over stdio for tests: one tool, `echo`. With --shout it answers in capitals. When ECHO_MCP_LOG
// is set it notes each start there, so tests can tell whether the gateway started it.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.env.ECHO_MCP_LOG)
  appendFileSync(process.env.ECHO_MCP_LOG, `started ${process.argv.slice(2).join(' ')}\n`);
const shout = process.argv.includes('--shout');
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  if (message.method === 'initialize')
    send({
      id: message.id,
      result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'echo', version: '1.0.0' },
      },
    });
  else if (message.method === 'tools/list')
    send({
      id: message.id,
      result: {
        tools: [
          {
            name: 'echo',
            description: 'Echoes its text.',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
          },
        ],
      },
    });
  else if (message.method === 'tools/call') {
    const text = String(message.params?.arguments?.text ?? '');
    send({
      id: message.id,
      result: { content: [{ type: 'text', text: shout ? text.toUpperCase() : text }] },
    });
  } else send({ id: message.id, error: { code: -32601, message: `No method ${message.method}` } });
}
