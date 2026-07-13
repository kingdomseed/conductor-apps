import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const routingPayloadSchema = z.object({
  version: z.literal(1),
  organizationId: z.string().min(1),
  agentSessionId: z.string().min(1),
  workspaceId: z.string().min(1),
  sessionId: z.string().min(1),
  ownerLinearUserId: z.string().min(1),
  ownerConductorUserId: z.string().min(1),
});

export type RoutingPayload = z.infer<typeof routingPayloadSchema>;

export class RoutingMarkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RoutingMarkerError";
  }
}

function encodePayload(payload: RoutingPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function signEncodedPayload(secret: string, encodedPayload: string): string {
  return createHmac("sha256", secret).update(encodedPayload).digest("hex");
}

export function buildRoutingUrl(input: {
  publicBaseUrl: string;
  signingSecret: string;
  payload: RoutingPayload;
}): string {
  const encodedPayload = encodePayload(input.payload);
  const url = new URL("/open", input.publicBaseUrl);
  url.searchParams.set("route", encodedPayload);
  url.searchParams.set(
    "signature",
    signEncodedPayload(input.signingSecret, encodedPayload),
  );
  return url.toString();
}

export function verifyRoutingUrl(input: {
  value: string | URL;
  publicBaseUrl: string;
  signingSecret: string;
}): RoutingPayload {
  const url = typeof input.value === "string" ? new URL(input.value) : input.value;
  const expected = new URL("/open", input.publicBaseUrl);
  if (
    url.protocol !== expected.protocol ||
    url.origin !== expected.origin ||
    url.pathname !== expected.pathname
  ) {
    throw new RoutingMarkerError("Routing marker is not on the configured app origin.");
  }

  const encodedPayload = url.searchParams.get("route");
  const signature = url.searchParams.get("signature");
  if (
    encodedPayload === null ||
    !/^[A-Za-z0-9_-]+$/.test(encodedPayload) ||
    signature === null ||
    !/^[0-9a-f]{64}$/i.test(signature)
  ) {
    throw new RoutingMarkerError("Routing marker is malformed.");
  }

  const received = Buffer.from(signature, "hex");
  const expectedSig = Buffer.from(
    signEncodedPayload(input.signingSecret, encodedPayload),
    "hex",
  );
  if (
    received.byteLength !== expectedSig.byteLength ||
    !timingSafeEqual(received, expectedSig)
  ) {
    throw new RoutingMarkerError("Routing marker signature is invalid.");
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    throw new RoutingMarkerError("Routing marker payload is invalid.");
  }

  const parsed = routingPayloadSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new RoutingMarkerError("Routing marker payload is invalid.");
  }
  return parsed.data;
}

/** Allow only conductor:// links and conductor.build web hosts. */
export function isAllowedConductorRedirect(target: URL): boolean {
  if (target.protocol === "conductor:") {
    return true;
  }
  if (target.protocol !== "https:") {
    return false;
  }
  const host = target.hostname.toLowerCase();
  return host === "conductor.build" || host.endsWith(".conductor.build");
}
