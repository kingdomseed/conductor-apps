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
  test("createPendingTurn replaces an unsent queued follow-up", () => {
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
    turns.markDispatching({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      baselineSessionIndex: 4,
      now: 3,
    });
    turns.markSent({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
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

  test("initial pending survives follow-up replace (F9/F10)", () => {
    const db = testDb();
    seedRun(db);
    const turns = new TurnsRepository(db);

    // Early owner follow-up arrives before the initial turn is created.
    turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "follow-1",
      body: "early follow-up",
      kind: "followup",
      now: 2,
    });

    // Initial insert must not delete the durable follow-up.
    turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "initial-1",
      body: "initial prompt",
      kind: "initial",
      now: 3,
      replaceExistingPending: false,
    });

    expect(turns.getPendingInitialTurn("org-1", "session-1")?.messageId).toBe(
      "initial-1",
    );
    expect(turns.getPendingTurn("org-1", "session-1")?.messageId).toBe("follow-1");

    // A newer follow-up must not clobber the pending initial (F10).
    turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "follow-2",
      body: "newer follow-up",
      kind: "followup",
      now: 4,
    });

    expect(turns.getPendingInitialTurn("org-1", "session-1")?.messageId).toBe(
      "initial-1",
    );
    expect(turns.getPendingTurn("org-1", "session-1")?.messageId).toBe("follow-2");
    expect(turns.getPendingTurn("org-1", "session-1")?.body).toBe("newer follow-up");
  });

  test("re-inserting initial while one is pending is a no-op", () => {
    const db = testDb();
    seedRun(db);
    const turns = new TurnsRepository(db);

    turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "initial-1",
      body: "first",
      kind: "initial",
      now: 2,
      replaceExistingPending: false,
    });
    const again = turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "initial-2",
      body: "second",
      kind: "initial",
      now: 3,
      replaceExistingPending: false,
    });
    expect(again.messageId).toBe("initial-1");
    expect(turns.getPendingInitialTurn("org-1", "session-1")?.body).toBe("first");
  });

  test("markDispatching / markSent / markResponded follow status guards", () => {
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
    const dispatching = turns.markDispatching({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      baselineSessionIndex: 7,
      now: 3,
    });
    expect(dispatching.kind).toBe("dispatching");
    const sent = turns.markSent({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      now: 3,
    });
    expect(sent.kind).toBe("sent");
    if (sent.kind !== "sent") {
      throw new Error("expected sent");
    }
    expect(sent.turn.status).toBe("sent");
    expect(sent.turn.baselineSessionIndex).toBe(7);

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

  test("markDispatching aborts quietly when turn is no longer pending", () => {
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
    turns.markFailed({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      now: 3,
    });
    const aborted = turns.markDispatching({
      organizationId: "org-1",
      agentSessionId: "session-1",
      messageId: "msg-1",
      baselineSessionIndex: 0,
      now: 4,
    });
    expect(aborted.kind).toBe("aborted");
    if (aborted.kind !== "aborted") {
      throw new Error("expected aborted");
    }
    expect(aborted.turn.status).toBe("failed");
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
