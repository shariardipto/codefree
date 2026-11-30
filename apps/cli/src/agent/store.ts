// SPDX-License-Identifier: Apache-2.0
// The agent's sessions in the client database (doc/08-data-api.md: agent_session, agent_event). Local only.
import type { AgentEvent, SessionInfo, SessionStore } from '@codefree/agent';
import { type ClientDb, clientSchema as c } from '@codefree/db/client';
import { asc, desc, eq } from 'drizzle-orm';

const toInfo = (row: typeof c.agentSession.$inferSelect): SessionInfo => ({
  id: row.id,
  title: row.title,
  workspace: row.workspace,
  mode: row.mode,
  model: row.model,
  state: row.state,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export class SqliteSessionStore implements SessionStore {
  constructor(private readonly db: ClientDb) {}

  async saveSession(info: SessionInfo): Promise<void> {
    const row = { ...info };
    await this.db
      .insert(c.agentSession)
      .values(row)
      .onConflictDoUpdate({ target: c.agentSession.id, set: row });
  }

  async addEvent(sessionId: string, seq: number, event: AgentEvent): Promise<void> {
    await this.db.insert(c.agentEvent).values({ sessionId, seq, event });
  }

  async listSessions(): Promise<SessionInfo[]> {
    return (await this.db.select().from(c.agentSession).orderBy(desc(c.agentSession.updatedAt))).map(toInfo);
  }

  async getSession(id: string) {
    const [row] = await this.db.select().from(c.agentSession).where(eq(c.agentSession.id, id));
    if (!row) return undefined;
    const events = await this.db
      .select()
      .from(c.agentEvent)
      .where(eq(c.agentEvent.sessionId, id))
      .orderBy(asc(c.agentEvent.seq));
    return { info: toInfo(row), events: events.map((e) => e.event as AgentEvent) };
  }
}
