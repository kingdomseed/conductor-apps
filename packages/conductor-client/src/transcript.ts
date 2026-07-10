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

/**
 * Highest-index agent transcript item after `baselineSessionIndex` whose content
 * is a final-answer agentMessage. Returns trimmed text, or null when none yet.
 */
export function latestFinalAgentResponse(
  messages: ConductorTranscriptMessage[],
  baselineSessionIndex: number,
): string | null {
  const descending = [...messages].sort(
    (left, right) => right.sessionIndex - left.sessionIndex,
  );

  for (const message of descending) {
    if (message.type !== "agent") {
      continue;
    }
    if (message.sessionIndex <= baselineSessionIndex) {
      continue;
    }

    const parsed = conductorFinalAnswerContentSchema.safeParse(message.content);
    if (!parsed.success) {
      continue;
    }

    const text = parsed.data.rawPayload.event.item.text.trim();
    if (text.length > 0) {
      return text;
    }
  }

  return null;
}

/**
 * True when an agent transcript item after the baseline looks structured but no
 * longer matches Conductor's known agent envelope — callers should fail loud
 * rather than hang until timeout (SPEC §6.6).
 */
export function hasUnrecognizedAgentShape(
  messages: ConductorTranscriptMessage[],
  baselineSessionIndex: number,
): boolean {
  for (const message of messages) {
    if (message.type !== "agent") {
      continue;
    }
    if (message.sessionIndex <= baselineSessionIndex) {
      continue;
    }
    if (
      typeof message.content !== "object" ||
      message.content === null ||
      Array.isArray(message.content)
    ) {
      continue;
    }

    const envelope = conductorAgentContentEnvelopeSchema.safeParse(message.content);
    if (!envelope.success) {
      return true;
    }
  }

  return false;
}
