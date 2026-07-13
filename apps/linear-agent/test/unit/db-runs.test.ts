import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../../src/db/database.ts";
import { RunsRepository } from "../../src/db/runs.ts";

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

describe("RunsRepository", () => {
  test("claimRun inserts new, returns existing, and detects owner conflict", () => {
    const runs = new RunsRepository(testDb());
    const base = {
      organizationId: "org-1",
      agentSessionId: "session-1",
      ownerLinearUserId: "linear-owner",
      ownerConductorUserId: "conductor-owner",
      promptContext: "do the thing",
      issueIdentifier: "SID-40",
      now: 10,
    };

    const created = runs.claimRun(base);
    expect(created.kind).toBe("new");
    if (created.kind !== "new") {
      throw new Error("expected new claim");
    }
    expect(created.run.phase).toBe("claimed");

    const again = runs.claimRun({ ...base, now: 20, promptContext: "ignored" });
    expect(again.kind).toBe("existing");
    if (again.kind !== "existing") {
      throw new Error("expected existing claim");
    }
    expect(again.run.promptContext).toBe("do the thing");

    const conflict = runs.claimRun({
      ...base,
      ownerLinearUserId: "other-user",
      now: 30,
    });
    expect(conflict.kind).toBe("owner-conflict");
  });

  test("advanceRunPhase persists only legal transitions", () => {
    const runs = new RunsRepository(testDb());
    runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "session-1",
      ownerLinearUserId: "lu",
      ownerConductorUserId: "cu",
      promptContext: null,
      issueIdentifier: null,
      now: 1,
    });

    const illegal = runs.advanceRunPhase("org-1", "session-1", "ready", 2);
    expect(illegal.kind).toBe("rejected");

    const ok = runs.advanceRunPhase("org-1", "session-1", "acknowledged", 3);
    expect(ok.kind).toBe("advanced");
    if (ok.kind !== "advanced") {
      throw new Error("expected advanced");
    }
    expect(ok.run.phase).toBe("acknowledged");
    expect(runs.getRun("org-1", "session-1")?.phase).toBe("acknowledged");
  });

  test("markAmbiguous requires create window; failRun sets message", () => {
    const runs = new RunsRepository(testDb());
    runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "session-1",
      ownerLinearUserId: "lu",
      ownerConductorUserId: "cu",
      promptContext: null,
      issueIdentifier: null,
      now: 1,
    });

    const tooEarly = runs.markAmbiguous("org-1", "session-1", 2);
    expect(tooEarly.kind).toBe("rejected");

    runs.incrementCreateCalls("org-1", "session-1", 3);
    const ambiguous = runs.markAmbiguous("org-1", "session-1", 4);
    expect(ambiguous.kind).toBe("advanced");
    if (ambiguous.kind !== "advanced") {
      throw new Error("expected ambiguous");
    }
    expect(ambiguous.run.phase).toBe("ambiguous");

    const runs2 = new RunsRepository(testDb());
    runs2.claimRun({
      organizationId: "org-1",
      agentSessionId: "session-2",
      ownerLinearUserId: "lu",
      ownerConductorUserId: "cu",
      promptContext: null,
      issueIdentifier: null,
      now: 1,
    });
    const failed = runs2.failRun("org-1", "session-2", "boom", 2);
    expect(failed.kind).toBe("advanced");
    if (failed.kind !== "advanced") {
      throw new Error("expected failed");
    }
    expect(failed.run.phase).toBe("failed");
    expect(failed.run.failureMessage).toBe("boom");
  });

  test("recordProvisionedTarget and listRunsByPhase", () => {
    const runs = new RunsRepository(testDb());
    runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "session-1",
      ownerLinearUserId: "lu",
      ownerConductorUserId: "cu",
      promptContext: null,
      issueIdentifier: null,
      now: 1,
    });
    runs.recordProvisionedTarget(
      "org-1",
      "session-1",
      "ws-1",
      "cs-1",
      "conductor://open/ws-1",
      2,
    );
    const run = runs.getRun("org-1", "session-1");
    expect(run?.workspaceId).toBe("ws-1");
    expect(run?.conductorSessionId).toBe("cs-1");
    expect(runs.listRunsByPhase("claimed")).toHaveLength(1);
    expect(runs.listRunsByPhase("ready")).toHaveLength(0);
  });

  test("tryReserveWorkspaceCreate refuses terminal phases", () => {
    const runs = new RunsRepository(testDb());
    runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "session-1",
      ownerLinearUserId: "lu",
      ownerConductorUserId: "cu",
      promptContext: null,
      issueIdentifier: null,
      now: 1,
    });
    runs.advanceRunPhase("org-1", "session-1", "acknowledged", 2);
    runs.failRun("org-1", "session-1", "Stopped by owner.", 3);

    const reservation = runs.tryReserveWorkspaceCreate("org-1", "session-1", 4);
    expect(reservation.kind).toBe("terminal");
    expect(runs.getRun("org-1", "session-1")?.createCalls).toBe(0);

    const runs2 = new RunsRepository(testDb());
    runs2.claimRun({
      organizationId: "org-1",
      agentSessionId: "session-2",
      ownerLinearUserId: "lu",
      ownerConductorUserId: "cu",
      promptContext: null,
      issueIdentifier: null,
      now: 1,
    });
    runs2.advanceRunPhase("org-1", "session-2", "acknowledged", 2);
    const reserved = runs2.tryReserveWorkspaceCreate("org-1", "session-2", 3);
    expect(reserved.kind).toBe("reserved");
    if (reserved.kind !== "reserved") {
      throw new Error("expected reserved");
    }
    expect(reserved.run.createCalls).toBe(1);
    const lost = runs2.tryReserveWorkspaceCreate("org-1", "session-2", 4);
    expect(lost.kind).toBe("lost-race");
  });

  test("cancellation request is idempotent and remains durable through retry", () => {
    const runs = new RunsRepository(testDb());
    runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "session-1",
      ownerLinearUserId: "lu",
      ownerConductorUserId: "cu",
      promptContext: null,
      issueIdentifier: null,
      now: 1,
    });

    runs.requestCancellation("org-1", "session-1", 10);
    runs.requestCancellation("org-1", "session-1", 20);
    expect(runs.getRun("org-1", "session-1")?.cancellationRequestedAt).toBe(10);
    expect(runs.listCancellationsDue(9)).toHaveLength(0);
    expect(runs.listCancellationsDue(10)).toHaveLength(1);

    runs.recordCancellationAttempt({
      organizationId: "org-1",
      agentSessionId: "session-1",
      sent: true,
      nextAttemptAt: 100,
      lastError: "still working",
      now: 30,
    });
    const retrying = runs.getRun("org-1", "session-1");
    expect(retrying?.cancellationAttempts).toBe(1);
    expect(retrying?.cancellationSentAt).toBe(30);
    expect(runs.listCancellationsDue(99)).toHaveLength(0);
    expect(runs.listCancellationsDue(100)).toHaveLength(1);

    expect(runs.completeCancellation("org-1", "session-1", 110).kind).toBe("recorded");
    expect(runs.completeCancellation("org-1", "session-1", 120).kind).toBe(
      "already-complete",
    );
    expect(runs.listCancellationsDue(1_000)).toHaveLength(0);
  });
});
