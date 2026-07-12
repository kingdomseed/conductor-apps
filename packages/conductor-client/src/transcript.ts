import {
  type ConductorTranscriptMessage,
  conductorAgentContentEnvelopeSchema,
  conductorFinalAnswerContentSchema,
} from "./schemas.ts";

export function highestSessionIndex(messages: ConductorTranscriptMessage[]): number {
  return messages.reduce(
    (highest, message) => Math.max(highest, message.sessionIndex),
    -1,
  );
}

export type TranscriptCompletion =
  | { kind: "final-answer"; text: string; sessionIndex: number }
  | { kind: "unrecognized-agent-shape"; sessionIndex: number }
  | { kind: "pending" };

/**
 * Resolve completion evidence after the turn baseline. A final answer tolerates
 * earlier unfamiliar intermediate events, but never a higher-index unfamiliar
 * agent event that may have superseded it.
 */
export function analyzeTranscriptCompletion(
  messages: ConductorTranscriptMessage[],
  baselineSessionIndex: number,
): TranscriptCompletion {
  let finalAnswer: Extract<TranscriptCompletion, { kind: "final-answer" }> | null = null;
  let highestUnrecognizedIndex: number | null = null;

  for (const message of messages) {
    if (message.type !== "agent") {
      continue;
    }
    if (message.sessionIndex <= baselineSessionIndex) {
      continue;
    }

    const parsed = conductorFinalAnswerContentSchema.safeParse(message.content);
    if (parsed.success) {
      const text = parsed.data.rawPayload.event.item.text.trim();
      if (
        text.length > 0 &&
        (finalAnswer === null || message.sessionIndex > finalAnswer.sessionIndex)
      ) {
        finalAnswer = { kind: "final-answer", text, sessionIndex: message.sessionIndex };
      }
    }

    if (
      typeof message.content !== "object" ||
      message.content === null ||
      Array.isArray(message.content)
    ) {
      continue;
    }
    const envelope = conductorAgentContentEnvelopeSchema.safeParse(message.content);
    if (
      !envelope.success &&
      (highestUnrecognizedIndex === null ||
        message.sessionIndex > highestUnrecognizedIndex)
    ) {
      highestUnrecognizedIndex = message.sessionIndex;
    }
  }

  if (
    highestUnrecognizedIndex !== null &&
    (finalAnswer === null || highestUnrecognizedIndex >= finalAnswer.sessionIndex)
  ) {
    return {
      kind: "unrecognized-agent-shape",
      sessionIndex: highestUnrecognizedIndex,
    };
  }
  return finalAnswer ?? { kind: "pending" };
}
