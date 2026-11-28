import { defineConfig } from 'drizzle-kit';

// The client schema: the CLI's SQLite file (doc/08-data-api.md, client tables).
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/client/schema.ts',
  out: './migrations/client',
});
