import type { ZodError, ZodType } from "zod";
import {
  type ConductorCancelSessionResult,
  type ConductorIdentity,
  type ConductorMessage,
  type ConductorSessionStatus,
  type ConductorTranscriptMessage,
  type ConductorWorkspace,
  type ConductorWorkspaceReference,
  type ConductorWorkspaceStatus,
  conductorCancelSessionResultSchema,
  conductorIdentitySchema,
  conductorMessageSchema,
  conductorSessionMessagesPageSchema,
  conductorSessionStatusSchema,
  conductorTranscriptMessageSchema,
  conductorWorkspaceReferenceSchema,
  conductorWorkspaceSchema,
  conductorWorkspaceStatusSchema,
} from "./schemas.ts";

const DEFAULT_BASE_URL = "https://api.conductor.build";
const MESSAGE_PAGE_LIMIT = 100;
const PAGINATION_SAFETY_CAP = 1_000;
const REQUEST_TIMEOUT_MS = 30_000;

function isAbortOrTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === "AbortError" || error.name === "TimeoutError";
}

export class ConductorApiError extends Error {
  readonly operation: string;
  readonly status: number | null;

  constructor(operation: string, status: number | null, detail?: string) {
    super(
      detail !== undefined
        ? `${operation}: ${detail}`
        : `${operation} failed with HTTP ${status}.`,
    );
    this.name = "ConductorApiError";
    this.operation = operation;
    this.status = status;
  }
}

export class ConductorSchemaError extends Error {
  readonly operation: string;

  constructor(operation: string, issueSummary: string) {
    super(`${operation} response failed schema validation: ${issueSummary}`);
    this.name = "ConductorSchemaError";
    this.operation = operation;
  }
}

export type ConductorClientOptions = {
  apiKey: string;
  baseUrl?: string;
  /** Override fetch timeout (ms). Defaults to 30_000. */
  requestTimeoutMs?: number;
};

export type CreateWorkspaceInput = {
  projectId: string;
  branch?: string;
};

export type CreateMessageInput = {
  sessionId: string;
  messageId: string;
  message: string;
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
    throw new ConductorSchemaError(operation, summarizeZodError(result.error));
  }
  return result.data;
}

export class ConductorClient {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #requestTimeoutMs: number;

  constructor(options: ConductorClientOptions) {
    this.#apiKey = options.apiKey;
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.#requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async getIdentity(): Promise<ConductorIdentity> {
    const operation = "Conductor identity read";
    const body = await this.#requestJson(operation, "/me");
    return parseWithSchema(operation, conductorIdentitySchema, body);
  }

  async createWorkspace(input: CreateWorkspaceInput): Promise<ConductorWorkspace> {
    const operation = "Conductor workspace creation";
    const payload: { projectId: string; branch?: string } = {
      projectId: input.projectId,
    };
    if (input.branch !== undefined) {
      payload.branch = input.branch;
    }

    const body = await this.#requestJson(operation, "/v0/workspaces", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return parseWithSchema(operation, conductorWorkspaceSchema, body);
  }

  async getWorkspace(workspaceId: string): Promise<ConductorWorkspaceReference> {
    const operation = "Conductor workspace read";
    const body = await this.#requestJson(
      operation,
      `/v0/workspaces/${encodeURIComponent(workspaceId)}`,
    );
    const parsed = parseWithSchema(operation, conductorWorkspaceReferenceSchema, body);
    return {
      workspaceId: parsed.id,
      name: parsed.name,
      deepLink: parsed.deepLink,
    };
  }

  async renameWorkspace(
    workspaceId: string,
    name: string,
  ): Promise<ConductorWorkspaceReference> {
    const operation = "Conductor workspace rename";
    const body = await this.#requestJson(
      operation,
      `/v0/workspaces/${encodeURIComponent(workspaceId)}/rename`,
      {
        method: "POST",
        body: JSON.stringify({ name }),
      },
    );
    const parsed = parseWithSchema(operation, conductorWorkspaceReferenceSchema, body);
    return {
      workspaceId: parsed.id,
      name: parsed.name,
      deepLink: parsed.deepLink,
    };
  }

  async getWorkspaceStatus(workspaceId: string): Promise<ConductorWorkspaceStatus> {
    const operation = "Conductor workspace status read";
    const body = await this.#requestJson(
      operation,
      `/v0/workspaces/${encodeURIComponent(workspaceId)}/status`,
    );
    return parseWithSchema(operation, conductorWorkspaceStatusSchema, body);
  }

  async createMessage(input: CreateMessageInput): Promise<ConductorMessage> {
    const operation = "Conductor message creation";
    const body = await this.#requestJson(
      operation,
      `/v0/sessions/${encodeURIComponent(input.sessionId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify({
          messageId: input.messageId,
          message: input.message,
        }),
      },
    );
    return parseWithSchema(operation, conductorMessageSchema, body);
  }

  async getMessage(messageId: string): Promise<ConductorTranscriptMessage> {
    const operation = "Conductor message read";
    const body = await this.#requestJson(
      operation,
      `/v0/messages/${encodeURIComponent(messageId)}`,
    );
    return parseWithSchema(operation, conductorTranscriptMessageSchema, body);
  }

  async cancelSession(sessionId: string): Promise<ConductorCancelSessionResult> {
    const operation = "Conductor session cancellation";
    const body = await this.#requestJson(
      operation,
      `/v0/sessions/${encodeURIComponent(sessionId)}/cancel`,
      { method: "POST" },
    );
    return parseWithSchema(operation, conductorCancelSessionResultSchema, body);
  }

  async getSessionStatus(sessionId: string): Promise<ConductorSessionStatus> {
    const operation = "Conductor session status read";
    const body = await this.#requestJson(
      operation,
      `/v0/sessions/${encodeURIComponent(sessionId)}/status`,
    );
    return parseWithSchema(operation, conductorSessionStatusSchema, body);
  }

  async listSessionMessages(sessionId: string): Promise<ConductorTranscriptMessage[]> {
    const operation = "Conductor session transcript read";
    const messages: ConductorTranscriptMessage[] = [];
    let offset = 0;

    for (let page = 0; page < PAGINATION_SAFETY_CAP; page += 1) {
      const body = await this.#requestJson(
        operation,
        `/v0/sessions/${encodeURIComponent(sessionId)}/messages?limit=${MESSAGE_PAGE_LIMIT}&offset=${offset}`,
      );
      const parsed = parseWithSchema(operation, conductorSessionMessagesPageSchema, body);
      messages.push(...parsed.data);

      if (!parsed.hasMore) {
        return messages;
      }
      if (parsed.data.length === 0) {
        throw new ConductorSchemaError(
          operation,
          "empty non-terminal page (hasMore=true with zero items)",
        );
      }
      offset += parsed.data.length;
    }

    throw new ConductorSchemaError(
      operation,
      `exceeded pagination safety limit of ${PAGINATION_SAFETY_CAP} pages`,
    );
  }

  async #requestJson(
    operation: string,
    path: string,
    init?: RequestInit,
  ): Promise<unknown> {
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${this.#apiKey}`);
    headers.set("Accept", "application/json");
    if (init?.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    let response: Response;
    try {
      response = await fetch(`${this.#baseUrl}${path}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.#requestTimeoutMs),
      });
    } catch (error) {
      if (isAbortOrTimeoutError(error)) {
        throw new ConductorApiError(
          operation,
          null,
          `request timed out after ${this.#requestTimeoutMs}ms`,
        );
      }
      throw error;
    }

    if (!response.ok) {
      throw new ConductorApiError(operation, response.status);
    }

    return response.json();
  }
}
