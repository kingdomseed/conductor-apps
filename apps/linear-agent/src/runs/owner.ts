import type { AppConfig } from "../config.ts";
import type { Phase } from "../domain/phase.ts";
import type { Run } from "../domain/types.ts";

export type OwnerCheckResult =
  | { kind: "ok" }
  | { kind: "reject"; reason: "missing-user" | "different-user" | "not-deployer" };

/**
 * Deployment-level owner gate: only LINEAR_OWNER_USER_ID in LINEAR_ORGANIZATION_ID
 * may create sessions in the current self-hosted implementation.
 */
export function isDeployerOwner(
  config: Pick<AppConfig, "linearOrganizationId" | "linearOwnerUserId">,
  organizationId: string,
  linearUserId: string | null,
): boolean {
  return (
    linearUserId !== null &&
    organizationId === config.linearOrganizationId &&
    linearUserId === config.linearOwnerUserId
  );
}

/**
 * Run-level owner binding: prompted activities must come from the run's owner
 * The run owner is always the configured deployer in the current implementation.
 */
export function checkRunOwner(
  run: Run,
  agentActivityUserId: string | null,
): OwnerCheckResult {
  if (agentActivityUserId === null) {
    return { kind: "reject", reason: "missing-user" };
  }
  if (agentActivityUserId !== run.ownerLinearUserId) {
    return { kind: "reject", reason: "different-user" };
  }
  return { kind: "ok" };
}

/** Phases where an owner follow-up should be queued (not rejected). */
export function isFollowupQueuePhase(phase: Phase): boolean {
  switch (phase) {
    case "claimed":
    case "acknowledged":
    case "target_bound":
    case "linked":
    case "ready":
    case "turn_active":
      return true;
    case "complete":
      return false;
    case "failed":
    case "ambiguous":
      return false;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
}

export function isTerminalPhase(phase: Phase): boolean {
  switch (phase) {
    case "failed":
    case "ambiguous":
      return true;
    case "claimed":
    case "acknowledged":
    case "target_bound":
    case "linked":
    case "ready":
    case "turn_active":
    case "complete":
      return false;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
}

/** True when the message is an explicit stop/cancel command. */
export function isStopCommand(body: string): boolean {
  const normalized = body.trim().toLowerCase();
  return (
    normalized === "stop" ||
    normalized === "/stop" ||
    normalized === "cancel" ||
    normalized === "/cancel"
  );
}
