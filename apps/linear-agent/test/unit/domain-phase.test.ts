import { describe, expect, test } from "bun:test";
import { advancePhase, type Phase } from "../../src/domain/phase.ts";

describe("advancePhase", () => {
  const happyPath: Array<[Phase, Phase]> = [
    ["claimed", "acknowledged"],
    ["acknowledged", "target_bound"],
    ["target_bound", "linked"],
    ["linked", "ready"],
    ["ready", "turn_active"],
    ["turn_active", "complete"],
  ];

  test("allows the happy-path chain", () => {
    for (const [from, to] of happyPath) {
      const result = advancePhase(from, to);
      expect(result).toEqual({ kind: "allowed", from, to });
    }
  });

  test("allows complete → turn_active for owner follow-up", () => {
    expect(advancePhase("complete", "turn_active")).toEqual({
      kind: "allowed",
      from: "complete",
      to: "turn_active",
    });
  });

  test("allows failure from non-terminal phases", () => {
    const sources: Phase[] = [
      "claimed",
      "acknowledged",
      "target_bound",
      "linked",
      "ready",
      "turn_active",
    ];
    for (const from of sources) {
      expect(advancePhase(from, "failed").kind).toBe("allowed");
    }
  });

  test("allows ambiguous only from claimed and acknowledged", () => {
    expect(advancePhase("claimed", "ambiguous").kind).toBe("allowed");
    expect(advancePhase("acknowledged", "ambiguous").kind).toBe("allowed");
    expect(advancePhase("target_bound", "ambiguous").kind).toBe("rejected");
    expect(advancePhase("ready", "ambiguous").kind).toBe("rejected");
  });

  test("rejects illegal jumps and self-transitions", () => {
    expect(advancePhase("claimed", "ready").kind).toBe("rejected");
    expect(advancePhase("claimed", "claimed").kind).toBe("rejected");
    expect(advancePhase("failed", "claimed").kind).toBe("rejected");
    expect(advancePhase("ambiguous", "failed").kind).toBe("rejected");
    expect(advancePhase("complete", "failed").kind).toBe("rejected");
    expect(advancePhase("turn_active", "ready").kind).toBe("rejected");
  });

  test("terminal phases have no exits", () => {
    expect(advancePhase("failed", "complete").kind).toBe("rejected");
    expect(advancePhase("ambiguous", "complete").kind).toBe("rejected");
  });
});
