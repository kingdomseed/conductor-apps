import { describe, expect, test } from "bun:test";
import { advanceTurnStatus } from "../../src/domain/turn-status.ts";

describe("advanceTurnStatus", () => {
  test("allows pending → dispatching → sent → responded", () => {
    expect(advanceTurnStatus("pending", "dispatching")).toEqual({
      kind: "allowed",
      from: "pending",
      to: "dispatching",
    });
    expect(advanceTurnStatus("dispatching", "sent")).toEqual({
      kind: "allowed",
      from: "dispatching",
      to: "sent",
    });
    expect(advanceTurnStatus("sent", "responded")).toEqual({
      kind: "allowed",
      from: "sent",
      to: "responded",
    });
  });

  test("allows pending/dispatching/sent → failed", () => {
    expect(advanceTurnStatus("pending", "failed").kind).toBe("allowed");
    expect(advanceTurnStatus("dispatching", "failed").kind).toBe("allowed");
    expect(advanceTurnStatus("sent", "failed").kind).toBe("allowed");
  });

  test("rejects illegal and terminal transitions", () => {
    expect(advanceTurnStatus("pending", "responded").kind).toBe("rejected");
    expect(advanceTurnStatus("responded", "sent").kind).toBe("rejected");
    expect(advanceTurnStatus("failed", "pending").kind).toBe("rejected");
    expect(advanceTurnStatus("sent", "sent").kind).toBe("rejected");
  });
});
