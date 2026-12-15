import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { migrate } from "drizzle-orm/sqlite-proxy/migrator";
import { sql } from "drizzle-orm";
import * as schema from "@/db/schema";

const databaseUrl = process.env.DATABASE_URL || "file:./dev.db";

if (!databaseUrl.startsWith("file:")) {
  throw new Error("DATABASE_URL must use the SQLite file: protocol, for example file:./dev.db");
}

const databasePath = databaseUrl.slice("file:".length).split("?")[0] || "./dev.db";

const globalForDb = globalThis as typeof globalThis & {
  __multiAgentSqlite?: DatabaseSync;
};

const sqlite =
  globalForDb.__multiAgentSqlite ??
  new DatabaseSync(databasePath, {
    timeout: 5000,
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.__multiAgentSqlite = sqlite;
}

export const db = drizzle(
  async (query, params, method) => {
    const statement = sqlite.prepare(query);

    if (method === "run") {
      statement.run(...params);
      return { rows: [] };
    }

    // Audit low #4: map rows by the statement's own column order and refuse
    // ambiguous results. A JOIN with two same-named columns used to be silently
    // collapsed by Object.values(), shifting every following value.
    const columnNames = statement.columns().map((column) => column.name);
    if (new Set(columnNames).size !== columnNames.length) {
      throw new Error("Query returns duplicate column names; alias them with `as` so rows can be mapped safely");
    }
    const toRow = (row: Record<string, unknown>) => columnNames.map((name) => row[name]);

    if (method === "get") {
      const row = statement.get(...params) as Record<string, unknown> | undefined;
      return { rows: row ? [toRow(row)] : [] };
    }

    const rows = statement.all(...params) as Array<Record<string, unknown>>;
    return { rows: rows.map(toRow) };
  },
  { schema },
);

const migrationsFolder = process.env.DRIZZLE_MIGRATIONS_DIR || path.join(process.cwd(), "drizzle");

let migrationsDone = false;

export async function runMigrations() {
  if (migrationsDone) return;

  await migrate(
    db,
    async (migrationQueries) => {
      for (const query of migrationQueries) {
        sqlite.exec(query);
      }
    },
    { migrationsFolder },
  );

  // Колонки, добавленные после первых сборок: drizzle-журнал их не знает,
  // поэтому досоздаём идемпотентно (ошибка «duplicate column» игнорируется).
  for (const statement of [
    "ALTER TABLE agents ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT 'auto'",
    // Мультипроектность: реестр проектов + привязка чата к проекту.
    `CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      root TEXT NOT NULL UNIQUE,
      template TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL DEFAULT 0,
      last_opened_at INTEGER NOT NULL DEFAULT 0
    )`,
    "ALTER TABLE workspace_settings ADD COLUMN active_project_id INTEGER",
    "ALTER TABLE chat_messages ADD COLUMN project_id INTEGER",
    "CREATE INDEX IF NOT EXISTS chat_messages_project_channel_idx ON chat_messages(project_id, chat_channel, id)",
    // Сессии внутри проекта.
    `CREATE TABLE IF NOT EXISTS chat_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      title TEXT NOT NULL DEFAULT 'Основная',
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    )`,
    "ALTER TABLE workspace_settings ADD COLUMN active_session_id INTEGER",
    "ALTER TABLE chat_messages ADD COLUMN session_id INTEGER",
    "CREATE INDEX IF NOT EXISTS chat_messages_session_channel_idx ON chat_messages(session_id, chat_channel, id)",
    // История терминала — в рамках проекта.
    "ALTER TABLE terminal_entries ADD COLUMN project_id INTEGER",
    "CREATE INDEX IF NOT EXISTS terminal_entries_project_idx ON terminal_entries(project_id, id)",
    // Настройки на проект (переопределяют глобальные).
    "ALTER TABLE projects ADD COLUMN preview_command TEXT",
    "ALTER TABLE projects ADD COLUMN preview_port INTEGER",
    "ALTER TABLE projects ADD COLUMN preview_url TEXT",
    "ALTER TABLE projects ADD COLUMN github_repo TEXT",
    "ALTER TABLE projects ADD COLUMN github_auto_push INTEGER",
    // Команда агентов на проект.
    "ALTER TABLE projects ADD COLUMN main_coder_agent_id INTEGER",
    "ALTER TABLE agents ADD COLUMN project_id INTEGER",
    "CREATE INDEX IF NOT EXISTS agents_project_idx ON agents(project_id, id)",
    "ALTER TABLE workspace_settings ADD COLUMN per_project_agents INTEGER NOT NULL DEFAULT 0",
  ]) {
    try { sqlite.exec(statement); } catch { /* уже есть */ }
  }

  migrationsDone = true;
}

export { sqlite, sql };

// Audit M9: several code paths open a manual BEGIN IMMEDIATE on the shared
// connection. Two concurrent requests used to hit "cannot start a transaction
// within a transaction" and could roll back each other's work. The queue keeps
// those critical sections strictly sequential.
let writeQueue: Promise<unknown> = Promise.resolve();

export function withSqliteTransaction<T>(work: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(async () => {
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const result = await work();
      sqlite.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        sqlite.exec("ROLLBACK");
      } catch {
        // No active transaction: nothing to roll back.
      }
      throw error;
    }
  });
  writeQueue = run.catch(() => undefined);
  return run;
}
