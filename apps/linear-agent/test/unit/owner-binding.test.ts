import { describe, expect, test } from "bun:test";
import type { AppConfig } from "../../src/config.ts";
import type { Run } from "../../src/domain/types.ts";
import {
  checkRunOwner,
  isDeployerOwner,
  isFollowupQueuePhase,
  isStopCommand,
  isTerminalPhase,
} from "../../src/runs/owner.ts";

function stubConfig(
  overrides: Partial<Pick<AppConfig, "linearOrganizationId" | "linearOwnerUserId">> = {},
): Pick<AppConfig, "linearOrganizationId" | "linearOwnerUserId"> {
  return {
    linearOrganizationId: "org-1",
    linearOwnerUserId: "user-owner",
    ...overrides,
  };
}

function stubRun(overrides: Partial<Run> = {}): Run {
  return {
    organizationId: "org-1",
    agentSessionId: "session-1",
    phase: "complete",
    ownerLinearUserId: "user-owner",
    ownerConductorUserId: "conductor-owner",
    workspaceId: "ws",
    conductorSessionId: "cs",
    conductorDeepLink: "https://conductor.build/x",
    issueId: null,
    issueIdentifier: "TOM-1",
    promptContext: "ctx",
    createCalls: 1,
    failureMessage: null,
    cancellationRequestedAt: null,
    cancellationSentAt: null,
    cancellationCompletedAt: null,
    cancellationAttempts: 0,
    cancellationNextAttemptAt: null,
    cancellationLastError: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("owner binding", () => {
  test("isDeployerOwner accepts only the configured org+user", () => {
    const config = stubConfig();
    expect(isDeployerOwner(config, "org-1", "user-owner")).toBe(true);
    expect(isDeployerOwner(config, "org-1", "other-user")).toBe(false);
    expect(isDeployerOwner(config, "other-org", "user-owner")).toBe(false);
    expect(isDeployerOwner(config, "org-1", null)).toBe(false);
  });

  test("checkRunOwner rejects a different Linear user", () => {
    const run = stubRun();
    expect(checkRunOwner(run, "user-owner")).toEqual({ kind: "ok" });
    expect(checkRunOwner(run, "intruder")).toEqual({
      kind: "reject",
      reason: "different-user",
    });
    expect(checkRunOwner(run, null)).toEqual({
      kind: "reject",
      reason: "missing-user",
    });
  });

  test("phase helpers classify follow-up and terminal states", () => {
    expect(isFollowupQueuePhase("turn_active")).toBe(true);
    expect(isFollowupQueuePhase("complete")).toBe(false);
    expect(isTerminalPhase("failed")).toBe(true);
    expect(isTerminalPhase("ambiguous")).toBe(true);
    expect(isTerminalPhase("ready")).toBe(false);
  });

  test("isStopCommand recognizes stop/cancel variants", () => {
    expect(isStopCommand("stop")).toBe(true);
    expect(isStopCommand(" /STOP ")).toBe(true);
    expect(isStopCommand("cancel")).toBe(true);
    expect(isStopCommand("please stop later")).toBe(false);
  });
});
