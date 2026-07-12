import { afterEach, describe, expect, test } from "bun:test";
import { startFakeApi } from "./fake-api.ts";
import { sanitizeLiveAcceptance, sanitizeReview } from "./finalize-proof.ts";
import { firstTranscriptMessageId } from "./live-acceptance.ts";
import { validateReleasePolicy } from "./release-policy.ts";

let stopFake: (() => void) | undefined;

afterEach(() => {
  stopFake?.();
  stopFake = undefined;
});

describe("Conductor Cloud quality guards", () => {
  test("fake SQL accepts only bounded transcript-view reads", async () => {
    const fake = startFakeApi();
    stopFake = fake.stop;
    expect(await queryStatus(fake.baseUrl, "SELECT * FROM messages LIMIT 1")).toBe(400);
    expect(
      await queryStatus(
        fake.baseUrl,
        "SELECT session_id FROM session_transcripts_view LIMIT 1",
      ),
    ).toBe(200);
    expect(
      await queryStatus(fake.baseUrl, "SELECT * FROM session_transcripts_view"),
    ).toBe(400);
  });

  test("proof sanitizers reject prompt, email, and body fields", () => {
    expect(() =>
      sanitizeReview(
        {
          commit: "commit",
          lens: "correctness-security",
          findings: [],
          prompt: "raw prompt",
        },
        0,
      ),
    ).toThrow("forbidden fields: prompt");
    expect(() =>
      sanitizeLiveAcceptance({
        commit: "commit",
        binarySha256: "hash",
        workspaceHash: "sha256:workspace",
        steps: [],
        cleanup: "archived",
        verdict: "pass",
        email: "person@example.invalid",
        rawBody: { secret: true },
      }),
    ).toThrow("email, rawBody");
  });

  test("release policy rejects a workflow without a main guard", () => {
    expect(() => validateReleasePolicy("workflow_dispatch: {}", "main only")).toThrow(
      "main-only guard",
    );
  });

  test("live acceptance reads messages by transcript event ID", () => {
    expect(
      firstTranscriptMessageId({
        receipt: { messageId: "caller-correlation-id" },
        finalAnswer: {
          messages: [
            {
              id: "transcript-event-id",
              type: "userMessage",
              content: { id: "caller-correlation-id", message: "redacted" },
            },
          ],
        },
      }),
    ).toBe("transcript-event-id");
  });
});

async function queryStatus(baseUrl: string, query: string): Promise<number> {
  const response = await fetch(`${baseUrl}/v0/sql`, {
    method: "POST",
    headers: {
      authorization: "Bearer fake-conductor-key",
      "content-type": "application/json",
      "x-conductor-session-id": "quality-session-id",
    },
    body: JSON.stringify({ query }),
  });
  return response.status;
}
