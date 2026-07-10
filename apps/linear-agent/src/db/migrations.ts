import type { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

type MigrationFile = {
  id: string;
  filename: string;
  sql: string;
};

function listMigrationFiles(): MigrationFile[] {
  const filenames = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .sort();

  return filenames.map((filename) => {
    const id = filename.replace(/\.sql$/, "");
    return {
      id,
      filename,
      sql: readFileSync(join(MIGRATIONS_DIR, filename), "utf8"),
    };
  });
}

function ensureMigrationsTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    )
  `);
}

function isApplied(db: Database, id: string): boolean {
  const row = db
    .query<{ id: string }, [string]>("SELECT id FROM migrations WHERE id = ?")
    .get(id);
  return row !== null;
}

/**
 * Apply numbered SQL migrations transactionally. Re-running is a no-op for
 * already-recorded migration ids.
 */
export function applyMigrations(db: Database, now: number = Date.now()): void {
  ensureMigrationsTable(db);

  for (const migration of listMigrationFiles()) {
    if (isApplied(db, migration.id)) {
      continue;
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migration.sql);
      db.query<void, [string, string, number]>(
        "INSERT INTO migrations (id, filename, applied_at) VALUES (?, ?, ?)",
      ).run(migration.id, migration.filename, now);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
