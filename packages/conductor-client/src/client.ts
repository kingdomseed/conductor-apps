import { ConductorSchemaError } from "./errors.ts";
import {
  type ConductorOperationInput,
  type ConductorOperationOutput,
  conductorOperations,
} from "./operations.ts";
import type { SessionId } from "./schemas.ts";
import { type ConductorClientOptions, ConductorTransport } from "./transport.ts";

const MESSAGE_PAGE_LIMIT = 100;
const PAGINATION_SAFETY_CAP = 1_000;

type OperationInput<Id extends keyof typeof conductorOperations> =
  ConductorOperationInput<Id>;
type OperationOutput<Id extends keyof typeof conductorOperations> =
  ConductorOperationOutput<Id>;

export type ListAllMessagesInput = {
  readonly sessionId: SessionId;
  readonly limit?: number;
};

export class ConductorClient {
  readonly baseUrl: string;
  readonly identity: {
    readonly get: () => Promise<OperationOutput<"me.get">>;
  };
  readonly projects: {
    readonly list: (
      input?: OperationInput<"projects.list">,
    ) => Promise<OperationOutput<"projects.list">>;
    readonly get: (
      input: OperationInput<"project.get">,
    ) => Promise<OperationOutput<"project.get">>;
  };
  readonly workspaces: {
    readonly list: (
      input: OperationInput<"project.workspaces.list">,
    ) => Promise<OperationOutput<"project.workspaces.list">>;
    readonly create: (
      input: OperationInput<"workspace.create">,
    ) => Promise<OperationOutput<"workspace.create">>;
    readonly get: (
      input: OperationInput<"workspace.get">,
    ) => Promise<OperationOutput<"workspace.get">>;
    readonly rename: (
      input: OperationInput<"workspace.rename">,
    ) => Promise<OperationOutput<"workspace.rename">>;
    readonly archive: (
      input: OperationInput<"workspace.archive">,
    ) => Promise<OperationOutput<"workspace.archive">>;
    readonly status: (
      input: OperationInput<"workspace.status.get">,
    ) => Promise<OperationOutput<"workspace.status.get">>;
  };
  readonly sessions: {
    readonly list: (
      input: OperationInput<"workspace.sessions.list">,
    ) => Promise<OperationOutput<"workspace.sessions.list">>;
    readonly create: (
      input: OperationInput<"session.create">,
    ) => Promise<OperationOutput<"session.create">>;
    readonly get: (
      input: OperationInput<"session.get">,
    ) => Promise<OperationOutput<"session.get">>;
    readonly rename: (
      input: OperationInput<"session.rename">,
    ) => Promise<OperationOutput<"session.rename">>;
    readonly status: (
      input: OperationInput<"session.status.get">,
    ) => Promise<OperationOutput<"session.status.get">>;
    readonly cancel: (
      input: OperationInput<"session.cancel">,
    ) => Promise<OperationOutput<"session.cancel">>;
  };
  readonly messages: {
    readonly list: (
      input: OperationInput<"session.messages.list">,
    ) => Promise<OperationOutput<"session.messages.list">>;
    readonly listAll: (
      input: ListAllMessagesInput,
    ) => Promise<OperationOutput<"session.messages.list">["data"]>;
    readonly create: (
      input: OperationInput<"message.create">,
    ) => Promise<OperationOutput<"message.create">>;
    readonly get: (
      input: OperationInput<"message.get">,
    ) => Promise<OperationOutput<"message.get">>;
  };
  readonly transcripts: {
    readonly query: (
      input: OperationInput<"sql.query">,
    ) => Promise<OperationOutput<"sql.query">>;
  };

  readonly #transport: ConductorTransport;

  constructor(options: ConductorClientOptions) {
    this.#transport = new ConductorTransport(options);
    this.baseUrl = this.#transport.baseUrl;
    this.identity = {
      get: () => this.#transport.execute(conductorOperations["me.get"], {}),
    };
    this.projects = {
      list: (input = {}) =>
        this.#transport.execute(conductorOperations["projects.list"], input),
      get: (input) => this.#transport.execute(conductorOperations["project.get"], input),
    };
    this.workspaces = {
      list: (input) =>
        this.#transport.execute(conductorOperations["project.workspaces.list"], input),
      create: (input) =>
        this.#transport.execute(conductorOperations["workspace.create"], input),
      get: (input) =>
        this.#transport.execute(conductorOperations["workspace.get"], input),
      rename: (input) =>
        this.#transport.execute(conductorOperations["workspace.rename"], input),
      archive: (input) =>
        this.#transport.execute(conductorOperations["workspace.archive"], input),
      status: (input) =>
        this.#transport.execute(conductorOperations["workspace.status.get"], input),
    };
    this.sessions = {
      list: (input) =>
        this.#transport.execute(conductorOperations["workspace.sessions.list"], input),
      create: (input) =>
        this.#transport.execute(conductorOperations["session.create"], input),
      get: (input) => this.#transport.execute(conductorOperations["session.get"], input),
      rename: (input) =>
        this.#transport.execute(conductorOperations["session.rename"], input),
      status: (input) =>
        this.#transport.execute(conductorOperations["session.status.get"], input),
      cancel: (input) =>
        this.#transport.execute(conductorOperations["session.cancel"], input),
    };
    this.messages = {
      list: (input) =>
        this.#transport.execute(conductorOperations["session.messages.list"], input),
      listAll: (input) => this.#listAllMessages(input),
      create: (input) =>
        this.#transport.execute(conductorOperations["message.create"], input),
      get: (input) => this.#transport.execute(conductorOperations["message.get"], input),
    };
    this.transcripts = {
      query: (input) => this.#transport.execute(conductorOperations["sql.query"], input),
    };
  }

  async #listAllMessages(
    input: ListAllMessagesInput,
  ): Promise<OperationOutput<"session.messages.list">["data"]> {
    const messages: OperationOutput<"session.messages.list">["data"] = [];
    const limit = input.limit ?? MESSAGE_PAGE_LIMIT;
    let offset = 0;

    for (let pageIndex = 0; pageIndex < PAGINATION_SAFETY_CAP; pageIndex += 1) {
      const page = await this.messages.list({
        sessionId: input.sessionId,
        limit,
        offset,
      });
      messages.push(...page.data);
      if (!page.hasMore) {
        return messages;
      }
      if (page.data.length === 0) {
        throw new ConductorSchemaError("session.messages.list", [
          "data: received an empty page with hasMore=true",
        ]);
      }
      offset += page.data.length;
    }

    throw new ConductorSchemaError("session.messages.list", [
      `pagination: exceeded the ${PAGINATION_SAFETY_CAP}-page safety cap`,
    ]);
  }
}

export type { ConductorClientOptions };
