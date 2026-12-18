import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { fromPromise } from "../domain/result.js";
import * as schema from "./schema.js";

export type Database = PostgresJsDatabase<typeof schema>;

export interface DbConnection {
  db: Database;
  client: Sql;
  checkHealth: () => Promise<boolean>;
  close: () => Promise<void>;
}

export function createDb(databaseUrl: string): DbConnection {
  const client = postgres(databaseUrl, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 10,
  });

  const db = drizzle(client, { schema });

  return {
    db,
    client,
    async checkHealth(): Promise<boolean> {
      const result = await fromPromise(client`SELECT 1`);
      return result.ok;
    },
    async close(): Promise<void> {
      await client.end({ timeout: 5 });
    },
  };
}
