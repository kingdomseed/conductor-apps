import { describe, expect, test } from "bun:test";
import { parseAgentSessionEvent } from "../../src/webhooks/parse.ts";

describe("webhook parse", () => {
  test("parses a created AgentSessionEvent", () => {
    const parsed = parseAgentSessionEvent({
      action: "created",
      type: "AgentSessionEvent",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookId: "wh-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookTimestamp: 1_720_000_000_000,
      promptContext: '<issue identifier="TOM-65"><title>Smoke</title></issue>',
      agentSession: {
        id: "as-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        creatorId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        issue: {
          id: "issue-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          identifier: "TOM-65",
        },
        extraNoise: true,
      },
      unexpectedTopLevel: 1,
    });

    expect(parsed).toEqual({
      kind: "created",
      action: "created",
      type: "AgentSessionEvent",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookId: "wh-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookTimestamp: 1_720_000_000_000,
      agentSessionId: "as-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      creatorId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      issueId: "issue-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      issueIdentifier: "TOM-65",
      promptContext: '<issue identifier="TOM-65"><title>Smoke</title></issue>',
    });
  });

  test("parses a prompted event with activity body under content.body", () => {
    const parsed = parseAgentSessionEvent({
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookTimestamp: 1_720_000_000_100,
      agentSession: {
        id: "as-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        creatorId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      },
      agentActivity: {
        id: "act-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        userId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        content: {
          type: "prompt",
          body: "Please continue with the follow-up.",
        },
      },
    });

    expect(parsed).toEqual({
      kind: "prompted",
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookId: null,
      webhookTimestamp: 1_720_000_000_100,
      agentSessionId: "as-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      creatorId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      issueId: null,
      issueIdentifier: null,
      promptContext: null,
      agentActivityId: "act-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      agentActivityUserId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      agentActivityBody: "Please continue with the follow-up.",
      agentActivitySignal: null,
    });
  });

  test("parses a prompted stop signal with an empty body", () => {
    const parsed = parseAgentSessionEvent({
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookTimestamp: 1_720_000_000_200,
      agentSession: {
        id: "as-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        creatorId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      },
      agentActivity: {
        id: "act-bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
        userId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        signal: "stop",
        content: {
          type: "prompt",
          body: "",
        },
      },
    });

    expect(parsed).toEqual({
      kind: "prompted",
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookId: null,
      webhookTimestamp: 1_720_000_000_200,
      agentSessionId: "as-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      creatorId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      issueId: null,
      issueIdentifier: null,
      promptContext: null,
      agentActivityId: "act-bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
      agentActivityUserId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      agentActivityBody: "",
      agentActivitySignal: "stop",
    });
  });

  test("parses a prompted stop signal without a body field", () => {
    const parsed = parseAgentSessionEvent({
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookTimestamp: 1_720_000_000_300,
      agentSession: {
        id: "as-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        creatorId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      },
      agentActivity: {
        id: "act-cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee",
        userId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        signal: "stop",
      },
    });

    expect(parsed).toEqual({
      kind: "prompted",
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      webhookId: null,
      webhookTimestamp: 1_720_000_000_300,
      agentSessionId: "as-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      creatorId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      issueId: null,
      issueIdentifier: null,
      promptContext: null,
      agentActivityId: "act-cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee",
      agentActivityUserId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      agentActivityBody: null,
      agentActivitySignal: "stop",
    });
  });

  test("returns null for malformed payloads", () => {
    expect(parseAgentSessionEvent({ action: "created" })).toBeNull();
  });
});
