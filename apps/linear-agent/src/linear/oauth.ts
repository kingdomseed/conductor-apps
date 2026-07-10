import type { ZodError, ZodType } from "zod";
import { type LinearTokenBundle, linearTokenResponseSchema } from "./schemas.ts";

const LINEAR_AUTHORIZE_URL = "https://linear.app/oauth/authorize";
const LINEAR_TOKEN_URL = "https://api.linear.app/oauth/token";
/** Match GraphQL client bound; tests inject a shorter `timeoutMs`. */
const OAUTH_REQUEST_TIMEOUT_MS = 30_000;

export class LinearOAuthError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "LinearOAuthError";
    this.status = status;
  }
}

export type BuildAuthorizeUrlInput = {
  clientId: string;
  redirectUri: string;
  state: string;
  scopes: readonly string[] | string;
};

export type ExchangeAuthorizationCodeInput = {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Override token endpoint (tests / local doubles). */
  tokenUrl?: string;
  /** Override request timeout in ms (tests). Defaults to OAUTH_REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
};

export type RefreshAccessTokenInput = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** Override token endpoint (tests / local doubles). */
  tokenUrl?: string;
  /** Override request timeout in ms (tests). Defaults to OAUTH_REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
};

function isAbortOrTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === "AbortError" || error.name === "TimeoutError";
}

function summarizeZodError(error: ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

function parseWithSchema<T>(operation: string, schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new LinearOAuthError(
      `${operation} response failed schema validation: ${summarizeZodError(result.error)}`,
    );
  }
  return result.data;
}

function toTokenBundle(raw: {
  access_token: string;
  refresh_token: string | null;
  token_type: string;
  scope: string;
  expires_in: number | null;
}): LinearTokenBundle {
  return {
    accessToken: raw.access_token,
    refreshToken: raw.refresh_token,
    tokenType: raw.token_type,
    scope: raw.scope,
    expiresIn: raw.expires_in,
  };
}

async function postTokenRequest(
  operation: string,
  tokenUrl: string,
  body: URLSearchParams,
  timeoutMs: number,
): Promise<Response> {
  try {
    return await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isAbortOrTimeoutError(error)) {
      throw new LinearOAuthError(`${operation} request timed out after ${timeoutMs}ms`);
    }
    throw error;
  }
}

export function buildAuthorizeUrl(input: BuildAuthorizeUrlInput): string {
  const scope = typeof input.scopes === "string" ? input.scopes : input.scopes.join(",");
  const url = new URL(LINEAR_AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope,
    state: input.state,
    actor: "app",
  }).toString();
  return url.toString();
}

export async function exchangeAuthorizationCode(
  input: ExchangeAuthorizationCodeInput,
): Promise<LinearTokenBundle> {
  const operation = "Linear OAuth code exchange";
  const tokenUrl = input.tokenUrl ?? LINEAR_TOKEN_URL;
  const timeoutMs = input.timeoutMs ?? OAUTH_REQUEST_TIMEOUT_MS;
  const response = await postTokenRequest(
    operation,
    tokenUrl,
    new URLSearchParams({
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      grant_type: "authorization_code",
    }),
    timeoutMs,
  );

  if (!response.ok) {
    throw new LinearOAuthError(
      `${operation} failed with HTTP ${response.status}.`,
      response.status,
    );
  }

  const raw = parseWithSchema(
    operation,
    linearTokenResponseSchema,
    await response.json(),
  );
  return toTokenBundle(raw);
}

/**
 * Refresh an access token. Callers persist the returned bundle (SPEC §7);
 * this module only performs the pure HTTP exchange.
 */
export async function refreshAccessToken(
  input: RefreshAccessTokenInput,
): Promise<LinearTokenBundle> {
  const operation = "Linear OAuth token refresh";
  const tokenUrl = input.tokenUrl ?? LINEAR_TOKEN_URL;
  const timeoutMs = input.timeoutMs ?? OAUTH_REQUEST_TIMEOUT_MS;
  const response = await postTokenRequest(
    operation,
    tokenUrl,
    new URLSearchParams({
      refresh_token: input.refreshToken,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      grant_type: "refresh_token",
    }),
    timeoutMs,
  );

  if (!response.ok) {
    throw new LinearOAuthError(
      `${operation} failed with HTTP ${response.status}.`,
      response.status,
    );
  }

  const raw = parseWithSchema(
    operation,
    linearTokenResponseSchema,
    await response.json(),
  );
  return toTokenBundle(raw);
}
