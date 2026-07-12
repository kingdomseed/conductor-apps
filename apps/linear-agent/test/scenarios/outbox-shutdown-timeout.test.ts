import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { openDatabase } from "../../src/db/database.ts";
import { OutboxRepository } from "../../src/outbox/outbox.ts";
import {
  createControllableGate,
  startScenarioHarness,
  waitUntil,
} from "../harness/index.ts";

describe("outbox shutdown timeout", () => {
  test("a Linear result released after the bounded drain does not touch closed SQLite", async () => {
    const activityGate = createControllableGate();
    const harness = await startScenarioHarness({
      persistentDb: true,
      shutdownDrainMs: 20,
      script: { agentActivityCreateGate: activityGate },
    });
    const activityId = randomUUID();

    harness.app.ctx.repos.outbox.ensureOutboxItem({
      organizationId: harness.identity.organizationId,
      agentSessionId: randomUUID(),
      kind: "thought",
      externalId: activityId,
      payloadJson: JSON.stringify({ body: "Working on it." }),
      now: Date.now(),
    });

    const tick = harness.app.ctx.outboxWorker.tick();
    await waitUntil(() => activityGate.waiterCount() === 1, {
      label: "Linear activity did not enter the controlled in-flight window",
    });

    try {
      await harness.app.stop();
      activityGate.release();
      await expect(tick).resolves.toBeUndefined();
      expect(harness.linear.activities.map((activity) => activity.id)).toEqual([
        activityId,
      ]);

      const db = openDatabase({ path: harness.databasePath });
      try {
        const persisted = new OutboxRepository(db).getByExternalId(activityId);
        expect(persisted?.reportedAt).toBeNull();
        expect(persisted?.attempts).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      activityGate.release();
    }
  });

  test("the final outbox flush completed inside the deadline is persisted", async () => {
    const activityGate = createControllableGate();
    const harness = await startScenarioHarness({
      persistentDb: true,
      shutdownDrainMs: 1_000,
      script: { agentActivityCreateGate: activityGate },
    });
    const activityId = randomUUID();

    harness.app.ctx.repos.outbox.ensureOutboxItem({
      organizationId: harness.identity.organizationId,
      agentSessionId: randomUUID(),
      kind: "thought",
      externalId: activityId,
      payloadJson: JSON.stringify({ body: "Working on it." }),
      now: Date.now(),
    });

    try {
      const stop = harness.app.stop();
      await waitUntil(() => activityGate.waiterCount() === 1, {
        label: "final outbox flush did not enter the controlled in-flight window",
      });
      const tick = harness.app.ctx.outboxWorker.drain();
      activityGate.release();
      await Promise.all([stop, tick]);

      const db = openDatabase({ path: harness.databasePath });
      try {
        const persisted = new OutboxRepository(db).getByExternalId(activityId);
        expect(persisted?.reportedAt).toBeNumber();
        expect(persisted?.attempts).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      activityGate.release();
    }
  });

  test("a stalled final outbox flush cannot exceed the original shutdown deadline", async () => {
    const activityGate = createControllableGate();
    const harness = await startScenarioHarness({
      persistentDb: true,
      shutdownDrainMs: 20,
      script: { agentActivityCreateGate: activityGate },
    });
    const activityId = randomUUID();

    harness.app.ctx.repos.outbox.ensureOutboxItem({
      organizationId: harness.identity.organizationId,
      agentSessionId: randomUUID(),
      kind: "thought",
      externalId: activityId,
      payloadJson: JSON.stringify({ body: "Final flush." }),
      now: Date.now(),
    });

    const shutdownErrors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      shutdownErrors.push(args.map(String).join(" "));
      originalError(...args);
    };

    try {
      const stop = harness.app.stop();
      await waitUntil(() => activityGate.waiterCount() === 1, {
        label: "stalled final flush did not start",
      });
      const finalFlush = harness.app.ctx.outboxWorker.drain();
      const outcome = await Promise.race([
        stop.then((): "stopped" => "stopped"),
        Bun.sleep(250).then((): "hung" => "hung"),
      ]);
      expect(outcome).toBe("stopped");
      expect(
        shutdownErrors.some((message) =>
          message.includes("[shutdown] drain timed out after 20ms"),
        ),
      ).toBeTrue();

      activityGate.release();
      await expect(finalFlush).resolves.toBeUndefined();

      const db = openDatabase({ path: harness.databasePath });
      try {
        const persisted = new OutboxRepository(db).getByExternalId(activityId);
        expect(persisted?.reportedAt).toBeNull();
        expect(persisted?.attempts).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      console.error = originalError;
      activityGate.release();
    }
  });
});
