import { randomUUID } from "node:crypto";
import type { HarnessIdentity } from "./types.ts";

export const TEST_SECRETS = {
  oauthClientId: "test-oauth-client-id",
  oauthClientSecret: "test-oauth-client-secret",
  webhookSigningSecret: "test-linear-webhook-signing-secret",
  routingMarkerSigningSecret: "test-routing-marker-secret-32b-min!!",
  tokenEncryptionKey: "test-token-encryption-key-32-bytes!",
  conductorApiKey: "test-api-key",
} as const;

export function createIdentity(
  overrides: Partial<HarnessIdentity> = {},
): HarnessIdentity {
  return {
    organizationId: overrides.organizationId ?? randomUUID(),
    ownerLinearUserId: overrides.ownerLinearUserId ?? randomUUID(),
    ownerConductorUserId: overrides.ownerConductorUserId ?? randomUUID(),
    appUserId: overrides.appUserId ?? randomUUID(),
    projectId: overrides.projectId ?? randomUUID(),
    projectGitRemote:
      overrides.projectGitRemote ?? "https://github.com/jason-holt-digital/tome_keeper",
    workspaceId: overrides.workspaceId ?? "ws-scenario-1",
    sessionId: overrides.sessionId ?? "sess-scenario-1",
    deepLink: overrides.deepLink ?? "conductor://workspace/ws-scenario-1",
  };
}

/**
 * Probe an ephemeral port for harness boot. Callers must retry on EADDRINUSE
 * because another process can claim the port between stop and the next bind
 * (TOCTOU). `startScenarioHarness` retries up to 5 times.
 */
export function reservePort(): number {
  const reservation = Bun.serve({
    port: 0,
    fetch: () => new Response("reserved"),
  });
  const port = reservation.port;
  reservation.stop(true);
  if (port === undefined) {
    throw new Error("Bun did not allocate a test port.");
  }
  return port;
}

export function buildTestEnv(input: {
  port: number;
  publicBaseUrl: string;
  dbPath: string;
  identity: HarnessIdentity;
  conductorBaseUrl: string;
  linearGraphqlUrl: string;
  linearOauthTokenUrl: string;
  extras?: Record<string, string | undefined>;
}): Record<string, string | undefined> {
  return {
    LINEAR_OAUTH_CLIENT_ID: TEST_SECRETS.oauthClientId,
    LINEAR_OAUTH_CLIENT_SECRET: TEST_SECRETS.oauthClientSecret,
    LINEAR_WEBHOOK_SIGNING_SECRET: TEST_SECRETS.webhookSigningSecret,
    LINEAR_ORGANIZATION_ID: input.identity.organizationId,
    LINEAR_OWNER_USER_ID: input.identity.ownerLinearUserId,
    CONDUCTOR_API_KEY: TEST_SECRETS.conductorApiKey,
    ROUTING_MARKER_SIGNING_SECRET: TEST_SECRETS.routingMarkerSigningSecret,
    TOKEN_ENCRYPTION_KEY: TEST_SECRETS.tokenEncryptionKey,
    PUBLIC_BASE_URL: input.publicBaseUrl,
    PORT: String(input.port),
    DB_PATH: input.dbPath,
    CONDUCTOR_API_BASE_URL: input.conductorBaseUrl,
    CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
    LINEAR_GRAPHQL_URL: input.linearGraphqlUrl,
    LINEAR_OAUTH_TOKEN_URL: input.linearOauthTokenUrl,
    CONDUCTOR_STATUS_POLL_MS: "5",
    CONDUCTOR_STATUS_TIMEOUT_MS: "5000",
    CONDUCTOR_SESSION_POLL_MS: "5",
    CONDUCTOR_SESSION_TIMEOUT_MS: "5000",
    OUTBOX_POLL_MS: "5",
    CONDUCTOR_INITIAL_INSTRUCTION: "Work the task described below.",
    ...input.extras,
  };
}
