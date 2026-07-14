import type {
  Installation,
  InstallationIdentity,
  InstallationsRepository,
} from "../db/installations.ts";
import {
  type AttachExternalUrlInput,
  type CandidateRepositoryInput,
  type CreateActivityInput,
  LinearApiError,
  LinearClient,
} from "./client.ts";
import { refreshAccessToken } from "./oauth.ts";
import type {
  LinearAgentSession,
  LinearExternalLink,
  LinearRepositorySuggestion,
  LinearViewerIdentity,
} from "./schemas.ts";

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
  /** Override Linear GraphQL URL (tests / local doubles). */
  graphqlUrl?: string;
  /** Override Linear OAuth token URL (tests / local doubles). */
  tokenUrl?: string;
};

/**
 * LinearClient wrapper that force-refreshes once on HTTP 401 and retries the
 * call. Call sites keep using getClient() without knowing about auth retry.
 */
export class AuthRetryLinearClient {
  #client: LinearClient;
  readonly #provider: LinearTokenProvider;
  readonly #organizationId: string;

  constructor(
    client: LinearClient,
    provider: LinearTokenProvider,
    organizationId: string,
  ) {
    this.#client = client;
    this.#provider = provider;
    this.#organizationId = organizationId;
  }

  async fetchViewerIdentity(): Promise<LinearViewerIdentity> {
    return this.#withAuthRetry((client) => client.fetchViewerIdentity());
  }

  async readAgentSession(agentSessionId: string): Promise<LinearAgentSession | null> {
    return this.#withAuthRetry((client) => client.readAgentSession(agentSessionId));
  }

  async readAgentSessionExternalLinks(
    agentSessionId: string,
  ): Promise<LinearExternalLink[]> {
    return this.#withAuthRetry((client) =>
      client.readAgentSessionExternalLinks(agentSessionId),
    );
  }

  async suggestRepositories(input: {
    issueId: string;
    agentSessionId: string;
    candidateRepositories: CandidateRepositoryInput[];
  }): Promise<LinearRepositorySuggestion[]> {
    return this.#withAuthRetry((client) => client.suggestRepositories(input));
  }

  async attachExternalUrl(input: AttachExternalUrlInput): Promise<void> {
    return this.#withAuthRetry((client) => client.attachExternalUrl(input));
  }

  async createThoughtActivity(input: CreateActivityInput): Promise<string> {
    return this.#withAuthRetry((client) => client.createThoughtActivity(input));
  }

  async createResponseActivity(input: CreateActivityInput): Promise<string> {
    return this.#withAuthRetry((client) => client.createResponseActivity(input));
  }

  async createErrorActivity(input: CreateActivityInput): Promise<string> {
    return this.#withAuthRetry((client) => client.createErrorActivity(input));
  }

  async #withAuthRetry<T>(fn: (client: LinearClient) => Promise<T>): Promise<T> {
    try {
      return await fn(this.#client);
    } catch (error) {
      if (!(error instanceof LinearApiError) || error.status !== 401) {
        throw error;
      }
      const accessToken = await this.#provider.forceRefresh(this.#organizationId);
      this.#client = this.#provider.createClient(accessToken);
      return await fn(this.#client);
    }
  }
}

/**
 * Supplies a LinearClient with a fresh access token. Refreshes and persists the
 * encrypted token bundle when `expires_at` is within five minutes. Also force-
 * refreshes once on HTTP 401 via AuthRetryLinearClient.
 */
export class LinearTokenProvider {
  readonly #installations: InstallationsRepository;
  readonly #clientId: string;
  readonly #clientSecret: string;
  readonly #now: () => number;
  readonly #graphqlUrl: string | undefined;
  readonly #tokenUrl: string | undefined;
  /** Coalesce concurrent refresh attempts per organization. */
  readonly #refreshInFlight = new Map<string, Promise<string>>();

  constructor(options: LinearTokenProviderOptions) {
    this.#installations = options.installations;
    this.#clientId = options.clientId;
    this.#clientSecret = options.clientSecret;
    this.#now = options.now ?? Date.now;
    this.#graphqlUrl = options.graphqlUrl;
    this.#tokenUrl = options.tokenUrl;
  }

  createClient(accessToken: string): LinearClient {
    return new LinearClient({
      accessToken,
      ...(this.#graphqlUrl !== undefined ? { graphqlUrl: this.#graphqlUrl } : {}),
    });
  }

  async getClient(organizationId: string): Promise<AuthRetryLinearClient> {
    const accessToken = await this.getAccessToken(organizationId);
    return new AuthRetryLinearClient(
      this.createClient(accessToken),
      this,
      organizationId,
    );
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
    if (!this.#needsRefresh(installation, this.#now())) {
      return installation.accessToken;
    }
    return this.#coalescedRefresh(installation.organizationId, false);
  }

  /**
   * Force a refresh regardless of expiresAt (e.g. after Linear HTTP 401).
   * Shares the same single-flight map as ensureFresh.
   */
  async forceRefresh(organizationId: string): Promise<string> {
    return this.#coalescedRefresh(organizationId, true);
  }

  #needsRefresh(installation: Installation, now: number): boolean {
    return (
      installation.expiresAt !== null &&
      installation.expiresAt - now <= TOKEN_REFRESH_SKEW_MS
    );
  }

  async #coalescedRefresh(organizationId: string, force: boolean): Promise<string> {
    const inFlight = this.#refreshInFlight.get(organizationId);
    if (inFlight !== undefined) {
      return inFlight;
    }

    const refreshPromise = this.#refreshAndPersist(organizationId, force).finally(() => {
      this.#refreshInFlight.delete(organizationId);
    });
    this.#refreshInFlight.set(organizationId, refreshPromise);
    return refreshPromise;
  }

  /**
   * Single-flight refresh: re-read the row so a waiter that raced in with a
   * stale snapshot does not replay an already-rotated refresh_token.
   */
  async #refreshAndPersist(organizationId: string, force: boolean): Promise<string> {
    const now = this.#now();
    const current = await this.#installations.get(organizationId);
    if (current === null) {
      throw new LinearTokenError(
        `No Linear installation for organization ${organizationId}. Re-run /oauth/authorize.`,
      );
    }

    if (!force && !this.#needsRefresh(current, now)) {
      return current.accessToken;
    }

    if (current.refreshToken === null) {
      throw new LinearTokenError(
        "Linear access token is expired and no refresh_token is stored. Re-run /oauth/authorize.",
      );
    }

    try {
      const bundle = await refreshAccessToken({
        clientId: this.#clientId,
        clientSecret: this.#clientSecret,
        refreshToken: current.refreshToken,
        ...(this.#tokenUrl !== undefined ? { tokenUrl: this.#tokenUrl } : {}),
      });

      const identity: InstallationIdentity = {
        organizationId: current.organizationId,
        organizationName: current.organizationName,
        appUserId: current.appUserId,
        appUserName: current.appUserName,
      };

      const expiresAt = bundle.expiresIn === null ? null : now + bundle.expiresIn * 1_000;

      await this.#installations.save(
        identity,
        {
          accessToken: bundle.accessToken,
          refreshToken: bundle.refreshToken ?? current.refreshToken,
          tokenType: bundle.tokenType,
          scopes: bundle.scope.length > 0 ? bundle.scope : current.scopes,
          expiresAt,
        },
        now,
      );

      return bundle.accessToken;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown refresh failure";
      console.error(
        `[linear-token] refresh failed for org ${organizationId}: ${detail}. Re-run /oauth/authorize.`,
      );
      throw new LinearTokenError(
        `Linear token refresh failed. Re-run /oauth/authorize. (${detail})`,
      );
    }
  }
}
