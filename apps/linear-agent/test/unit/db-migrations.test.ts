import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

  test("dispatch migration preserves existing turn data, kind, FK, and index", () => {
    const db = new Database(":memory:");
    databases.push(db);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(
      readFileSync(
        new URL("../../src/db/migrations/001_initial.sql", import.meta.url),
        "utf8",
      ),
    );
    db.exec(
      readFileSync(
        new URL("../../src/db/migrations/002_turn_kind.sql", import.meta.url),
        "utf8",
      ),
    );
    db.exec(`
      CREATE TABLE migrations (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
      INSERT INTO migrations (id, filename, applied_at) VALUES
        ('001_initial', '001_initial.sql', 1),
        ('002_turn_kind', '002_turn_kind.sql', 1);
      INSERT INTO runs (
        organization_id, agent_session_id, phase,
        owner_linear_user_id, owner_conductor_user_id,
        create_calls, created_at, updated_at
      ) VALUES ('org-1', 'session-1', 'ready', 'linear-1', 'conductor-1', 1, 10, 11);
      INSERT INTO turns (
        id, organization_id, agent_session_id, message_id, body,
        baseline_session_index, status, kind, sent_at,
        response_activity_id, completed_at, created_at, updated_at
      ) VALUES (
        42, 'org-1', 'session-1', 'message-1', 'preserve me',
        7, 'sent', 'initial', 12, NULL, NULL, 10, 12
      );
    `);

    applyMigrations(db, 2_000);

    const turn = db
      .query<
        {
          id: number;
          message_id: string;
          body: string;
          baseline_session_index: number;
          status: string;
          kind: string;
          sent_at: number;
        },
        []
      >(
        `
        SELECT id, message_id, body, baseline_session_index, status, kind, sent_at
        FROM turns
        WHERE message_id = 'message-1'
      `,
      )
      .get();
    expect(turn).toEqual({
      id: 42,
      message_id: "message-1",
      body: "preserve me",
      baseline_session_index: 7,
      status: "sent",
      kind: "initial",
      sent_at: 12,
    });

    const runColumns = db
      .query<{ name: string }, []>("PRAGMA table_info(runs)")
      .all()
      .map((column) => column.name);
    expect(runColumns).toContain("cancellation_requested_at");
    expect(runColumns).toContain("cancellation_completed_at");

    const turnIndexes = db
      .query<{ name: string }, []>("PRAGMA index_list(turns)")
      .all()
      .map((index) => index.name);
    expect(turnIndexes).toContain("turns_run_status_idx");
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(() =>
      db.exec(`
        INSERT INTO turns (
          organization_id, agent_session_id, message_id, body,
          status, kind, created_at, updated_at
        ) VALUES ('missing', 'missing', 'bad-fk', 'body', 'pending', 'followup', 1, 1)
      `),
    ).toThrow();
    expect(() =>
      db.exec(`
        INSERT INTO turns (
          organization_id, agent_session_id, message_id, body,
          status, kind, created_at, updated_at
        ) VALUES ('org-1', 'session-1', 'bad-status', 'body', 'unknown', 'followup', 1, 1)
      `),
    ).toThrow();
  });
});
