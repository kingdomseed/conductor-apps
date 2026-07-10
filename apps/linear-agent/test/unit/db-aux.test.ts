import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../../src/db/database.ts";
import { OauthStatesRepository } from "../../src/db/oauthStates.ts";
import { ProcessedEventsRepository } from "../../src/db/processedEvents.ts";
import { WebhookDeliveriesRepository } from "../../src/db/webhookDeliveries.ts";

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

describe("ProcessedEventsRepository", () => {
  test("saveOutcome is first-write-wins", () => {
    const repo = new ProcessedEventsRepository(testDb());
    expect(repo.getOutcome("org", "evt-1")).toBeNull();
    repo.saveOutcome("org", "evt-1", "accepted", 1);
    repo.saveOutcome("org", "evt-1", "ignored", 2);
    expect(repo.getOutcome("org", "evt-1")).toBe("accepted");
  });
});

describe("WebhookDeliveriesRepository", () => {
  test("capture and finish", () => {
    const db = testDb();
    const repo = new WebhookDeliveriesRepository(db);
    const id = repo.capture({
      organizationId: "org",
      agentSessionId: "session",
      action: "created",
      deliveryId: "d-1",
      webhookId: "w-1",
      rawSha256: "abc",
      signature: "sig",
      headerTimestamp: "100",
      bodyTimestamp: 100,
      receivedAt: 101,
      signatureValid: true,
      timestampFresh: true,
    });
    expect(id).toBeGreaterThan(0);
    repo.finish(id, "ok", 200);

    const row = db
      .query<{ outcome: string | null; response_status: number | null }, [number]>(
        "SELECT outcome, response_status FROM webhook_deliveries WHERE id = ?",
      )
      .get(id);
    expect(row?.outcome).toBe("ok");
    expect(row?.response_status).toBe(200);
  });
});

describe("OauthStatesRepository", () => {
  test("consume is single-use and age-bounded", () => {
    const repo = new OauthStatesRepository(testDb());
    repo.save("state-1", 1_000);
    expect(repo.consume("state-1", 1_000 + 60_000, 120_000)).toBe(true);
    expect(repo.consume("state-1", 1_000 + 61_000, 120_000)).toBe(false);

    repo.save("state-2", 1_000);
    expect(repo.consume("state-2", 1_000 + 200_000, 120_000)).toBe(false);
    expect(repo.consume("missing", 1_000, 120_000)).toBe(false);
  });
});
