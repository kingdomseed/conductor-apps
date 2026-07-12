import type { z } from "zod";
import { ConductorInputError } from "./errors.ts";
import {
  archiveWorkspaceInputSchema,
  cancelSessionInputSchema,
  createMessageInputSchema,
  createSessionInputSchema,
  createWorkspaceInputSchema,
  emptyInputSchema,
  getMessageInputSchema,
  getProjectInputSchema,
  getSessionInputSchema,
  getSessionStatusInputSchema,
  getWorkspaceInputSchema,
  getWorkspaceStatusInputSchema,
  listMessagesInputSchema,
  listProjectsInputSchema,
  listProjectWorkspacesInputSchema,
  listWorkspaceSessionsInputSchema,
  pathSegment,
  queryTranscriptsInputSchema,
  renameSessionInputSchema,
  renameWorkspaceInputSchema,
  withQuery,
  workspaceCreationBody,
} from "./operation-inputs.ts";
import {
  conductorArchivedWorkspaceSchema,
  conductorCanceledSessionSchema,
  conductorCreatedWorkspaceSchema,
  conductorIdentitySchema,
  conductorMessageReceiptSchema,
  conductorProjectSchema,
  conductorProjectsPageSchema,
  conductorSessionMessagesPageSchema,
  conductorSessionSchema,
  conductorSessionStatusSchema,
  conductorSessionsPageSchema,
  conductorTranscriptMessageSchema,
  conductorTranscriptQueryResultSchema,
  conductorWorkspaceSchema,
  conductorWorkspaceStatusSchema,
  conductorWorkspacesPageSchema,
} from "./schemas.ts";

export type ConductorOperationId =
  | "projects.list"
  | "project.get"
  | "project.workspaces.list"
  | "workspace.create"
  | "workspace.get"
  | "workspace.rename"
  | "workspace.archive"
  | "workspace.sessions.list"
  | "session.create"
  | "session.get"
  | "session.rename"
  | "session.messages.list"
  | "message.create"
  | "message.get"
  | "workspace.status.get"
  | "session.status.get"
  | "session.cancel"
  | "sql.query"
  | "me.get";

export const conductorOperationIds = [
  "projects.list",
  "project.get",
  "project.workspaces.list",
  "workspace.create",
  "workspace.get",
  "workspace.rename",
  "workspace.archive",
  "workspace.sessions.list",
  "session.create",
  "session.get",
  "session.rename",
  "session.messages.list",
  "message.create",
  "message.get",
  "workspace.status.get",
  "session.status.get",
  "session.cancel",
  "sql.query",
  "me.get",
] satisfies readonly ConductorOperationId[];
export type ConductorHttpMethod = "GET" | "POST";
export type ConductorEffect = "read" | "write" | "destructive";
export type ConductorRetrySafety = "safe" | "idempotent" | "unsafe";

export type ConductorPreparedRequest = {
  readonly operationId: ConductorOperationId;
  readonly method: ConductorHttpMethod;
  readonly path: string;
  readonly effect: ConductorEffect;
  readonly retrySafety: ConductorRetrySafety;
  readonly body?: unknown;
};

type BuiltRequest = {
  readonly path: string;
  readonly body?: unknown;
};

type OperationDefinitionOptions<
  Id extends ConductorOperationId,
  InputSchema extends z.ZodType,
  ResponseSchema extends z.ZodType,
> = {
  readonly operationId: Id;
  readonly summary: string;
  readonly method: ConductorHttpMethod;
  readonly pathTemplate: string;
  readonly effect: ConductorEffect;
  readonly retrySafety: ConductorRetrySafety;
  readonly inputSchema: InputSchema;
  readonly responseSchema: ResponseSchema;
  readonly buildRequest: (input: z.output<InputSchema>) => BuiltRequest;
};

function defineOperation<
  const Id extends ConductorOperationId,
  InputSchema extends z.ZodType,
  ResponseSchema extends z.ZodType,
>(definition: OperationDefinitionOptions<Id, InputSchema, ResponseSchema>) {
  return {
    operationId: definition.operationId,
    summary: definition.summary,
    method: definition.method,
    pathTemplate: definition.pathTemplate,
    effect: definition.effect,
    retrySafety: definition.retrySafety,
    inputSchema: definition.inputSchema,
    responseSchema: definition.responseSchema,
    prepare(input: unknown): ConductorPreparedRequest {
      const parsed = definition.inputSchema.safeParse(input);
      if (!parsed.success) {
        throw ConductorInputError.fromZod(definition.operationId, parsed.error);
      }
      const request = definition.buildRequest(parsed.data);
      return {
        operationId: definition.operationId,
        method: definition.method,
        path: request.path,
        effect: definition.effect,
        retrySafety: definition.retrySafety,
        ...(request.body !== undefined ? { body: request.body } : {}),
      };
    },
  };
}

export const conductorOperations = {
  "projects.list": defineOperation({
    operationId: "projects.list",
    summary: "List projects.",
    method: "GET",
    pathTemplate: "/v0/projects",
    effect: "read",
    retrySafety: "safe",
    inputSchema: listProjectsInputSchema,
    responseSchema: conductorProjectsPageSchema,
    buildRequest: (input) => ({
      path: withQuery("/v0/projects", [
        ["limit", input.limit],
        ["offset", input.offset],
      ]),
    }),
  }),
  "project.get": defineOperation({
    operationId: "project.get",
    summary: "Get a project.",
    method: "GET",
    pathTemplate: "/v0/projects/{projectId}",
    effect: "read",
    retrySafety: "safe",
    inputSchema: getProjectInputSchema,
    responseSchema: conductorProjectSchema,
    buildRequest: (input) => ({
      path: `/v0/projects/${pathSegment(input.projectId)}`,
    }),
  }),
  "project.workspaces.list": defineOperation({
    operationId: "project.workspaces.list",
    summary: "List project workspaces.",
    method: "GET",
    pathTemplate: "/v0/projects/{projectId}/workspaces",
    effect: "read",
    retrySafety: "safe",
    inputSchema: listProjectWorkspacesInputSchema,
    responseSchema: conductorWorkspacesPageSchema,
    buildRequest: (input) => ({
      path: withQuery(`/v0/projects/${pathSegment(input.projectId)}/workspaces`, [
        ["limit", input.limit],
        ["offset", input.offset],
        ["channel", input.channel],
      ]),
    }),
  }),
  "workspace.create": defineOperation({
    operationId: "workspace.create",
    summary: "Create a workspace.",
    method: "POST",
    pathTemplate: "/v0/workspaces",
    effect: "write",
    retrySafety: "unsafe",
    inputSchema: createWorkspaceInputSchema,
    responseSchema: conductorCreatedWorkspaceSchema,
    buildRequest: (input) => ({
      path: withQuery("/v0/workspaces", [["channel", input.channel]]),
      body: workspaceCreationBody(input),
    }),
  }),
  "workspace.get": defineOperation({
    operationId: "workspace.get",
    summary: "Get a workspace.",
    method: "GET",
    pathTemplate: "/v0/workspaces/{workspaceId}",
    effect: "read",
    retrySafety: "safe",
    inputSchema: getWorkspaceInputSchema,
    responseSchema: conductorWorkspaceSchema,
    buildRequest: (input) => ({
      path: withQuery(`/v0/workspaces/${pathSegment(input.workspaceId)}`, [
        ["channel", input.channel],
      ]),
    }),
  }),
  "workspace.rename": defineOperation({
    operationId: "workspace.rename",
    summary: "Rename a workspace.",
    method: "POST",
    pathTemplate: "/v0/workspaces/{workspaceId}/rename",
    effect: "write",
    retrySafety: "unsafe",
    inputSchema: renameWorkspaceInputSchema,
    responseSchema: conductorWorkspaceSchema,
    buildRequest: (input) => ({
      path: withQuery(`/v0/workspaces/${pathSegment(input.workspaceId)}/rename`, [
        ["channel", input.channel],
      ]),
      body: { name: input.name },
    }),
  }),
  "workspace.archive": defineOperation({
    operationId: "workspace.archive",
    summary: "Archive a workspace.",
    method: "POST",
    pathTemplate: "/v0/workspaces/{workspaceId}/archive",
    effect: "destructive",
    retrySafety: "unsafe",
    inputSchema: archiveWorkspaceInputSchema,
    responseSchema: conductorArchivedWorkspaceSchema,
    buildRequest: (input) => ({
      path: `/v0/workspaces/${pathSegment(input.workspaceId)}/archive`,
    }),
  }),
  "workspace.sessions.list": defineOperation({
    operationId: "workspace.sessions.list",
    summary: "List workspace sessions.",
    method: "GET",
    pathTemplate: "/v0/workspaces/{workspaceId}/sessions",
    effect: "read",
    retrySafety: "safe",
    inputSchema: listWorkspaceSessionsInputSchema,
    responseSchema: conductorSessionsPageSchema,
    buildRequest: (input) => ({
      path: withQuery(`/v0/workspaces/${pathSegment(input.workspaceId)}/sessions`, [
        ["limit", input.limit],
        ["offset", input.offset],
        ["channel", input.channel],
      ]),
    }),
  }),
  "session.create": defineOperation({
    operationId: "session.create",
    summary: "Create a session.",
    method: "POST",
    pathTemplate: "/v0/sessions",
    effect: "write",
    retrySafety: "unsafe",
    inputSchema: createSessionInputSchema,
    responseSchema: conductorSessionSchema,
    buildRequest: (input) => ({
      path: withQuery("/v0/sessions", [["channel", input.channel]]),
      body: {
        workspaceId: input.workspaceId,
        agent: input.agent,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
      },
    }),
  }),
  "session.get": defineOperation({
    operationId: "session.get",
    summary: "Get a session.",
    method: "GET",
    pathTemplate: "/v0/sessions/{sessionId}",
    effect: "read",
    retrySafety: "safe",
    inputSchema: getSessionInputSchema,
    responseSchema: conductorSessionSchema,
    buildRequest: (input) => ({
      path: withQuery(`/v0/sessions/${pathSegment(input.sessionId)}`, [
        ["channel", input.channel],
      ]),
    }),
  }),
  "session.rename": defineOperation({
    operationId: "session.rename",
    summary: "Rename a session.",
    method: "POST",
    pathTemplate: "/v0/sessions/{sessionId}/rename",
    effect: "write",
    retrySafety: "unsafe",
    inputSchema: renameSessionInputSchema,
    responseSchema: conductorSessionSchema,
    buildRequest: (input) => ({
      path: withQuery(`/v0/sessions/${pathSegment(input.sessionId)}/rename`, [
        ["channel", input.channel],
      ]),
      body: { name: input.name },
    }),
  }),
  "session.messages.list": defineOperation({
    operationId: "session.messages.list",
    summary: "List session messages.",
    method: "GET",
    pathTemplate: "/v0/sessions/{sessionId}/messages",
    effect: "read",
    retrySafety: "safe",
    inputSchema: listMessagesInputSchema,
    responseSchema: conductorSessionMessagesPageSchema,
    buildRequest: (input) => ({
      path: withQuery(`/v0/sessions/${pathSegment(input.sessionId)}/messages`, [
        ["limit", input.limit],
        ["offset", input.offset],
        ["after", input.after],
      ]),
    }),
  }),
  "message.create": defineOperation({
    operationId: "message.create",
    summary: "Create a message.",
    method: "POST",
    pathTemplate: "/v0/sessions/{sessionId}/messages",
    effect: "write",
    retrySafety: "unsafe",
    inputSchema: createMessageInputSchema,
    responseSchema: conductorMessageReceiptSchema,
    buildRequest: (input) => ({
      path: `/v0/sessions/${pathSegment(input.sessionId)}/messages`,
      body: {
        message: input.message,
        ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
      },
    }),
  }),
  "message.get": defineOperation({
    operationId: "message.get",
    summary: "Get a message.",
    method: "GET",
    pathTemplate: "/v0/messages/{messageId}",
    effect: "read",
    retrySafety: "safe",
    inputSchema: getMessageInputSchema,
    responseSchema: conductorTranscriptMessageSchema,
    buildRequest: (input) => ({
      path: `/v0/messages/${pathSegment(input.messageId)}`,
    }),
  }),
  "workspace.status.get": defineOperation({
    operationId: "workspace.status.get",
    summary: "Get workspace status.",
    method: "GET",
    pathTemplate: "/v0/workspaces/{workspaceId}/status",
    effect: "read",
    retrySafety: "safe",
    inputSchema: getWorkspaceStatusInputSchema,
    responseSchema: conductorWorkspaceStatusSchema,
    buildRequest: (input) => ({
      path: `/v0/workspaces/${pathSegment(input.workspaceId)}/status`,
    }),
  }),
  "session.status.get": defineOperation({
    operationId: "session.status.get",
    summary: "Get session status.",
    method: "GET",
    pathTemplate: "/v0/sessions/{sessionId}/status",
    effect: "read",
    retrySafety: "safe",
    inputSchema: getSessionStatusInputSchema,
    responseSchema: conductorSessionStatusSchema,
    buildRequest: (input) => ({
      path: `/v0/sessions/${pathSegment(input.sessionId)}/status`,
    }),
  }),
  "session.cancel": defineOperation({
    operationId: "session.cancel",
    summary: "Cancel a running session.",
    method: "POST",
    pathTemplate: "/v0/sessions/{sessionId}/cancel",
    effect: "destructive",
    retrySafety: "idempotent",
    inputSchema: cancelSessionInputSchema,
    responseSchema: conductorCanceledSessionSchema,
    buildRequest: (input) => ({
      path: `/v0/sessions/${pathSegment(input.sessionId)}/cancel`,
    }),
  }),
  "sql.query": defineOperation({
    operationId: "sql.query",
    summary: "Run a read-only SQL query over session transcripts.",
    method: "POST",
    pathTemplate: "/v0/sql",
    effect: "read",
    retrySafety: "safe",
    inputSchema: queryTranscriptsInputSchema,
    responseSchema: conductorTranscriptQueryResultSchema,
    buildRequest: (input) => ({ path: "/v0/sql", body: { query: input.query } }),
  }),
  "me.get": defineOperation({
    operationId: "me.get",
    summary: "Get authenticated identity.",
    method: "GET",
    pathTemplate: "/me",
    effect: "read",
    retrySafety: "safe",
    inputSchema: emptyInputSchema,
    responseSchema: conductorIdentitySchema,
    buildRequest: () => ({ path: "/me" }),
  }),
} satisfies Record<ConductorOperationId, unknown>;

export type ConductorOperationInput<Id extends ConductorOperationId> = z.input<
  (typeof conductorOperations)[Id]["inputSchema"]
>;

export type ConductorOperationOutput<Id extends ConductorOperationId> = z.output<
  (typeof conductorOperations)[Id]["responseSchema"]
>;

export function prepareConductorRequest<Id extends ConductorOperationId>(
  operationId: Id,
  input: ConductorOperationInput<Id>,
): ConductorPreparedRequest {
  return conductorOperations[operationId].prepare(input);
}

export type CreateWorkspaceInput = z.input<typeof createWorkspaceInputSchema>;
export type CreateSessionInput = z.input<typeof createSessionInputSchema>;
export type CreateMessageInput = z.input<typeof createMessageInputSchema>;
export type QueryTranscriptsInput = z.input<typeof queryTranscriptsInputSchema>;

export {
  createMessageInputSchema,
  createSessionInputSchema,
  createWorkspaceInputSchema,
  queryTranscriptsInputSchema,
} from "./operation-inputs.ts";
