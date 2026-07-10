import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../../src/db/database.ts";
import { applyMigrations } from "../../src/db/migrations.ts";

const databases: Database[] = [];

afterEach(() => {
  while (databases.length > 0) {
    databases.pop()?.close();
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
