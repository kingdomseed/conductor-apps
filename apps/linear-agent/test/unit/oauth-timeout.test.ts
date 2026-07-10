import { afterEach, describe, expect, test } from "bun:test";
import {
  exchangeAuthorizationCode,
  LinearOAuthError,
  refreshAccessToken,
} from "../../src/linear/oauth.ts";

const servers: Array<{ stop: (close?: boolean) => void }> = [];

afterEach(() => {
  while (servers.length > 0) {
    servers.pop()?.stop(true);
  }
});

type ParkedRequest = {
  release: () => void;
  waitUntilParked: Promise<void>;
};

/**
 * Token endpoint that accepts the connection but never responds until `release()`.
 */
function startParkedTokenServer(): { tokenUrl: string; parked: ParkedRequest } {
  let resolveParked: (() => void) | undefined;
  const waitUntilParked = new Promise<void>((resolve) => {
    resolveParked = resolve;
  });

  let resolveRelease: (() => void) | undefined;
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });

  const server = Bun.serve({
    port: 0,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname === "/oauth/token") {
        resolveParked?.();
        await released;
        return Response.json({
          access_token: "should-not-reach",
          refresh_token: "should-not-reach",
          token_type: "Bearer",
          scope: "read",
          expires_in: 3600,
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  servers.push(server);

  const port = server.port;
  if (port === undefined) {
    throw new Error("test server missing port");
  }

  return {
    tokenUrl: `http://127.0.0.1:${port}/oauth/token`,
    parked: {
      release: () => {
        resolveRelease?.();
      },
      waitUntilParked,
    },
  };
}

async function expectSettlesWithin<T>(
  promise: Promise<T>,
  wallClockMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `${label} did not settle within ${wallClockMs}ms (likely unbounded fetch)`,
            ),
          );
        }, wallClockMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

describe("OAuth token request timeouts", () => {
  test("refreshAccessToken rejects when the token endpoint stalls", async () => {
    const { tokenUrl, parked } = startParkedTokenServer();
    const shortTimeoutMs = 50;

    try {
      const call = refreshAccessToken({
        clientId: "cid",
        clientSecret: "csecret",
        refreshToken: "refresh",
        tokenUrl,
        timeoutMs: shortTimeoutMs,
      });

      await parked.waitUntilParked;

      const error = await expectSettlesWithin(
        call.then(
          () => {
            throw new Error("refreshAccessToken unexpectedly resolved");
          },
          (err: unknown) => err,
        ),
        2_000,
        "refreshAccessToken",
      );

      expect(error).toBeInstanceOf(LinearOAuthError);
      expect((error as LinearOAuthError).message).toContain(
        `timed out after ${shortTimeoutMs}ms`,
      );
    } finally {
      parked.release();
    }
  });

  test("exchangeAuthorizationCode rejects when the token endpoint stalls", async () => {
    const { tokenUrl, parked } = startParkedTokenServer();
    const shortTimeoutMs = 50;

    try {
      const call = exchangeAuthorizationCode({
        code: "auth-code",
        clientId: "cid",
        clientSecret: "csecret",
        redirectUri: "https://agent.example.com/oauth/callback",
        tokenUrl,
        timeoutMs: shortTimeoutMs,
      });

      await parked.waitUntilParked;

      const error = await expectSettlesWithin(
        call.then(
          () => {
            throw new Error("exchangeAuthorizationCode unexpectedly resolved");
          },
          (err: unknown) => err,
        ),
        2_000,
        "exchangeAuthorizationCode",
      );

      expect(error).toBeInstanceOf(LinearOAuthError);
      expect((error as LinearOAuthError).message).toContain(
        `timed out after ${shortTimeoutMs}ms`,
      );
    } finally {
      parked.release();
    }
  });
});
