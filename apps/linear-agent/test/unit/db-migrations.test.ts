import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../src/db/database.ts";
import { applyMigrations } from "../../src/db/migrations.ts";

const databases: Database[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  while (databases.length > 0) {
    databases.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("applyMigrations", () => {
  test("applying twice is a no-op", () => {
    const db = new Database(":memory:");
    databases.push(db);
    db.exec("PRAGMA foreign_keys = ON");

    applyMigrations(db, 1_000);
    const first = db
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM migrations")
      .get();
    expect(first?.count).toBeGreaterThan(0);

    applyMigrations(db, 2_000);
    const second = db
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM migrations")
      .get();
    expect(second?.count).toBe(first?.count);

    const appliedAt = db
      .query<{ applied_at: number }, []>("SELECT applied_at FROM migrations")
      .all();
    for (const row of appliedAt) {
      expect(row.applied_at).toBe(1_000);
    }
  });

  test("re-applying on a second connection to the same DB file is a no-op", () => {
    const dir = mkdtempSync(join(tmpdir(), "linear-agent-migrations-"));
    tempDirs.push(dir);
    const path = join(dir, "test.sqlite");

    const first = new Database(path);
    databases.push(first);
    first.exec("PRAGMA foreign_keys = ON");
    applyMigrations(first, 1_000);
    const firstCount = first
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM migrations")
      .get()?.count;
    expect(firstCount).toBeGreaterThan(0);
    const firstTableCount = first
      .query<{ count: number }, []>(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'",
      )
      .get()?.count;
    first.close();
    databases.pop();

    const second = new Database(path);
    databases.push(second);
    second.exec("PRAGMA foreign_keys = ON");
    applyMigrations(second, 2_000);
    const secondCount = second
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM migrations")
      .get()?.count;
    expect(secondCount).toBe(firstCount);
    const secondTableCount = second
      .query<{ count: number }, []>(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'",
      )
      .get()?.count;
    expect(secondTableCount).toBe(firstTableCount);

    const appliedAt = second
      .query<{ applied_at: number }, []>("SELECT applied_at FROM migrations")
      .all();
    for (const row of appliedAt) {
      expect(row.applied_at).toBe(1_000);
    }
  });

  test("openDatabase applies migrations by default", () => {
    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const tables = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all()
      .map((row) => row.name);
    expect(tables).toContain("runs");
    expect(tables).toContain("outbox");
    expect(tables).toContain("migrations");
  });
});
