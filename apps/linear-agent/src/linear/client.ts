import { type ZodError, type ZodType, z } from "zod";
import {
  type LinearAgentSession,
  type LinearExternalLink,
  type LinearRepositorySuggestion,
  type LinearViewerIdentity,
  linearAgentActivityCreateResultSchema,
  linearAgentSessionLinksSchema,
  linearAgentSessionSchema,
  linearGraphqlResponseSchema,
  linearRepositorySuggestionsSchema,
  linearViewerIdentitySchema,
} from "./schemas.ts";

const agentSessionDataSchema = z.object({
  agentSession: linearAgentSessionSchema.nullable(),
});

const agentSessionLinksDataSchema = z.object({
  agentSession: linearAgentSessionLinksSchema,
});

/** Accept boolean so success=false can throw a specific LinearApiError. */
const agentSessionUpdateDataSchema = z.object({
  agentSessionUpdate: z.object({
    success: z.boolean(),
  }),
});

const agentActivityCreateDataSchema = z.object({
  agentActivityCreate: linearAgentActivityCreateResultSchema,
});

const DEFAULT_GRAPHQL_URL = "https://api.linear.app/graphql";
const GRAPHQL_REQUEST_TIMEOUT_MS = 30_000;

function isAbortOrTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === "AbortError" || error.name === "TimeoutError";
}

export class LinearApiError extends Error {
  readonly operation: string;
  readonly status: number | null;

  constructor(operation: string, message: string, status: number | null = null) {
    super(`${operation}: ${message}`);
    this.name = "LinearApiError";
    this.operation = operation;
    this.status = status;
  }
}

export type LinearClientOptions = {
  accessToken: string;
  graphqlUrl?: string;
};

export type CreateActivityInput = {
  activityId: string;
  agentSessionId: string;
  body: string;
};

export type AttachExternalUrlInput = {
  agentSessionId: string;
  label: string;
  url: string;
};

export type CandidateRepositoryInput = {
  hostname: string;
  repositoryFullName: string;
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
    throw new LinearApiError(
      operation,
      `schema validation failed: ${summarizeZodError(result.error)}`,
    );
  }
  return result.data;
}

export class LinearClient {
  readonly #accessToken: string;
  readonly #graphqlUrl: string;

  constructor(options: LinearClientOptions) {
    this.#accessToken = options.accessToken;
    this.#graphqlUrl = options.graphqlUrl ?? DEFAULT_GRAPHQL_URL;
  }

  async fetchViewerIdentity(): Promise<LinearViewerIdentity> {
    const operation = "Linear viewer identity";
    const data = await this.#graphql(operation, {
      query: `
        query ConductorAppsViewer {
          viewer {
            id
            name
            organization {
              id
              name
            }
          }
        }
      `,
    });
    const parsed = parseWithSchema(operation, linearViewerIdentitySchema, data);
    return {
      appUserId: parsed.viewer.id,
      appUserName: parsed.viewer.name,
      organizationId: parsed.viewer.organization.id,
      organizationName: parsed.viewer.organization.name,
    };
  }

  async readAgentSession(agentSessionId: string): Promise<LinearAgentSession | null> {
    const operation = "Linear agent session read";
    const data = await this.#graphql(operation, {
      query: `
        query ConductorAppsAgentSession($id: String!) {
          agentSession(id: $id) {
            id
            status
            dismissedAt
            archivedAt
            endedAt
            appUser {
              id
            }
          }
        }
      `,
      variables: { id: agentSessionId },
    });

    const wrapped = parseWithSchema(operation, agentSessionDataSchema, data);
    if (wrapped.agentSession === null) {
      return null;
    }

    const parsed = wrapped.agentSession;
    if (parsed.id !== agentSessionId) {
      throw new LinearApiError(
        operation,
        "returned a different agent session id than requested",
      );
    }

    return {
      id: parsed.id,
      status: parsed.status,
      appUserId: parsed.appUser.id,
      dismissedAt: parsed.dismissedAt,
      archivedAt: parsed.archivedAt,
      endedAt: parsed.endedAt,
    };
  }

  async readAgentSessionExternalLinks(
    agentSessionId: string,
  ): Promise<LinearExternalLink[]> {
    const operation = "Linear agent session links read";
    const data = await this.#graphql(operation, {
      query: `
        query ConductorAppsAgentSessionLinks($id: String!) {
          agentSession(id: $id) {
            id
            externalLinks {
              label
              url
            }
          }
        }
      `,
      variables: { id: agentSessionId },
    });

    const wrapped = parseWithSchema(operation, agentSessionLinksDataSchema, data);
    const parsed = wrapped.agentSession;
    if (parsed.id !== agentSessionId) {
      throw new LinearApiError(
        operation,
        "returned a different agent session id than requested",
      );
    }
    return parsed.externalLinks;
  }

  async suggestRepositories(input: {
    issueId: string;
    agentSessionId: string;
    candidateRepositories: CandidateRepositoryInput[];
  }): Promise<LinearRepositorySuggestion[]> {
    const operation = "Linear issue repository suggestions";
    const data = await this.#graphql(operation, {
      query: `
        query ConductorAppsIssueRepositorySuggestions(
          $issueId: String!
          $agentSessionId: String!
          $candidateRepositories: [CandidateRepository!]!
        ) {
          issueRepositorySuggestions(
            issueId: $issueId
            agentSessionId: $agentSessionId
            candidateRepositories: $candidateRepositories
          ) {
            suggestions {
              repositoryFullName
              hostname
              confidence
            }
          }
        }
      `,
      variables: input,
    });

    return parseWithSchema(operation, linearRepositorySuggestionsSchema, data)
      .issueRepositorySuggestions.suggestions;
  }

  async attachExternalUrl(input: AttachExternalUrlInput): Promise<void> {
    const operation = "Linear agent session external URL attach";
    const data = await this.#graphql(operation, {
      query: `
        mutation ConductorAppsAgentSessionLink(
          $id: String!
          $input: AgentSessionUpdateInput!
        ) {
          agentSessionUpdate(id: $id, input: $input) {
            success
          }
        }
      `,
      variables: {
        id: input.agentSessionId,
        input: {
          addedExternalUrls: [{ label: input.label, url: input.url }],
        },
      },
    });

    const wrapped = parseWithSchema(operation, agentSessionUpdateDataSchema, data);
    if (!wrapped.agentSessionUpdate.success) {
      throw new LinearApiError(operation, "agentSessionUpdate returned success=false");
    }
  }

  async createThoughtActivity(input: CreateActivityInput): Promise<string> {
    return this.#createActivity(input, "thought");
  }

  async createResponseActivity(input: CreateActivityInput): Promise<string> {
    return this.#createActivity(input, "response");
  }

  async createErrorActivity(input: CreateActivityInput): Promise<string> {
    return this.#createActivity(input, "error");
  }

  async #createActivity(
    input: CreateActivityInput,
    type: "thought" | "response" | "error",
  ): Promise<string> {
    const operation = `Linear agent ${type} activity create`;
    const data = await this.#graphql(operation, {
      query: `
        mutation ConductorAppsAgentActivity($input: AgentActivityCreateInput!) {
          agentActivityCreate(input: $input) {
            success
            agentActivity {
              id
            }
          }
        }
      `,
      variables: {
        input: {
          id: input.activityId,
          agentSessionId: input.agentSessionId,
          content: {
            type,
            body: input.body,
          },
        },
      },
    });

    const wrapped = parseWithSchema(operation, agentActivityCreateDataSchema, data);
    const parsed = wrapped.agentActivityCreate;
    if (parsed.agentActivity.id !== input.activityId) {
      throw new LinearApiError(
        operation,
        "returned a different agent activity id than preallocated",
      );
    }
    return parsed.agentActivity.id;
  }

  async #graphql(
    operation: string,
    body: { query: string; variables?: Record<string, unknown> },
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(this.#graphqlUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.#accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(GRAPHQL_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (isAbortOrTimeoutError(error)) {
        throw new LinearApiError(
          operation,
          `request timed out after ${GRAPHQL_REQUEST_TIMEOUT_MS}ms`,
        );
      }
      throw error;
    }

    if (!response.ok) {
      throw new LinearApiError(operation, `HTTP ${response.status}`, response.status);
    }

    const envelope = parseWithSchema(
      operation,
      linearGraphqlResponseSchema,
      await response.json(),
    );

    if (envelope.errors !== undefined && envelope.errors.length > 0) {
      const messages = envelope.errors.map((error) => error.message).join("; ");
      throw new LinearApiError(operation, `GraphQL errors: ${messages}`);
    }

    if (envelope.data === undefined) {
      throw new LinearApiError(operation, "response omitted data");
    }

    return envelope.data;
  }
}
