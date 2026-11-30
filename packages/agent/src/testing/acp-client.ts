// SPDX-License-Identifier: Apache-2.0
// An ACP client for tests: what an editor does on the other end of `codefree acp`. It sends requests, records every
// session/update, and answers session/request_permission with `answer` (an optionId, or 'cancel').
import type { MessagePipe } from '../rpc.js';

export interface AcpUpdate {
  sessionId: string;
  update: Record<string, unknown> & { sessionUpdate: string };
}

export interface AcpPermission {
  sessionId: string;
  toolCall: Record<string, unknown>;
  options: Array<{ optionId: string; name: string; kind: string }>;
}

export class AcpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export class AcpTestClient {
  readonly updates: AcpUpdate[] = [];
  readonly permissions: AcpPermission[] = [];
  private nextId = 1;
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>();
  readonly finished: Promise<void>;

  constructor(
    private readonly pipe: MessagePipe,
    private answer: (permission: AcpPermission) => string | Promise<string> = () => 'allow',
  ) {
    this.finished = this.read();
  }

  /** Changes how permissions are answered from now on. */
  onPermission(answer: (permission: AcpPermission) => string | Promise<string>) {
    this.answer = answer;
  }

  private async read() {
    for await (const line of this.pipe.messages) {
      const message = JSON.parse(line) as Record<string, unknown>;
      if (message.method === 'session/update') {
        this.updates.push(message.params as AcpUpdate);
      } else if (message.method === 'session/request_permission') {
        const permission = message.params as AcpPermission;
        this.permissions.push(permission);
        const chosen = await this.answer(permission);
        this.pipe.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              outcome:
                chosen === 'cancel' ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: chosen },
            },
          }),
        );
      } else if (typeof message.id === 'number') {
        const call = this.pending.get(message.id);
        this.pending.delete(message.id);
        const error = message.error as { code: number; message: string } | undefined;
        if (error) call?.reject(new AcpError(error.code, error.message));
        else call?.resolve(message.result);
      }
    }
  }

  request<T = Record<string, unknown>>(method: string, params: object = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.pipe.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  notify(method: string, params: object = {}) {
    this.pipe.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  /** The updates of one session, by kind (`agent_message_chunk`, `tool_call`, `tool_call_update`…). */
  kinds(sessionId: string): string[] {
    return this.updates.filter((u) => u.sessionId === sessionId).map((u) => u.update.sessionUpdate);
  }
}
