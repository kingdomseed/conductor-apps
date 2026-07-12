import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../../src/db/database.ts";
import { OutboxRepository } from "../../src/outbox/outbox.ts";
import { OutboxWorker } from "../../src/outbox/worker.ts";

const databases: Database[] = [];

function testDb(): Database {
  const db = openDatabase({ path: ":memory:" });
  databases.push(db);
  return db;
}

afterEach(() => {
  while (databases.length > 0) {
    databases.pop()?.close();
  }
});

describe("OutboxWorker failure domains", () => {
  test("surfaces a local report failure without treating the remote write as failed", async () => {
    const outbox = new OutboxRepository(testDb());
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "thought",
      externalId: "act-report-fail",
      payloadJson: "{}",
      now: 0,
    });

    const localFailure = new Error("failed to mark activity reported");
    outbox.markReported = () => {
      throw localFailure;
    };
    const itemErrors: unknown[] = [];
    const worker = new OutboxWorker({
      outbox,
      dispatch: async () => {},
      now: () => 10,
      onError: (error, item) => {
        if (item !== null) {
          itemErrors.push(error);
        }
      },
    });

    let caught: unknown;
    try {
      await worker.tick();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(localFailure);
    expect(itemErrors).toEqual([]);
    const persisted = outbox.getByExternalId("act-report-fail");
    expect(persisted?.attempts).toBe(0);
    expect(persisted?.deadLetteredAt).toBeNull();
  });

  test("surfaces every simultaneous uncaught session-lane failure", async () => {
    const outbox = new OutboxRepository(testDb());
    for (const agentSessionId of ["session-a", "session-b"]) {
      outbox.ensureOutboxItem({
        organizationId: "org",
        agentSessionId,
        kind: "thought",
        externalId: `${agentSessionId}-thought`,
        payloadJson: "{}",
        now: 0,
      });
    }

    outbox.recordAttempt = (externalId) => {
      throw new Error(`failed to persist retry for ${externalId}`);
    };
    const worker = new OutboxWorker({
      outbox,
      maxConcurrentSessions: 2,
      dispatch: async (item) => {
        throw new Error(`remote failure for ${item.externalId}`);
      },
      now: () => 10,
      onError: () => {},
    });

    let caught: unknown;
    try {
      await worker.tick();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AggregateError);
    if (!(caught instanceof AggregateError)) {
      throw new Error("Expected concurrent lane failures to produce AggregateError");
    }
    const messages = caught.errors
      .map((error) => (error instanceof Error ? error.message : String(error)))
      .sort();
    expect(messages).toEqual([
      "failed to persist retry for session-a-thought",
      "failed to persist retry for session-b-thought",
    ]);
  });
});
