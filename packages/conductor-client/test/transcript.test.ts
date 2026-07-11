import { describe, expect, test } from "bun:test";
import {
  type ConductorTranscriptMessage,
  hasUnrecognizedAgentShape,
  highestSessionIndex,
  latestFinalAgentResponse,
} from "../src/index.ts";

function message(
  partial: Pick<ConductorTranscriptMessage, "sessionIndex" | "type" | "content"> &
    Partial<ConductorTranscriptMessage>,
): ConductorTranscriptMessage {
  return {
    id: partial.id ?? `msg-${partial.sessionIndex}`,
    sessionId: partial.sessionId ?? "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    sessionIndex: partial.sessionIndex,
    type: partial.type,
    content: partial.content,
    receivedAt: partial.receivedAt ?? "2026-07-10T00:00:00.000Z",
  };
}

const finalContent = {
  rawPayload: {
    event: {
      item: {
        type: "agentMessage",
        phase: "final_answer",
        text: "  All done.  ",
      },
    },
  },
};

describe("transcript helpers", () => {
  test("highestSessionIndex returns -1 for empty and max otherwise", () => {
    expect(highestSessionIndex([])).toBe(-1);
    expect(
      highestSessionIndex([
        message({ sessionIndex: 1, type: "user", content: {} }),
        message({ sessionIndex: 4, type: "agent", content: {} }),
        message({ sessionIndex: 2, type: "agent", content: {} }),
      ]),
    ).toBe(4);
  });

  test("latestFinalAgentResponse finds the newest final answer after baseline", () => {
    const earlierFinal = {
      rawPayload: {
        event: {
          item: {
            type: "agentMessage",
            phase: "final_answer",
            text: "  Earlier answer.  ",
          },
        },
      },
    };
    const messages = [
      message({ sessionIndex: 0, type: "user", content: { text: "go" } }),
      message({
        sessionIndex: 1,
        type: "agent",
        content: {
          rawPayload: {
            event: {
              item: { type: "agentMessage", phase: "commentary", text: "working" },
            },
          },
        },
      }),
      message({ sessionIndex: 2, type: "agent", content: earlierFinal }),
      message({ sessionIndex: 3, type: "agent", content: finalContent }),
    ];

    expect(latestFinalAgentResponse(messages, 0)).toBe("All done.");
    expect(latestFinalAgentResponse(messages, 1)).toBe("All done.");
    expect(latestFinalAgentResponse(messages, 3)).toBeNull();
  });

  test("latestFinalAgentResponse returns null when no final answer yet", () => {
    const messages = [
      message({
        sessionIndex: 1,
        type: "agent",
        content: {
          rawPayload: {
            event: {
              item: { type: "agentMessage", phase: "commentary", text: "still going" },
            },
          },
        },
      }),
    ];
    expect(latestFinalAgentResponse(messages, 0)).toBeNull();
    expect(hasUnrecognizedAgentShape(messages, 0)).toBe(false);
  });

  test("hasUnrecognizedAgentShape detects drifted agent content", () => {
    const messages = [
      message({
        sessionIndex: 3,
        type: "agent",
        content: {
          rawPayload: {
            unexpected: true,
          },
        },
      }),
    ];
    expect(latestFinalAgentResponse(messages, 0)).toBeNull();
    expect(hasUnrecognizedAgentShape(messages, 0)).toBe(true);
  });

  test("accepts current lifecycle events and finds the completed final answer", () => {
    const messages = [
      message({
        sessionIndex: 1,
        type: "agent",
        content: {
          rawPayload: {
            event: { type: "thread.started", thread_id: "thread-1" },
          },
        },
      }),
      message({
        sessionIndex: 2,
        type: "agent",
        content: {
          rawPayload: {
            event: {
              type: "item.completed",
              item: {
                type: "agentMessage",
                phase: "final_answer",
                text: "  Live answer.  ",
              },
            },
          },
        },
      }),
    ];

    expect(hasUnrecognizedAgentShape(messages, 0)).toBe(false);
    expect(latestFinalAgentResponse(messages, 0)).toBe("Live answer.");
  });

  test.each([
    { type: "turn.started" },
    {
      type: "item.completed",
      item: { type: "reasoning", summary: [], content: [] },
    },
    { type: "turn.completed", usage: { output_tokens: 12 } },
  ])("accepts recognized non-final event $type", (event) => {
    const messages = [
      message({
        sessionIndex: 1,
        type: "agent",
        content: { rawPayload: { event } },
      }),
    ];

    expect(hasUnrecognizedAgentShape(messages, 0)).toBe(false);
    expect(latestFinalAgentResponse(messages, 0)).toBeNull();
  });
});
