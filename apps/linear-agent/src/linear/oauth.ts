import type { ZodError, ZodType } from "zod";
import { type LinearTokenBundle, linearTokenResponseSchema } from "./schemas.ts";

const LINEAR_AUTHORIZE_URL = "https://linear.app/oauth/authorize";
const LINEAR_TOKEN_URL = "https://api.linear.app/oauth/token";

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
};

export type RefreshAccessTokenInput = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** Override token endpoint (tests / local doubles). */
  tokenUrl?: string;
};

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
  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      grant_type: "authorization_code",
    }),
  });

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
  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: input.refreshToken,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      grant_type: "refresh_token",
    }),
  });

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
