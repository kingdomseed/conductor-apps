import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { failRunVisible } from "../../src/runs/writeback.ts";
import { startScenarioHarness } from "../harness/index.ts";

describe("failRunVisible", () => {
  test("does not enqueue another error after the run is already failed", async () => {
    const harness = await startScenarioHarness();
    const { ctx } = harness.app;
    const organizationId = harness.identity.organizationId;
    const agentSessionId = randomUUID();
    ctx.repos.runs.claimRun({
      organizationId,
      agentSessionId,
      ownerLinearUserId: harness.identity.ownerLinearUserId,
      ownerConductorUserId: harness.identity.ownerConductorUserId,
      promptContext: "test",
      issueIdentifier: "TOM-1",
      now: 1,
    });

    failRunVisible(ctx, organizationId, agentSessionId, "first failure");
    failRunVisible(ctx, organizationId, agentSessionId, "stale worker failure");

    const errors = ctx.repos.outbox
      .listPending(Date.now() + 60_000)
      .filter((item) => item.kind === "error" && item.agentSessionId === agentSessionId);
    expect(ctx.repos.runs.getRun(organizationId, agentSessionId)?.failureMessage).toBe(
      "first failure",
    );
    expect(errors).toHaveLength(1);
  });
});
