import type { Run } from "../domain/types.ts";
import { isRetryableConductorReadError } from "./conductor-errors.ts";
import type { AppContext } from "./types.ts";
import { failRunVisible } from "./writeback.ts";

const WORKSPACE_NAME_PREFIX = "linear";

/**
 * Conductor auto-names API-created workspaces `Conductor/<city>`. Re-prefix to
 * `linear/<city>` so the origin is visible in the Conductor UI. Cosmetic:
 * failures are logged, never fatal to the run.
 */
export async function applyLinearWorkspaceName(
  ctx: AppContext,
  workspaceId: string,
): Promise<void> {
  try {
    const workspace = await ctx.conductor.workspaces.get({ workspaceId });
    const workspaceName = workspace.name;
    if (workspaceName === null || workspaceName === undefined) {
      return;
    }
    const baseName = workspaceName.split("/").at(-1)?.trim();
    if (baseName === undefined || baseName === "") {
      return;
    }
    const desiredName = `${WORKSPACE_NAME_PREFIX}/${baseName}`;
    if (workspaceName === desiredName) {
      return;
    }
    await ctx.conductor.workspaces.rename({ workspaceId, name: desiredName });
  } catch (error) {
    console.error("[runs/provision] workspace rename failed", error);
  }
}

export async function waitForWorkspaceReady(
  ctx: AppContext,
  run: Run,
  workspaceId: string,
): Promise<"ready" | "failed"> {
  const deadline = ctx.now() + ctx.config.conductorStatusTimeoutMs;
  let lastStatus = "unknown";

  while (ctx.now() < deadline) {
    if (ctx.shuttingDown || ctx.databaseClosed) {
      return "failed";
    }
    let status: Awaited<ReturnType<typeof ctx.conductor.workspaces.status>>;
    try {
      status = await ctx.conductor.workspaces.status({ workspaceId });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (!isRetryableConductorReadError(error)) {
        failRunVisible(ctx, run.organizationId, run.agentSessionId, detail);
        return "failed";
      }
      console.error(
        `[runs/provision] workspace status read failed for ${workspaceId}: ${detail}`,
      );
      await Bun.sleep(ctx.config.conductorStatusPollMs);
      continue;
    }
    if (ctx.shuttingDown || ctx.databaseClosed) {
      return "failed";
    }

    if (status.workspaceId !== workspaceId) {
      throw new Error("Conductor returned status for a different workspace.");
    }
    lastStatus = status.status;

    if (status.errorMessage !== null && status.errorMessage !== undefined) {
      failRunVisible(ctx, run.organizationId, run.agentSessionId, status.errorMessage);
      return "failed";
    }

    switch (status.status) {
      case "ready":
        return "ready";
      case "archived":
      case "deleted":
        failRunVisible(
          ctx,
          run.organizationId,
          run.agentSessionId,
          `Conductor workspace entered terminal status ${status.status}.`,
        );
        return "failed";
      case "sleeping":
        failRunVisible(
          ctx,
          run.organizationId,
          run.agentSessionId,
          `Conductor workspace is sleeping before first ready (status=${status.status}). Start a new Agent Session after waking the workspace in Conductor.`,
        );
        return "failed";
      case "initializing":
      case "updating":
        await Bun.sleep(ctx.config.conductorStatusPollMs);
        break;
      default: {
        const _exhaustive: never = status.status;
        throw new Error(`Unhandled workspace status: ${_exhaustive}`);
      }
    }
  }

  failRunVisible(
    ctx,
    run.organizationId,
    run.agentSessionId,
    `Timed out waiting for the Conductor workspace to become ready (last status=${lastStatus}).`,
  );
  return "failed";
}

export function requireBoundTarget(run: Run): {
  workspaceId: string;
  sessionId: string;
  deepLink: string;
} {
  if (
    run.workspaceId === null ||
    run.conductorSessionId === null ||
    run.conductorDeepLink === null
  ) {
    throw new Error("Run contains an incomplete Conductor target binding.");
  }
  return {
    workspaceId: run.workspaceId,
    sessionId: run.conductorSessionId,
    deepLink: run.conductorDeepLink,
  };
}

/** Wait for a concurrent provisioner to persist the Conductor target. */
export async function waitForProvisionedTarget(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
): Promise<Run | null> {
  const deadline = ctx.now() + ctx.config.conductorStatusTimeoutMs;
  while (ctx.now() < deadline) {
    if (ctx.shuttingDown || ctx.databaseClosed) {
      return null;
    }
    const current = ctx.repos.runs.getRun(organizationId, agentSessionId);
    if (current !== null && current.workspaceId !== null) {
      return current;
    }
    await Bun.sleep(ctx.config.conductorStatusPollMs);
    if (ctx.shuttingDown || ctx.databaseClosed) {
      return null;
    }
  }
  return null;
}

export function bindProvisionedTarget(
  ctx: AppContext,
  run: Run,
  workspaceId: string,
  sessionId: string,
  deepLink: string,
): Run {
  let next = ctx.repos.runs.recordProvisionedTarget(
    run.organizationId,
    run.agentSessionId,
    workspaceId,
    sessionId,
    deepLink,
    ctx.now(),
  );
  ctx.repos.runs.advanceRunPhase(
    next.organizationId,
    next.agentSessionId,
    "target_bound",
    ctx.now(),
  );
  next = ctx.repos.runs.getRun(next.organizationId, next.agentSessionId) ?? next;
  return next;
}
