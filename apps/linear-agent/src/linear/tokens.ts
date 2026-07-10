import type {
  Installation,
  InstallationIdentity,
  InstallationsRepository,
} from "../db/installations.ts";
import { LinearClient } from "./client.ts";
import { refreshAccessToken } from "./oauth.ts";

/** Refresh when expiry is within this window (SPEC §7). */
export const TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1_000;

export class LinearTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinearTokenError";
  }
}

export type LinearTokenProviderOptions = {
  installations: InstallationsRepository;
  clientId: string;
  clientSecret: string;
  now?: () => number;
};

/**
 * Supplies a LinearClient with a fresh access token. Refreshes and persists the
 * encrypted token bundle when `expires_at` is within five minutes.
 */
export class LinearTokenProvider {
  readonly #installations: InstallationsRepository;
  readonly #clientId: string;
  readonly #clientSecret: string;
  readonly #now: () => number;

  constructor(options: LinearTokenProviderOptions) {
    this.#installations = options.installations;
    this.#clientId = options.clientId;
    this.#clientSecret = options.clientSecret;
    this.#now = options.now ?? Date.now;
  }

  async getClient(organizationId: string): Promise<LinearClient> {
    const accessToken = await this.getAccessToken(organizationId);
    return new LinearClient({ accessToken });
  }

  async getAccessToken(organizationId: string): Promise<string> {
    const installation = await this.#installations.get(organizationId);
    if (installation === null) {
      throw new LinearTokenError(
        `No Linear installation for organization ${organizationId}. Re-run /oauth/authorize.`,
      );
    }
    return this.ensureFresh(installation);
  }

  async ensureFresh(installation: Installation): Promise<string> {
    const now = this.#now();
    const needsRefresh =
      installation.expiresAt !== null &&
      installation.expiresAt - now <= TOKEN_REFRESH_SKEW_MS;

    if (!needsRefresh) {
      return installation.accessToken;
    }

    if (installation.refreshToken === null) {
      throw new LinearTokenError(
        "Linear access token is expired and no refresh_token is stored. Re-run /oauth/authorize.",
      );
    }

    try {
      const bundle = await refreshAccessToken({
        clientId: this.#clientId,
        clientSecret: this.#clientSecret,
        refreshToken: installation.refreshToken,
      });

      const identity: InstallationIdentity = {
        organizationId: installation.organizationId,
        organizationName: installation.organizationName,
        appUserId: installation.appUserId,
        appUserName: installation.appUserName,
      };

      const expiresAt = bundle.expiresIn === null ? null : now + bundle.expiresIn * 1_000;

      await this.#installations.save(
        identity,
        {
          accessToken: bundle.accessToken,
          refreshToken: bundle.refreshToken ?? installation.refreshToken,
          tokenType: bundle.tokenType,
          scopes: bundle.scope.length > 0 ? bundle.scope : installation.scopes,
          expiresAt,
        },
        now,
      );

      return bundle.accessToken;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown refresh failure";
      console.error(
        `[linear-token] refresh failed for org ${installation.organizationId}: ${detail}. Re-run /oauth/authorize.`,
      );
      throw new LinearTokenError(
        `Linear token refresh failed. Re-run /oauth/authorize. (${detail})`,
      );
    }
  }
}
