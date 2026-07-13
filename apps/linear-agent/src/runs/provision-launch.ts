import type { Run } from "../domain/types.ts";
import {
  buildRoutingUrl,
  type RoutingPayload,
  verifyRoutingUrl,
} from "../routing/marker.ts";
import { bindProvisionedTarget } from "./provision-target.ts";
import type { AppContext } from "./types.ts";
import { OPEN_IN_CONDUCTOR_LABEL } from "./types.ts";
import { failRunQuiet, thoughtActivityId } from "./writeback.ts";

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

export async function recoverTargetFromLinear(
  ctx: AppContext,
  run: Run,
): Promise<{ workspaceId: string; sessionId: string; deepLink: string } | null> {
  const client = await ctx.tokens.getClient(run.organizationId);
  const links = await client.readAgentSessionExternalLinks(run.agentSessionId);
  if (ctx.shuttingDown || ctx.databaseClosed) {
    return null;
  }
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
  const workspace = await ctx.conductor.workspaces.get({
    workspaceId: payload.workspaceId,
  });
  return {
    workspaceId: payload.workspaceId,
    sessionId: payload.sessionId,
    deepLink: workspace.deepLink,
  };
}

/**
 * Launch-validity gate (moved off the webhook ack path). Quietly terminalizes
 * ignored sessions with no Linear activity; never creates a Conductor workspace
 * for an invalid session. Status `active` is accepted when signed-marker
 * recovery finds our Open-in-Conductor link (fresh-DB redelivery after crash).
 */
export async function validateLaunchSession(
  ctx: AppContext,
  run: Run,
): Promise<{ kind: "ok"; run: Run } | { kind: "rejected" }> {
  const installation = await ctx.repos.installations.get(run.organizationId);
  if (ctx.shuttingDown || ctx.databaseClosed) {
    return { kind: "rejected" };
  }
  if (installation === null) {
    failRunQuiet(
      ctx,
      run.organizationId,
      run.agentSessionId,
      "Linear installation disappeared before launch validation.",
    );
    return { kind: "rejected" };
  }

  const client = await ctx.tokens.getClient(run.organizationId);
  if (ctx.shuttingDown || ctx.databaseClosed) {
    return { kind: "rejected" };
  }
  const currentSession = await client.readAgentSession(run.agentSessionId);
  if (ctx.shuttingDown || ctx.databaseClosed) {
    return { kind: "rejected" };
  }

  if (currentSession === null) {
    failRunQuiet(
      ctx,
      run.organizationId,
      run.agentSessionId,
      "Agent Session was missing at launch validation.",
    );
    return { kind: "rejected" };
  }
  if (currentSession.appUserId !== installation.appUserId) {
    failRunQuiet(
      ctx,
      run.organizationId,
      run.agentSessionId,
      "Agent Session app user does not match this installation.",
    );
    return { kind: "rejected" };
  }
  if (currentSession.dismissedAt !== null) {
    failRunQuiet(
      ctx,
      run.organizationId,
      run.agentSessionId,
      "Agent Session was dismissed before launch.",
    );
    return { kind: "rejected" };
  }
  if (currentSession.archivedAt !== null) {
    failRunQuiet(
      ctx,
      run.organizationId,
      run.agentSessionId,
      "Agent Session was archived before launch.",
    );
    return { kind: "rejected" };
  }
  if (currentSession.endedAt !== null) {
    failRunQuiet(
      ctx,
      run.organizationId,
      run.agentSessionId,
      "Agent Session had already ended before launch.",
    );
    return { kind: "rejected" };
  }
  if (currentSession.status === "pending") {
    return { kind: "ok", run };
  }
  if (currentSession.status === "active") {
    if (run.workspaceId !== null) {
      return { kind: "ok", run };
    }
    const thought = ctx.repos.outbox.getByExternalId(
      thoughtActivityId(run.organizationId, run.agentSessionId),
    );
    if (thought !== null && thought.reportedAt !== null) {
      return { kind: "ok", run };
    }
    // Fresh-DB redelivery after a prior process posted a thought: accept
    // active only when our signed Open-in-Conductor marker is recoverable (F2).
    const recovered = await recoverTargetFromLinear(ctx, run);
    if (ctx.shuttingDown || ctx.databaseClosed) {
      return { kind: "rejected" };
    }
    if (recovered !== null) {
      const bound = bindProvisionedTarget(
        ctx,
        run,
        recovered.workspaceId,
        recovered.sessionId,
        recovered.deepLink,
      );
      return { kind: "ok", run: bound };
    }
    failRunQuiet(
      ctx,
      run.organizationId,
      run.agentSessionId,
      "Agent Session is active but no recoverable Conductor marker was found.",
    );
    return { kind: "rejected" };
  }

  failRunQuiet(
    ctx,
    run.organizationId,
    run.agentSessionId,
    `Agent Session status was ${currentSession.status} at launch validation.`,
  );
  return { kind: "rejected" };
}
