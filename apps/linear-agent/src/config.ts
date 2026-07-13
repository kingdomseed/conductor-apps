import { z } from "zod";
import { DEFAULT_INITIAL_INSTRUCTION } from "./prompt/normalize.ts";

const MIN_SECRET_BYTES = 32;

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}

export function isLoopbackHttpUrl(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" && isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

const nonEmptyString = z.string().trim().min(1);

const secretAtLeast32Bytes = nonEmptyString.superRefine((value, ctx) => {
  if (new TextEncoder().encode(value).byteLength < MIN_SECRET_BYTES) {
    ctx.addIssue({
      code: "custom",
      message: `must be at least ${MIN_SECRET_BYTES} bytes`,
    });
  }
});

const positiveInt = z.coerce.number().int().positive();

/** TCP/UDP port: 1–65535 (positiveInt alone allows values like 99999). */
const portNumber = z.coerce.number().int().min(1).max(65535);

const publicBaseUrlSchema = nonEmptyString.superRefine((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: "custom", message: "must be a valid absolute URL" });
    return;
  }

  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    ctx.addIssue({
      code: "custom",
      message: "must be an origin only (no path, query, or hash)",
    });
  }

  if (url.protocol === "https:") {
    return;
  }

  if (url.protocol === "http:" && isLoopbackHostname(url.hostname)) {
    return;
  }

  ctx.addIssue({
    code: "custom",
    message: "must use https:// outside loopback (http://localhost is allowed)",
  });
});

const envSchema = z.object({
  LINEAR_OAUTH_CLIENT_ID: nonEmptyString,
  LINEAR_OAUTH_CLIENT_SECRET: nonEmptyString,
  LINEAR_WEBHOOK_SIGNING_SECRET: nonEmptyString,
  LINEAR_ORGANIZATION_ID: nonEmptyString,
  LINEAR_OWNER_USER_ID: nonEmptyString,
  CONDUCTOR_API_KEY: nonEmptyString,
  CONDUCTOR_PROJECT_ID: nonEmptyString,
  ROUTING_MARKER_SIGNING_SECRET: secretAtLeast32Bytes,
  TOKEN_ENCRYPTION_KEY: secretAtLeast32Bytes,
  PUBLIC_BASE_URL: publicBaseUrlSchema,
  PORT: portNumber.default(3131),
  DB_PATH: nonEmptyString.default("./data/linear-agent.sqlite"),
  CONDUCTOR_INITIAL_INSTRUCTION: nonEmptyString.default(DEFAULT_INITIAL_INSTRUCTION),
  CONDUCTOR_STATUS_POLL_MS: positiveInt.default(2_000),
  CONDUCTOR_STATUS_TIMEOUT_MS: positiveInt.default(30 * 60 * 1_000),
  CONDUCTOR_SESSION_POLL_MS: positiveInt.default(2_000),
  CONDUCTOR_SESSION_TIMEOUT_MS: positiveInt.default(30 * 60 * 1_000),
  CONDUCTOR_BRANCH: nonEmptyString.optional(),
  OUTBOX_POLL_MS: positiveInt.default(1_000),
  /** Override Conductor API origin (tests / local doubles). */
  CONDUCTOR_API_BASE_URL: nonEmptyString.optional(),
  CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: z.literal("1").optional(),
  /** Override Linear GraphQL endpoint (tests / local doubles). */
  LINEAR_GRAPHQL_URL: nonEmptyString.optional(),
  /** Override Linear OAuth token endpoint (tests / local doubles). */
  LINEAR_OAUTH_TOKEN_URL: nonEmptyString.optional(),
});

export type AppConfig = {
  linearOauthClientId: string;
  linearOauthClientSecret: string;
  linearWebhookSigningSecret: string;
  linearOrganizationId: string;
  linearOwnerUserId: string;
  conductorApiKey: string;
  conductorProjectId: string;
  routingMarkerSigningSecret: string;
  tokenEncryptionKey: string;
  publicBaseUrl: string;
  port: number;
  dbPath: string;
  conductorInitialInstruction: string;
  conductorStatusPollMs: number;
  conductorStatusTimeoutMs: number;
  conductorSessionPollMs: number;
  conductorSessionTimeoutMs: number;
  conductorBranch: string | undefined;
  outboxPollMs: number;
  conductorApiBaseUrl: string | undefined;
  conductorAllowInsecureHttpForTests: boolean;
  linearGraphqlUrl: string | undefined;
  linearOauthTokenUrl: string | undefined;
};

export class ConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

function formatIssuePath(path: ReadonlyArray<PropertyKey>): string {
  if (path.length === 0) {
    return "(root)";
  }
  return path.map(String).join(".");
}

/**
 * Parse process env once at startup. Collects every missing/invalid variable
 * into a single ConfigError (SPEC §7 — fail fast on ALL required secrets).
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const path = formatIssuePath(issue.path);
      return `${path}: ${issue.message}`;
    });
    // De-dupe while preserving order — zod may emit multiple issues per field.
    const unique = [...new Set(issues)];
    throw new ConfigError(unique);
  }

  const raw = result.data;
  return {
    linearOauthClientId: raw.LINEAR_OAUTH_CLIENT_ID,
    linearOauthClientSecret: raw.LINEAR_OAUTH_CLIENT_SECRET,
    linearWebhookSigningSecret: raw.LINEAR_WEBHOOK_SIGNING_SECRET,
    linearOrganizationId: raw.LINEAR_ORGANIZATION_ID,
    linearOwnerUserId: raw.LINEAR_OWNER_USER_ID,
    conductorApiKey: raw.CONDUCTOR_API_KEY,
    conductorProjectId: raw.CONDUCTOR_PROJECT_ID,
    routingMarkerSigningSecret: raw.ROUTING_MARKER_SIGNING_SECRET,
    tokenEncryptionKey: raw.TOKEN_ENCRYPTION_KEY,
    publicBaseUrl: raw.PUBLIC_BASE_URL.replace(/\/$/, ""),
    port: raw.PORT,
    dbPath: raw.DB_PATH,
    conductorInitialInstruction: raw.CONDUCTOR_INITIAL_INSTRUCTION,
    conductorStatusPollMs: raw.CONDUCTOR_STATUS_POLL_MS,
    conductorStatusTimeoutMs: raw.CONDUCTOR_STATUS_TIMEOUT_MS,
    conductorSessionPollMs: raw.CONDUCTOR_SESSION_POLL_MS,
    conductorSessionTimeoutMs: raw.CONDUCTOR_SESSION_TIMEOUT_MS,
    conductorBranch: raw.CONDUCTOR_BRANCH,
    outboxPollMs: raw.OUTBOX_POLL_MS,
    conductorApiBaseUrl: raw.CONDUCTOR_API_BASE_URL,
    conductorAllowInsecureHttpForTests:
      raw.CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS === "1" &&
      isLoopbackHttpUrl(raw.CONDUCTOR_API_BASE_URL),
    linearGraphqlUrl: raw.LINEAR_GRAPHQL_URL,
    linearOauthTokenUrl: raw.LINEAR_OAUTH_TOKEN_URL,
  };
}
