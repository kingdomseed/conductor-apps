import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../../src/db/database.ts";
import {
  computeNextAttemptAt,
  OUTBOX_MAX_ATTEMPTS,
  OutboxRepository,
} from "../../src/outbox/outbox.ts";
import { OutboxWorker } from "../../src/outbox/worker.ts";
import { createControllableGate } from "../harness/gate.ts";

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

describe("OutboxRepository", () => {
  test("ensureOutboxItem is idempotent on external_id", () => {
    const outbox = new OutboxRepository(testDb());
    const first = outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "thought",
      externalId: "act-1",
      payloadJson: JSON.stringify({ body: "working" }),
      now: 10,
    });
    expect(first.kind).toBe("inserted");

    const second = outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "thought",
      externalId: "act-1",
      payloadJson: JSON.stringify({ body: "different" }),
      now: 20,
    });
    expect(second.kind).toBe("existing");
    expect(second.item.payloadJson).toBe(JSON.stringify({ body: "working" }));
  });

  test("recordAttempt applies exponential backoff; deadLetter lists", () => {
    const outbox = new OutboxRepository(testDb());
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "error",
      externalId: "act-err",
      payloadJson: "{}",
      now: 0,
    });

    const after1 = outbox.recordAttempt("act-err", 1_000);
    expect(after1.attempts).toBe(1);
    expect(after1.nextAttemptAt).toBe(computeNextAttemptAt(1, 1_000));

    const after2 = outbox.recordAttempt("act-err", 2_000);
    expect(after2.attempts).toBe(2);
    expect(after2.nextAttemptAt).toBe(computeNextAttemptAt(2, 2_000));
    expect(after2.nextAttemptAt - 2_000).toBeGreaterThan(after1.nextAttemptAt - 1_000);

    outbox.deadLetter("act-err", 3_000);
    expect(outbox.listDeadLettered()).toHaveLength(1);
    expect(outbox.countDeadLettered()).toBe(1);
    expect(outbox.listPending(10_000)).toHaveLength(0);
  });

  test("failed items are withheld until exponential backoff elapses", () => {
    const outbox = new OutboxRepository(testDb());
    const t0 = 10_000;
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "thought",
      externalId: "act-backoff",
      payloadJson: "{}",
      now: t0,
    });
    expect(outbox.listPending(t0)).toHaveLength(1);

    const afterFail = outbox.recordAttempt("act-backoff", t0);
    expect(afterFail.attempts).toBe(1);
    const nextAt = computeNextAttemptAt(1, t0);
    expect(afterFail.nextAttemptAt).toBe(nextAt);

    expect(outbox.listPending(t0 + 1)).toHaveLength(0);
    expect(outbox.listPending(nextAt - 1)).toHaveLength(0);
    expect(outbox.listPending(nextAt)).toHaveLength(1);
    expect(outbox.listPending(nextAt)[0]?.externalId).toBe("act-backoff");
  });

  test("countDeadLettered matches list length without loading rows", () => {
    const outbox = new OutboxRepository(testDb());
    expect(outbox.countDeadLettered()).toBe(0);

    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "error",
      externalId: "dead-1",
      payloadJson: "{}",
      now: 0,
    });
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "error",
      externalId: "dead-2",
      payloadJson: "{}",
      now: 0,
    });
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "thought",
      externalId: "alive",
      payloadJson: "{}",
      now: 0,
    });
    outbox.deadLetter("dead-1", 1);
    outbox.deadLetter("dead-2", 2);

    expect(outbox.countDeadLettered()).toBe(2);
    expect(outbox.listDeadLettered()).toHaveLength(2);
  });

  test("markReported removes item from pending", () => {
    const outbox = new OutboxRepository(testDb());
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "response",
      externalId: "act-2",
      payloadJson: "{}",
      now: 0,
    });
    expect(outbox.listPending(1)).toHaveLength(1);
    outbox.markReported("act-2", 5);
    expect(outbox.listPending(10)).toHaveLength(0);
  });
});

describe("OutboxWorker", () => {
  test("dispatches due items and marks reported", async () => {
    const outbox = new OutboxRepository(testDb());
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "thought",
      externalId: "act-ok",
      payloadJson: "{}",
      now: 0,
    });

    const seen: string[] = [];
    const worker = new OutboxWorker({
      outbox,
      dispatch: async (item) => {
        seen.push(item.externalId);
      },
      now: () => 10,
      onError: () => {},
    });

    await worker.tick();
    expect(seen).toEqual(["act-ok"]);
    expect(outbox.listPending(10)).toHaveLength(0);
  });

  test("backs off and dead-letters after max attempts without throwing", async () => {
    const outbox = new OutboxRepository(testDb());
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session",
      kind: "rejection",
      externalId: "act-fail",
      payloadJson: "{}",
      now: 0,
    });

    let clock = 0;
    const worker = new OutboxWorker({
      outbox,
      maxAttempts: 3,
      dispatch: async () => {
        throw new Error("linear down");
      },
      now: () => clock,
      onError: () => {},
    });

    for (let i = 0; i < 3; i += 1) {
      clock += 60_000;
      await worker.tick();
    }

    const dead = outbox.listDeadLettered();
    expect(dead).toHaveLength(1);
    expect(dead[0]?.attempts).toBe(3);
    expect(dead[0]?.attempts).toBeLessThanOrEqual(OUTBOX_MAX_ATTEMPTS);
  });

  test("a stalled write for one session does not block another session's thought", async () => {
    const outbox = new OutboxRepository(testDb());
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session-a",
      kind: "response",
      externalId: "session-a-response",
      payloadJson: "{}",
      now: 0,
    });
    outbox.ensureOutboxItem({
      organizationId: "org",
      agentSessionId: "session-b",
      kind: "thought",
      externalId: "session-b-thought",
      payloadJson: "{}",
      now: 0,
    });

    const stalledResponse = createControllableGate();
    const seen: string[] = [];
    const worker = new OutboxWorker({
      outbox,
      dispatch: async (item) => {
        if (item.externalId === "session-a-response") {
          await stalledResponse.wait();
        }
        seen.push(item.externalId);
      },
      now: () => 10,
      onError: () => {},
    });

    const tick = worker.tick();
    for (
      let attempt = 0;
      attempt < 50 && stalledResponse.waiterCount() === 0;
      attempt += 1
    ) {
      await Bun.sleep(1);
    }

    try {
      expect(stalledResponse.waiterCount()).toBe(1);
      await Bun.sleep(5);
      expect(seen).toContain("session-b-thought");
    } finally {
      stalledResponse.release();
      await tick;
    }
  });

  test("preserves dispatch order and coalesces overlapping ticks", async () => {
    const outbox = new OutboxRepository(testDb());
    for (const externalId of ["session-item-1", "session-item-2"]) {
      outbox.ensureOutboxItem({
        organizationId: "org",
        agentSessionId: "session",
        kind: "thought",
        externalId,
        payloadJson: "{}",
        now: 0,
      });
    }

    const firstDispatch = createControllableGate();
    const started: string[] = [];
    let active = 0;
    let maxActive = 0;
    const worker = new OutboxWorker({
      outbox,
      dispatch: async (item) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        started.push(item.externalId);
        if (item.externalId === "session-item-1") {
          await firstDispatch.wait();
        }
        active -= 1;
      },
      now: () => 10,
      onError: () => {},
    });

    const tick = worker.tick();
    for (
      let attempt = 0;
      attempt < 50 && firstDispatch.waiterCount() === 0;
      attempt += 1
    ) {
      await Bun.sleep(1);
    }

    try {
      expect(firstDispatch.waiterCount()).toBe(1);
      expect(started).toEqual(["session-item-1"]);
      expect(maxActive).toBe(1);
      expect(worker.tick()).toBe(tick);
    } finally {
      firstDispatch.release();
      await tick;
    }

    expect(started).toEqual(["session-item-1"]);
    await worker.tick();
    expect(started).toEqual(["session-item-1", "session-item-2"]);
    expect(maxActive).toBe(1);
  });

  test("a retrying head prevents later same-session items from overtaking", async () => {
    const outbox = new OutboxRepository(testDb());
    for (const externalId of ["session-head", "session-later"]) {
      outbox.ensureOutboxItem({
        organizationId: "org",
        agentSessionId: "session",
        kind: "thought",
        externalId,
        payloadJson: "{}",
        now: 0,
      });
    }

    let clock = 0;
    let failHead = true;
    const started: string[] = [];
    const worker = new OutboxWorker({
      outbox,
      dispatch: async (item) => {
        started.push(item.externalId);
        if (item.externalId === "session-head" && failHead) {
          throw new Error("linear down");
        }
      },
      now: () => clock,
      onError: () => {},
    });

    await worker.tick();
    expect(started).toEqual(["session-head"]);

    clock = 500;
    await worker.tick();
    expect(started).toEqual(["session-head"]);

    clock = computeNextAttemptAt(1, 0);
    failHead = false;
    await worker.tick();
    expect(started).toEqual(["session-head", "session-head"]);

    await worker.tick();
    expect(started).toEqual(["session-head", "session-head", "session-later"]);
  });

  test("bounds concurrent writes across sessions", async () => {
    const outbox = new OutboxRepository(testDb());
    const gates = new Map(
      ["session-a", "session-b", "session-c"].map((agentSessionId) => [
        agentSessionId,
        createControllableGate(),
      ]),
    );
    for (const agentSessionId of gates.keys()) {
      outbox.ensureOutboxItem({
        organizationId: "org",
        agentSessionId,
        kind: "thought",
        externalId: `${agentSessionId}-thought`,
        payloadJson: "{}",
        now: 0,
      });
    }

    const started: string[] = [];
    let active = 0;
    let maxActive = 0;
    const worker = new OutboxWorker({
      outbox,
      maxConcurrentSessions: 2,
      dispatch: async (item) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        started.push(item.agentSessionId);
        await gates.get(item.agentSessionId)?.wait();
        active -= 1;
      },
      now: () => 10,
      onError: () => {},
    });

    const tick = worker.tick();
    for (let attempt = 0; attempt < 50 && started.length < 2; attempt += 1) {
      await Bun.sleep(1);
    }

    try {
      expect(started).toEqual(["session-a", "session-b"]);
      expect(maxActive).toBe(2);

      gates.get("session-a")?.release();
      for (let attempt = 0; attempt < 50 && started.length < 3; attempt += 1) {
        await Bun.sleep(1);
      }
      expect(started).toEqual(["session-a", "session-b", "session-c"]);
      expect(maxActive).toBe(2);
    } finally {
      for (const gate of gates.values()) {
        gate.release();
      }
      await tick;
    }
  });

  test("start and stop are idempotent", async () => {
    const outbox = new OutboxRepository(testDb());
    const worker = new OutboxWorker({
      outbox,
      dispatch: async () => {},
      pollIntervalMs: 50,
      onError: () => {},
    });
    worker.start();
    worker.start();
    expect(worker.isRunning).toBe(true);
    worker.stop();
    worker.stop();
    expect(worker.isRunning).toBe(false);
  });
});
