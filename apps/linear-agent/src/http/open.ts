import {
  isAllowedConductorRedirect,
  type RoutingPayload,
  verifyRoutingUrl,
} from "../routing/marker.ts";
import type { AppContext } from "../runs/types.ts";
import { json, redirect } from "./responses.ts";

export function handleOpen(ctx: AppContext, url: URL): Response {
  let payload: RoutingPayload;
  try {
    // Reverse proxies commonly forward their internal request origin. Rebuild the
    // inbound URL against the configured public origin before verifying the
    // signature that was generated for the public link.
    const publicUrl = new URL(`${url.pathname}${url.search}`, ctx.config.publicBaseUrl);
    payload = verifyRoutingUrl({
      value: publicUrl,
      publicBaseUrl: ctx.config.publicBaseUrl,
      signingSecret: ctx.config.routingMarkerSigningSecret,
    });
  } catch {
    return json({ ok: false, error: "Invalid routing marker." }, 400);
  }

  const run = ctx.repos.runs.getRun(payload.organizationId, payload.agentSessionId);
  if (
    run === null ||
    run.conductorDeepLink === null ||
    run.workspaceId !== payload.workspaceId ||
    run.conductorSessionId !== payload.sessionId ||
    run.ownerLinearUserId !== payload.ownerLinearUserId ||
    run.ownerConductorUserId !== payload.ownerConductorUserId
  ) {
    return json({ ok: false, error: "Routing target was not found." }, 404);
  }

  let target: URL;
  try {
    target = new URL(run.conductorDeepLink);
  } catch {
    return json({ ok: false, error: "Stored routing target is unsafe." }, 500);
  }

  if (!isAllowedConductorRedirect(target)) {
    return json({ ok: false, error: "Stored routing target is unsafe." }, 500);
  }

  return redirect(target.toString(), 307);
}
