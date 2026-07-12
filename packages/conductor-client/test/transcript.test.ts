import { describe, expect, test } from "bun:test";
import {
  analyzeTranscriptCompletion,
  type ConductorTranscriptMessage,
  conductorTranscriptMessageSchema,
  highestSessionIndex,
} from "../src/index.ts";

function message(
  partial: Pick<ConductorTranscriptMessage, "sessionIndex" | "type" | "content"> &
    Partial<ConductorTranscriptMessage>,
): ConductorTranscriptMessage {
  return conductorTranscriptMessageSchema.parse({
    id: partial.id ?? `msg-${partial.sessionIndex}`,
    sessionId: partial.sessionId ?? "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    sessionIndex: partial.sessionIndex,
    type: partial.type,
    content: partial.content,
    receivedAt: partial.receivedAt ?? "2026-07-10T00:00:00.000Z",
  });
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

  test("finds the newest final answer after baseline", () => {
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

    expect(analyzeTranscriptCompletion(messages, 0)).toEqual({
      kind: "final-answer",
      text: "All done.",
      sessionIndex: 3,
    });
    expect(analyzeTranscriptCompletion(messages, 1)).toEqual({
      kind: "final-answer",
      text: "All done.",
      sessionIndex: 3,
    });
    expect(analyzeTranscriptCompletion(messages, 3)).toEqual({ kind: "pending" });
  });

  test("returns pending when no final answer exists", () => {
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
    expect(analyzeTranscriptCompletion(messages, 0)).toEqual({ kind: "pending" });
  });

  test("detects drifted agent content", () => {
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
    expect(analyzeTranscriptCompletion(messages, 0)).toEqual({
      kind: "unrecognized-agent-shape",
      sessionIndex: 3,
    });
  });

  test("treats primitive agent content as schema drift", () => {
    for (const content of [null, "plain text", []]) {
      expect(
        analyzeTranscriptCompletion(
          [message({ sessionIndex: 3, type: "agent", content })],
          0,
        ),
      ).toEqual({
        kind: "unrecognized-agent-shape",
        sessionIndex: 3,
      });
    }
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

    expect(analyzeTranscriptCompletion(messages, 0)).toEqual({
      kind: "final-answer",
      text: "Live answer.",
      sessionIndex: 2,
    });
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

    expect(analyzeTranscriptCompletion(messages, 0)).toEqual({ kind: "pending" });
  });

  test("a later final answer supersedes earlier unrecognized intermediate content", () => {
    const messages = [
      message({
        sessionIndex: 1,
        type: "agent",
        content: { unexpectedShape: true },
      }),
      message({ sessionIndex: 2, type: "agent", content: finalContent }),
    ];

    expect(analyzeTranscriptCompletion(messages, 0)).toEqual({
      kind: "final-answer",
      text: "All done.",
      sessionIndex: 2,
    });
  });

  test("later unrecognized content invalidates an earlier final answer", () => {
    const messages = [
      message({ sessionIndex: 1, type: "agent", content: finalContent }),
      message({
        sessionIndex: 2,
        type: "agent",
        content: { unexpectedShape: true },
      }),
    ];

    expect(analyzeTranscriptCompletion(messages, 0)).toEqual({
      kind: "unrecognized-agent-shape",
      sessionIndex: 2,
    });
  });
});
