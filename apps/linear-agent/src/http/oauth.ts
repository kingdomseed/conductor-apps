import { randomBytes } from "node:crypto";
import { LinearClient } from "../linear/client.ts";
import { buildAuthorizeUrl, exchangeAuthorizationCode } from "../linear/oauth.ts";
import { type AppContext, OAUTH_SCOPES, OAUTH_STATE_MAX_AGE_MS } from "../runs/types.ts";
import { html, oauthResultPage, redirect } from "./responses.ts";

function oauthRedirectUri(ctx: AppContext): string {
  return new URL("/oauth/callback", ctx.config.publicBaseUrl).toString();
}

export function handleOauthAuthorize(ctx: AppContext): Response {
  const state = randomBytes(32).toString("hex");
  ctx.repos.oauthStates.save(state, ctx.now(), OAUTH_STATE_MAX_AGE_MS);
  const location = buildAuthorizeUrl({
    clientId: ctx.config.linearOauthClientId,
    redirectUri: oauthRedirectUri(ctx),
    state,
    scopes: OAUTH_SCOPES,
  });
  return redirect(location, 302);
}

export async function handleOauthCallback(ctx: AppContext, url: URL): Promise<Response> {
  const state = url.searchParams.get("state");
  if (
    state === null ||
    !ctx.repos.oauthStates.consume(state, ctx.now(), OAUTH_STATE_MAX_AGE_MS)
  ) {
    return html(
      oauthResultPage({
        ok: false,
        title: "Install failed",
        message: "Invalid or expired OAuth state. Start again from /oauth/authorize.",
      }),
      400,
    );
  }

  if (url.searchParams.has("error")) {
    return html(
      oauthResultPage({
        ok: false,
        title: "Install denied",
        message: "Linear authorization was denied.",
        details: [url.searchParams.get("error") ?? "error"],
      }),
      400,
    );
  }

  const code = url.searchParams.get("code");
  if (code === null || code.length === 0) {
    return html(
      oauthResultPage({
        ok: false,
        title: "Install failed",
        message: "OAuth callback omitted the authorization code.",
      }),
      400,
    );
  }

  try {
    const token = await exchangeAuthorizationCode({
      code,
      clientId: ctx.config.linearOauthClientId,
      clientSecret: ctx.config.linearOauthClientSecret,
      redirectUri: oauthRedirectUri(ctx),
      ...(ctx.config.linearOauthTokenUrl !== undefined
        ? { tokenUrl: ctx.config.linearOauthTokenUrl }
        : {}),
    });

    const client = new LinearClient({
      accessToken: token.accessToken,
      ...(ctx.config.linearGraphqlUrl !== undefined
        ? { graphqlUrl: ctx.config.linearGraphqlUrl }
        : {}),
    });
    const identity = await client.fetchViewerIdentity();

    if (identity.organizationId !== ctx.config.linearOrganizationId) {
      return html(
        oauthResultPage({
          ok: false,
          title: "Wrong Linear organization",
          message:
            "This deployment is bound to a different Linear organization. Check LINEAR_ORGANIZATION_ID.",
          details: [`Installed org: ${identity.organizationId}`],
        }),
        403,
      );
    }

    const now = ctx.now();
    const expiresAt = token.expiresIn === null ? null : now + token.expiresIn * 1_000;

    await ctx.repos.installations.save(
      {
        organizationId: identity.organizationId,
        organizationName: identity.organizationName,
        appUserId: identity.appUserId,
        appUserName: identity.appUserName,
      },
      {
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        tokenType: token.tokenType,
        scopes: token.scope,
        expiresAt,
      },
      now,
    );

    return html(
      oauthResultPage({
        ok: true,
        title: "Conductor Agent installed",
        message:
          "Linear app install succeeded. Delegate a test issue to the agent to verify the loop.",
        details: [
          `App user: ${identity.appUserName}`,
          `Organization: ${identity.organizationName}`,
        ],
      }),
      200,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "OAuth callback failed.";
    console.error("[oauth/callback]", message);
    return html(
      oauthResultPage({
        ok: false,
        title: "Install failed",
        message: "Could not complete the Linear OAuth install.",
        details: [message],
      }),
      500,
    );
  }
}
