import { randomUUID } from "node:crypto";
import { highestSessionIndex } from "@conductor-apps/conductor-client";
import type { Run } from "../domain/types.ts";
import { buildInitialPrompt } from "../prompt/normalize.ts";
import {
  buildRoutingUrl,
  type RoutingPayload,
  verifyRoutingUrl,
} from "../routing/marker.ts";
import type { AppContext } from "./types.ts";
import { OPEN_IN_CONDUCTOR_LABEL, THOUGHT_BODY } from "./types.ts";
import {
  enqueueError,
  enqueueExternalLink,
  enqueueThought,
  errorMessage,
  failRunVisible,
  linearFailureBody,
} from "./writeback.ts";

function routingPayloadForRun(run: Run): RoutingPayload {
  if (run.workspaceId === null || run.conductorSessionId === null) {
    throw new Error("Run cannot produce a complete routing marker.");
  }
  return {
    version: 1,
    organizationId: run.organizationId,
    agentSessionId: run.agentSessionId,
    workspaceId: run.workspaceId,
    sessionId: run.conductorSessionId,
    ownerLinearUserId: run.ownerLinearUserId,
    ownerConductorUserId: run.ownerConductorUserId,
  };
}

export function routingUrlForRun(ctx: AppContext, run: Run): string {
  return buildRoutingUrl({
    publicBaseUrl: ctx.config.publicBaseUrl,
    signingSecret: ctx.config.routingMarkerSigningSecret,
    payload: routingPayloadForRun(run),
  });
}

async function recoverTargetFromLinear(
  ctx: AppContext,
  run: Run,
): Promise<{ workspaceId: string; sessionId: string; deepLink: string } | null> {
  const client = await ctx.tokens.getClient(run.organizationId);
  const links = await client.readAgentSessionExternalLinks(run.agentSessionId);
  const candidates = links.filter((link) => link.label === OPEN_IN_CONDUCTOR_LABEL);
  if (candidates.length === 0) {
    return null;
  }

  const payloads: RoutingPayload[] = [];
  for (const link of candidates) {
    const payload = verifyRoutingUrl({
      value: link.url,
      publicBaseUrl: ctx.config.publicBaseUrl,
      signingSecret: ctx.config.routingMarkerSigningSecret,
    });
    if (
      payload.organizationId !== run.organizationId ||
      payload.agentSessionId !== run.agentSessionId ||
      payload.ownerLinearUserId !== run.ownerLinearUserId ||
      payload.ownerConductorUserId !== run.ownerConductorUserId
    ) {
      throw new Error("Linear routing marker does not match the run owner binding.");
    }
    payloads.push(payload);
  }

  const targets = new Map(
    payloads.map((payload) => [`${payload.workspaceId}\0${payload.sessionId}`, payload]),
  );
  if (targets.size !== 1) {
    throw new Error("Linear Agent Session contains conflicting routing markers.");
  }

  const first = targets.values().next();
  if (first.done) {
    throw new Error("Linear routing marker recovery produced no target.");
  }
  const payload = first.value;
  const workspace = await ctx.conductor.getWorkspace(payload.workspaceId);
  return {
    workspaceId: payload.workspaceId,
    sessionId: payload.sessionId,
    deepLink: workspace.deepLink,
  };
}

async function waitForWorkspaceReady(
  ctx: AppContext,
  run: Run,
  workspaceId: string,
): Promise<"ready" | "failed"> {
  const deadline = ctx.now() + ctx.config.conductorStatusTimeoutMs;
  let lastStatus = "unknown";

  while (ctx.now() < deadline) {
    const status = await ctx.conductor.getWorkspaceStatus(workspaceId);
    if (status.workspaceId !== workspaceId) {
      throw new Error("Conductor returned status for a different workspace.");
    }
    lastStatus = status.status;

    if (status.errorMessage !== null) {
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

async function sendTurnPrompt(
  ctx: AppContext,
  run: Run,
  sessionId: string,
  messageId: string,
  body: string,
): Promise<void> {
  const messages = await ctx.conductor.listSessionMessages(sessionId);
  const baseline = highestSessionIndex(messages);
  const now = ctx.now();

  ctx.repos.turns.markSent({
    organizationId: run.organizationId,
    agentSessionId: run.agentSessionId,
    messageId,
    baselineSessionIndex: baseline,
    now,
  });

  const message = await ctx.conductor.createMessage({
    sessionId,
    messageId,
    message: body,
  });
  if (message.messageId !== messageId) {
    throw new Error("Conductor returned a different message id than preallocated.");
  }

  if (run.phase === "complete") {
    ctx.repos.runs.advanceRunPhase(
      run.organizationId,
      run.agentSessionId,
      "turn_active",
      now,
    );
  } else if (run.phase === "ready") {
    ctx.repos.runs.advanceRunPhase(
      run.organizationId,
      run.agentSessionId,
      "turn_active",
      now,
    );
  }
}

function requireBoundTarget(run: Run): {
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

/**
 * Provision (or recover) a Conductor target for a claimed run, attach the
 * signed Open-in-Conductor link, wait for ready, and start the initial turn.
 */
export async function provisionRun(
  ctx: AppContext,
  runKey: { organizationId: string; agentSessionId: string },
): Promise<void> {
  try {
    let run = ctx.repos.runs.getRun(runKey.organizationId, runKey.agentSessionId);
    if (run === null) {
      throw new Error("Claimed run disappeared before provisioning.");
    }

    if (run.phase === "claimed") {
      enqueueThought(ctx, run.organizationId, run.agentSessionId, THOUGHT_BODY);
      const advanced = ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "acknowledged",
        ctx.now(),
      );
      if (advanced.kind === "advanced") {
        run = advanced.run;
      }
    }

    run = ctx.repos.runs.getRun(runKey.organizationId, runKey.agentSessionId) ?? run;

    if (run.workspaceId === null) {
      if (run.createCalls > 0) {
        ctx.repos.runs.markAmbiguous(run.organizationId, run.agentSessionId, ctx.now());
        enqueueError(
          ctx,
          run.organizationId,
          run.agentSessionId,
          linearFailureBody(
            "This Agent Session was interrupted while creating a Conductor workspace and cannot be safely retried. Start a new Agent Session.",
          ),
        );
        return;
      }

      const recovered = await recoverTargetFromLinear(ctx, run);
      let workspaceId: string;
      let sessionId: string;
      let deepLink: string;

      if (recovered !== null) {
        workspaceId = recovered.workspaceId;
        sessionId = recovered.sessionId;
        deepLink = recovered.deepLink;
      } else {
        ctx.repos.runs.incrementCreateCalls(
          run.organizationId,
          run.agentSessionId,
          ctx.now(),
        );
        const createInput: { projectId: string; branch?: string } = {
          projectId: ctx.config.conductorProjectId,
        };
        if (ctx.config.conductorBranch !== undefined) {
          createInput.branch = ctx.config.conductorBranch;
        }
        const created = await ctx.conductor.createWorkspace(createInput);
        workspaceId = created.workspaceId;
        sessionId = created.sessionId;
        deepLink = created.deepLink;
      }

      run = ctx.repos.runs.recordProvisionedTarget(
        run.organizationId,
        run.agentSessionId,
        workspaceId,
        sessionId,
        deepLink,
        ctx.now(),
      );
      ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "target_bound",
        ctx.now(),
      );
      run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;
    } else {
      requireBoundTarget(run);
    }

    run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;

    if (run.phase === "acknowledged" && run.workspaceId !== null) {
      ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "target_bound",
        ctx.now(),
      );
      run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;
    }

    if (run.phase === "target_bound") {
      const url = routingUrlForRun(ctx, run);
      enqueueExternalLink(
        ctx,
        run.organizationId,
        run.agentSessionId,
        OPEN_IN_CONDUCTOR_LABEL,
        url,
      );
      ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "linked",
        ctx.now(),
      );
      run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;
    }

    if (run.phase === "linked") {
      const target = requireBoundTarget(run);
      const ready = await waitForWorkspaceReady(ctx, run, target.workspaceId);
      if (ready === "failed") {
        return;
      }
      ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "ready",
        ctx.now(),
      );
      run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;
    }

    run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;
    if (run.phase === "ready") {
      await startInitialTurn(ctx, run);
    }
  } catch (error) {
    failRunVisible(
      ctx,
      runKey.organizationId,
      runKey.agentSessionId,
      errorMessage(error),
    );
  }
}

async function startInitialTurn(ctx: AppContext, run: Run): Promise<void> {
  const target = requireBoundTarget(run);
  if (run.promptContext === null) {
    failRunVisible(
      ctx,
      run.organizationId,
      run.agentSessionId,
      "Linear's created event omitted promptContext.",
    );
    return;
  }

  if (ctx.repos.turns.getActiveTurn(run.organizationId, run.agentSessionId) !== null) {
    return;
  }

  // Preserve any early owner follow-up queued before the initial turn starts.
  const earlyFollowUp = ctx.repos.turns.getPendingTurn(
    run.organizationId,
    run.agentSessionId,
  );
  const preservedFollowUp =
    earlyFollowUp === null
      ? null
      : { messageId: earlyFollowUp.messageId, body: earlyFollowUp.body };

  const messageId = randomUUID();
  const body = buildInitialPrompt({
    instruction: ctx.config.conductorInitialInstruction,
    promptContext: run.promptContext,
  });

  ctx.repos.turns.createPendingTurn({
    organizationId: run.organizationId,
    agentSessionId: run.agentSessionId,
    messageId,
    body,
    now: ctx.now(),
    replaceExistingPending: true,
  });

  await sendTurnPrompt(ctx, run, target.sessionId, messageId, body);

  if (preservedFollowUp !== null) {
    ctx.repos.turns.createPendingTurn({
      organizationId: run.organizationId,
      agentSessionId: run.agentSessionId,
      messageId: preservedFollowUp.messageId,
      body: preservedFollowUp.body,
      now: ctx.now(),
      replaceExistingPending: true,
    });
  }
}

/** Dispatch a queued owner follow-up once the prior turn has completed. */
export async function dispatchPendingTurn(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
): Promise<void> {
  const run = ctx.repos.runs.getRun(organizationId, agentSessionId);
  if (run === null) {
    return;
  }
  if (run.phase !== "complete" && run.phase !== "ready") {
    return;
  }
  const target = requireBoundTarget(run);
  const pending = ctx.repos.turns.getPendingTurn(organizationId, agentSessionId);
  if (pending === null) {
    return;
  }
  await sendTurnPrompt(ctx, run, target.sessionId, pending.messageId, pending.body);
}
