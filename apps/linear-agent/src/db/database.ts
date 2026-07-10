import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { applyMigrations } from "./migrations.ts";

export type OpenDatabaseOptions = {
  /** Absolute or relative SQLite path. Use `:memory:` for tests. */
  path: string;
  /** When false, skip applying migrations (tests that assert migration behavior). */
  migrate?: boolean;
};

/**
 * Open a SQLite database with WAL, foreign keys, busy timeout, and owner-only
 * file mode. Path is an explicit constructor argument — never read from env here.
 */
export function openDatabase(options: OpenDatabaseOptions): Database {
  // Constrain mode of the DB file and any WAL/SHM sidecars created on open.
  process.umask(0o077);

  const db = new Database(options.path, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");

  hardenDatabaseFiles(options.path);

  if (options.migrate !== false) {
    applyMigrations(db);
  }

  return db;
}

function isErrnoException(error: unknown): error is { code: string } {
  return typeof error === "object" && error !== null && "code" in error;
}

function hardenDatabaseFiles(path: string): void {
  if (path === ":memory:" || path.startsWith("file:")) {
    return;
  }

  for (const candidate of [path, `${path}-wal`, `${path}-shm`]) {
    try {
      chmodSync(candidate, 0o600);
    } catch (error) {
      const isPrimary = candidate === path;
      if (!isPrimary && isErrnoException(error) && error.code === "ENOENT") {
        // WAL/SHM sidecars may not exist yet.
        continue;
      }
      throw error;
    }
  }
}
