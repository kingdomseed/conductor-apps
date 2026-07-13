import { z } from "zod";
import {
  conductorAgentSchema,
  conductorChannelSchema,
  conductorModelSchema,
  messageIdSchema,
  projectIdSchema,
  sessionIdSchema,
  workspaceIdSchema,
} from "./schemas.ts";

export const emptyInputSchema = z.object({}).strict();
const paginationFields = {
  limit: z.number().int().positive().optional(),
  offset: z.number().int().nonnegative().optional(),
};

export const listProjectsInputSchema = z.object(paginationFields).strict();
export const getProjectInputSchema = z.object({ projectId: projectIdSchema }).strict();
export const listProjectWorkspacesInputSchema = z
  .object({
    projectId: projectIdSchema,
    ...paginationFields,
    channel: conductorChannelSchema.optional(),
  })
  .strict();

const workspaceInputCommon = {
  branch: z.string().optional(),
  name: z.string().min(1).optional(),
  sessionName: z.string().min(1).optional(),
  agent: conductorAgentSchema.optional(),
  model: conductorModelSchema.optional(),
  env: z.record(z.string(), z.string()).optional(),
  channel: conductorChannelSchema.optional(),
};

export const createWorkspaceInputSchema = z.union([
  z
    .object({
      projectId: projectIdSchema,
      repositoryUrl: z.never().optional(),
      ...workspaceInputCommon,
    })
    .strict(),
  z
    .object({
      projectId: z.never().optional(),
      repositoryUrl: z.url(),
      ...workspaceInputCommon,
    })
    .strict(),
]);

export const getWorkspaceInputSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    channel: conductorChannelSchema.optional(),
  })
  .strict();
export const renameWorkspaceInputSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    name: z.string().min(1),
    channel: conductorChannelSchema.optional(),
  })
  .strict();
export const archiveWorkspaceInputSchema = z
  .object({ workspaceId: workspaceIdSchema })
  .strict();
export const listWorkspaceSessionsInputSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    ...paginationFields,
    channel: conductorChannelSchema.optional(),
  })
  .strict();
export const createSessionInputSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    sessionId: sessionIdSchema.optional(),
    name: z.string().optional(),
    agent: conductorAgentSchema,
    model: conductorModelSchema.optional(),
    channel: conductorChannelSchema.optional(),
  })
  .strict();
export const getSessionInputSchema = z
  .object({
    sessionId: sessionIdSchema,
    channel: conductorChannelSchema.optional(),
  })
  .strict();
export const renameSessionInputSchema = z
  .object({
    sessionId: sessionIdSchema,
    name: z.string().min(1),
    channel: conductorChannelSchema.optional(),
  })
  .strict();
export const listMessagesInputSchema = z
  .object({
    sessionId: sessionIdSchema,
    ...paginationFields,
    after: messageIdSchema.optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.after !== undefined && input.offset !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "after cannot be combined with offset",
        path: ["after"],
      });
    }
  });
export const createMessageInputSchema = z
  .object({
    sessionId: sessionIdSchema,
    messageId: messageIdSchema.optional(),
    message: z.string().min(1),
  })
  .strict();
export const getMessageInputSchema = z.object({ messageId: messageIdSchema }).strict();
export const getWorkspaceStatusInputSchema = z
  .object({ workspaceId: workspaceIdSchema })
  .strict();
export const getSessionStatusInputSchema = z
  .object({ sessionId: sessionIdSchema })
  .strict();
export const cancelSessionInputSchema = z.object({ sessionId: sessionIdSchema }).strict();
export const queryTranscriptsInputSchema = z
  .object({ query: z.string().min(1).max(10_000) })
  .strict();

export function pathSegment(value: string): string {
  return encodeURIComponent(value);
}

export function withQuery(
  path: string,
  entries: ReadonlyArray<readonly [string, string | number | undefined]>,
): string {
  const query = new URLSearchParams();
  for (const [name, value] of entries) {
    if (value !== undefined) {
      query.set(name, String(value));
    }
  }
  const rendered = query.toString();
  return rendered === "" ? path : `${path}?${rendered}`;
}

export function workspaceCreationBody(
  input: z.output<typeof createWorkspaceInputSchema>,
) {
  const shared = {
    ...(input.branch !== undefined ? { branch: input.branch } : {}),
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.sessionName !== undefined ? { sessionName: input.sessionName } : {}),
    ...(input.agent !== undefined ? { agent: input.agent } : {}),
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.env !== undefined ? { env: input.env } : {}),
  };
  if (input.projectId !== undefined) {
    return { projectId: input.projectId, ...shared };
  }
  return { repositoryUrl: input.repositoryUrl, ...shared };
}
