import type { AppContext } from "../runs/types.ts";
import { handleHealthz } from "./health.ts";
import { handleOauthAuthorize, handleOauthCallback } from "./oauth.ts";
import { handleOpen } from "./open.ts";
import { json } from "./responses.ts";
import { handleLinearWebhook } from "./webhooks.ts";

export type CreateServerOptions = {
  ctx: AppContext;
  /** Override listen port (tests use 0). */
  port?: number;
  hostname?: string;
};

export type AppServer = {
  port: number;
  hostname: string;
  url: string;
  stop: (closeActiveConnections?: boolean) => void;
};

/**
 * Bun.serve router. Keep handlers thin — business logic lives in runs/.
 *
 * Primary routes (Wave B ticket): /healthz, /oauth/*, /webhooks/linear
 * Compatibility aliases for README/manifest: /health, /webhook
 */
export function createServer(options: CreateServerOptions): AppServer {
  const { ctx } = options;
  const server = Bun.serve({
    port: options.port ?? ctx.config.port,
    hostname: options.hostname ?? "0.0.0.0",
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);
      try {
        if (
          request.method === "GET" &&
          (url.pathname === "/healthz" || url.pathname === "/health")
        ) {
          return handleHealthz(ctx);
        }
        if (request.method === "GET" && url.pathname === "/oauth/authorize") {
          return handleOauthAuthorize(ctx);
        }
        if (request.method === "GET" && url.pathname === "/oauth/callback") {
          return await handleOauthCallback(ctx, url);
        }
        if (request.method === "GET" && url.pathname === "/open") {
          return handleOpen(ctx, url);
        }
        if (
          request.method === "POST" &&
          (url.pathname === "/webhooks/linear" || url.pathname === "/webhook")
        ) {
          return await handleLinearWebhook(ctx, request);
        }
        return json({ ok: false, error: "Not found." }, 404);
      } catch (error) {
        console.error("[http]", error);
        return json({ ok: false, error: "Request failed." }, 500);
      }
    },
  });

  const port = server.port;
  const hostname = server.hostname;
  if (port === undefined || hostname === undefined) {
    server.stop(true);
    throw new Error("Bun.serve did not bind a port/hostname");
  }

  return {
    port,
    hostname,
    url: `http://${hostname}:${port}`,
    stop: (closeActiveConnections = true) => {
      server.stop(closeActiveConnections);
    },
  };
}

export { handleHealthz } from "./health.ts";
export { handleOauthAuthorize, handleOauthCallback } from "./oauth.ts";
export { handleOpen } from "./open.ts";
export { html, json, oauthResultPage, redirect } from "./responses.ts";
export { handleLinearWebhook } from "./webhooks.ts";
