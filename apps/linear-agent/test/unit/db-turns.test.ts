import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../../src/db/database.ts";
import { RunsRepository } from "../../src/db/runs.ts";
import { TurnsRepository } from "../../src/db/turns.ts";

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

function seedRun(db: Database): void {
  new RunsRepository(db).claimRun({
    organizationId: "org-1",
    agentSessionId: "session-1",
    ownerLinearUserId: "lu",
    ownerConductorUserId: "cu",
    promptContext: null,
    issueIdentifier: null,
    now: 1,
  });
}

describe("TurnsRepository", () => {
  test("createPendingTurn replaces an unsent queued turn", () => {
    const db = testDb();
    seedRun(db);
    const turns = new TurnsRepository(db);

    turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      body: "first",
      now: 2,
    });

    const second = turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-2",
      body: "second",
      now: 3,
    });
    expect(second.messageId).toBe("msg-2");
    expect(turns.getPendingTurn("org-1", "session-1")?.body).toBe("second");
  });

  test("does not replace a sent turn when queueing a newer prompt", () => {
    const db = testDb();
    seedRun(db);
    const turns = new TurnsRepository(db);

    turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      body: "first",
      now: 2,
    });
    turns.markSent({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      baselineSessionIndex: 4,
      now: 3,
    });

    turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-2",
      body: "queued",
      now: 4,
    });

    expect(turns.getActiveTurn("org-1", "session-1")?.messageId).toBe("msg-1");
    expect(turns.getPendingTurn("org-1", "session-1")?.messageId).toBe("msg-2");
  });

  test("markSent / markResponded / markFailed follow status guards", () => {
    const db = testDb();
    seedRun(db);
    const turns = new TurnsRepository(db);

    turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      body: "body",
      now: 2,
    });
    const sent = turns.markSent({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      baselineSessionIndex: 7,
      now: 3,
    });
    expect(sent.status).toBe("sent");
    expect(sent.baselineSessionIndex).toBe(7);

    const responded = turns.markResponded({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      responseActivityId: "act-1",
      now: 4,
    });
    expect(responded.status).toBe("responded");
    expect(responded.responseActivityId).toBe("act-1");

    expect(() =>
      turns.markFailed({
        organizationId: "org-1",
        agentSessionId: "session-1",
        messageId: "msg-1",
        now: 5,
      }),
    ).toThrow();
  });

  test("markFailed works from pending", () => {
    const db = testDb();
    seedRun(db);
    const turns = new TurnsRepository(db);
    turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      body: "body",
      now: 2,
    });
    const failed = turns.markFailed({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      now: 3,
    });
    expect(failed.status).toBe("failed");
  });
});
