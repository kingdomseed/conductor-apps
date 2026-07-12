import { DEFAULT_API_URL, DEFAULT_REQUEST_TIMEOUT_MS } from "./constants.ts";
import { configurationError } from "./errors.ts";
import type { GlobalOptions } from "./types.ts";

export type RemoteConfig = {
  apiKey: string;
  baseUrl: string;
  requestTimeoutMs: number;
  sessionId?: string;
  allowInsecureHttpForTests: boolean;
};

export type PublicRemoteConfig = Omit<RemoteConfig, "apiKey"> & { hasApiKey: boolean };

export function loadRemoteConfig(
  env: Readonly<Record<string, string | undefined>>,
  options: GlobalOptions,
  requireApiKey = true,
): RemoteConfig {
  const apiKey = env.CONDUCTOR_API_KEY?.trim() ?? "";
  if (requireApiKey && apiKey.length === 0) {
    throw configurationError(
      "CONDUCTOR_API_KEY is required.",
      "missing_conductor_api_key",
    );
  }

  const parsedBaseUrl = normalizeBaseUrl(
    options.apiUrl ?? env.CONDUCTOR_API_URL ?? DEFAULT_API_URL,
  );
  const insecureOverride = env.CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS === "1";
  const allowInsecureHttpForTests =
    parsedBaseUrl.protocol === "http:" &&
    insecureOverride &&
    isLoopback(parsedBaseUrl.hostname);
  if (parsedBaseUrl.protocol !== "https:" && !allowInsecureHttpForTests) {
    throw configurationError(
      "CONDUCTOR_API_URL must use HTTPS (plain HTTP is allowed only for explicit loopback tests).",
      "insecure_conductor_api_url",
    );
  }

  const requestTimeoutMs = parseRequestTimeout(
    options.requestTimeoutMs ?? env.CONDUCTOR_REQUEST_TIMEOUT_MS,
  );
  const sessionId = env.CONDUCTOR_SESSION_ID?.trim();
  return {
    apiKey,
    baseUrl: parsedBaseUrl.origin,
    requestTimeoutMs,
    allowInsecureHttpForTests,
    ...(sessionId === undefined || sessionId.length === 0 ? {} : { sessionId }),
  };
}

export function publicRemoteConfig(config: RemoteConfig): PublicRemoteConfig {
  return {
    baseUrl: config.baseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    allowInsecureHttpForTests: config.allowInsecureHttpForTests,
    hasApiKey: config.apiKey.length > 0,
    ...(config.sessionId === undefined ? {} : { sessionId: "configured" }),
  };
}

function normalizeBaseUrl(value: string): URL {
  const trimmed = value.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw configurationError("CONDUCTOR_API_URL is not a valid URL.", "invalid_api_url");
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw configurationError(
      "CONDUCTOR_API_URL must not contain credentials.",
      "credentials_in_api_url",
    );
  }
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw configurationError(
      "CONDUCTOR_API_URL must be an origin without path, query, or hash.",
      "invalid_api_url",
    );
  }
  return parsed;
}

function parseRequestTimeout(value: string | number | undefined): number {
  if (value === undefined) {
    return DEFAULT_REQUEST_TIMEOUT_MS;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw configurationError(
      "CONDUCTOR_REQUEST_TIMEOUT_MS must be a positive integer.",
      "invalid_request_timeout",
    );
  }
  return parsed;
}

function isLoopback(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}
