import { z } from "zod";

const nonEmptyStringSchema = z.string().min(1);
const nullableOptionalStringSchema = z.string().nullable().optional();

export const projectIdSchema = nonEmptyStringSchema.brand<"ProjectId">();
export const workspaceIdSchema = nonEmptyStringSchema.brand<"WorkspaceId">();
export const sessionIdSchema = nonEmptyStringSchema.brand<"SessionId">();
export const messageIdSchema = nonEmptyStringSchema.brand<"MessageId">();

export type ProjectId = z.infer<typeof projectIdSchema>;
export type WorkspaceId = z.infer<typeof workspaceIdSchema>;
export type SessionId = z.infer<typeof sessionIdSchema>;
export type MessageId = z.infer<typeof messageIdSchema>;

export const conductorAgentSchema = z.enum(["claude", "codex", "cursor", "acp"]);
export const conductorChannelSchema = z.enum([
  "prod",
  "alpha",
  "alpha-chromium",
  "beta",
  "patch",
  "dev",
]);
export const conductorModelSchema = nonEmptyStringSchema;

export type ConductorAgent = z.infer<typeof conductorAgentSchema>;
export type ConductorChannel = z.infer<typeof conductorChannelSchema>;
export type ConductorModel = z.infer<typeof conductorModelSchema>;

export const conductorAuthMethodSchema = z.enum([
  "api-key",
  "access-jwt",
  "legacy-api-token",
]);

export const conductorIdentitySchema = z
  .object({
    userId: nonEmptyStringSchema,
    email: nullableOptionalStringSchema,
    organizationId: nullableOptionalStringSchema,
    workspaceId: workspaceIdSchema.nullable().optional(),
    authMethod: conductorAuthMethodSchema,
    apiKey: z.object({ id: nonEmptyStringSchema }).passthrough().nullable().optional(),
  })
  .passthrough();

export const conductorProjectSchema = z
  .object({
    id: projectIdSchema,
    name: nonEmptyStringSchema,
    gitRemote: nonEmptyStringSchema,
  })
  .passthrough();

export const conductorWorkspaceSchema = z
  .object({
    id: workspaceIdSchema,
    name: nullableOptionalStringSchema,
    createdAt: nonEmptyStringSchema,
    deepLink: nonEmptyStringSchema,
    creatorId: nullableOptionalStringSchema,
    lastActivityAt: nullableOptionalStringSchema,
  })
  .passthrough();

export const conductorCreatedWorkspaceSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    sessionId: sessionIdSchema,
    deepLink: nonEmptyStringSchema,
  })
  .passthrough();

export const conductorArchivedWorkspaceSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    status: z.literal("archived"),
  })
  .passthrough();

export const conductorSessionSchema = z
  .object({
    id: sessionIdSchema,
    deepLink: nonEmptyStringSchema,
    name: nullableOptionalStringSchema,
    model: nullableOptionalStringSchema,
    resolvedModel: nullableOptionalStringSchema,
  })
  .passthrough();

export const conductorMessageReceiptSchema = z
  .object({
    messageId: messageIdSchema,
    state: z.enum(["queued", "sent"]),
  })
  .passthrough();

export const conductorTranscriptMessageSchema = z
  .object({
    id: messageIdSchema,
    sessionId: sessionIdSchema,
    sessionIndex: z.number().finite(),
    type: nonEmptyStringSchema,
    content: z.unknown(),
    receivedAt: nonEmptyStringSchema,
  })
  .passthrough();

function pageSchema<Item extends z.ZodType, Offset extends z.ZodType>(
  itemSchema: Item,
  offsetSchema: Offset,
) {
  return z
    .object({
      data: z.array(itemSchema),
      offset: offsetSchema,
      hasMore: z.boolean(),
    })
    .passthrough();
}

const requiredPageOffsetSchema = z.number().finite();

export const conductorProjectsPageSchema = pageSchema(
  conductorProjectSchema,
  requiredPageOffsetSchema,
);
export const conductorWorkspacesPageSchema = pageSchema(
  conductorWorkspaceSchema,
  requiredPageOffsetSchema,
);
export const conductorSessionsPageSchema = pageSchema(
  conductorSessionSchema,
  requiredPageOffsetSchema,
);
// Cursor-based transcript pages have historically omitted offset.
export const conductorSessionMessagesPageSchema = pageSchema(
  conductorTranscriptMessageSchema,
  requiredPageOffsetSchema.optional(),
);

export const conductorWorkspaceStatusValueSchema = z.enum([
  "initializing",
  "ready",
  "sleeping",
  "archived",
  "deleted",
  "updating",
]);

export const conductorLifecycleStepSchema = z.enum([
  "building_snapshot",
  "preparing",
  "setting_up",
  "updating",
]);

export const conductorWorkspaceStatusSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    status: conductorWorkspaceStatusValueSchema,
    lifecycleStep: conductorLifecycleStepSchema.nullable().optional(),
    updatedAt: nonEmptyStringSchema,
    errorMessage: nullableOptionalStringSchema,
  })
  .passthrough();

export const conductorSessionStatusValueSchema = z.enum(["idle", "working", "error"]);

export const conductorSessionStatusSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    sessionId: sessionIdSchema,
    status: conductorSessionStatusValueSchema,
    updatedAt: nonEmptyStringSchema,
    errorMessage: nullableOptionalStringSchema,
    lastError: nullableOptionalStringSchema,
    lastErrorAt: nullableOptionalStringSchema,
  })
  .passthrough();

export const conductorCanceledSessionSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    sessionId: sessionIdSchema,
    status: conductorSessionStatusValueSchema,
    canceledQueuedMessages: z.number().finite(),
  })
  .passthrough();

export const conductorTranscriptQueryResultSchema = z
  .object({
    rows: z.array(z.record(z.string(), z.unknown())),
    rowCount: z.number().finite(),
    truncated: z.boolean(),
  })
  .passthrough();

export const conductorErrorSourceSchema = z.enum([
  "ui",
  "sidecar",
  "git",
  "agent",
  "network",
  "db",
]);

export type ConductorErrorSource = z.infer<typeof conductorErrorSourceSchema>;

export type ConductorStructuredError = {
  userMessage: string;
  code?: string | undefined;
  debugMessage?: string | undefined;
  retryable?: boolean | undefined;
  source?: ConductorErrorSource | undefined;
  details?: Record<string, string | number | boolean | null> | undefined;
  stack?: string | undefined;
  underlying?: ConductorStructuredError[] | undefined;
  [key: string]: unknown;
};

export const conductorStructuredErrorSchema: z.ZodType<ConductorStructuredError> = z.lazy(
  () =>
    z
      .object({
        userMessage: nonEmptyStringSchema,
        code: nonEmptyStringSchema.optional(),
        debugMessage: z.string().optional(),
        retryable: z.boolean().optional(),
        source: conductorErrorSourceSchema.optional(),
        details: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
          .optional(),
        stack: z.string().optional(),
        underlying: z.array(conductorStructuredErrorSchema).optional(),
      })
      .passthrough(),
);

/** Tolerant envelope for agent transcript events (lifecycle, tool, or message). */
export const conductorAgentContentEnvelopeSchema = z
  .object({
    rawPayload: z
      .object({
        event: z
          .object({
            type: nonEmptyStringSchema.optional(),
            item: z
              .object({
                type: nonEmptyStringSchema,
                phase: z.string().optional(),
                text: z.unknown().optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough()
          .superRefine((event, ctx) => {
            if (event.type === undefined && event.item === undefined) {
              ctx.addIssue({
                code: "custom",
                message: "agent events must include an event type or item envelope",
              });
            }
            if (event.type?.startsWith("item.") && event.item === undefined) {
              ctx.addIssue({
                code: "custom",
                message: "item events must include an item envelope",
              });
            }
            if (event.item?.type === "agentMessage" && event.item.phase === undefined) {
              ctx.addIssue({
                code: "custom",
                message: "agentMessage items must include a phase",
              });
            }
          }),
      })
      .passthrough(),
  })
  .passthrough();

export const conductorFinalAnswerContentSchema = z
  .object({
    rawPayload: z
      .object({
        event: z
          .object({
            item: z
              .object({
                type: z.literal("agentMessage"),
                phase: z.literal("final_answer"),
                text: z.string(),
              })
              .passthrough(),
          })
          .passthrough(),
      })
      .passthrough(),
  })
  .passthrough();

export type ConductorIdentity = z.infer<typeof conductorIdentitySchema>;
export type ConductorProject = z.infer<typeof conductorProjectSchema>;
export type ConductorWorkspace = z.infer<typeof conductorWorkspaceSchema>;
export type ConductorCreatedWorkspace = z.infer<typeof conductorCreatedWorkspaceSchema>;
export type ConductorArchivedWorkspace = z.infer<typeof conductorArchivedWorkspaceSchema>;
export type ConductorSession = z.infer<typeof conductorSessionSchema>;
export type ConductorMessageReceipt = z.infer<typeof conductorMessageReceiptSchema>;
export type ConductorTranscriptMessage = z.infer<typeof conductorTranscriptMessageSchema>;
export type ConductorProjectsPage = z.infer<typeof conductorProjectsPageSchema>;
export type ConductorWorkspacesPage = z.infer<typeof conductorWorkspacesPageSchema>;
export type ConductorSessionsPage = z.infer<typeof conductorSessionsPageSchema>;
export type ConductorSessionMessagesPage = z.infer<
  typeof conductorSessionMessagesPageSchema
>;
export type ConductorWorkspaceStatus = z.infer<typeof conductorWorkspaceStatusSchema>;
export type ConductorSessionStatus = z.infer<typeof conductorSessionStatusSchema>;
export type ConductorCanceledSession = z.infer<typeof conductorCanceledSessionSchema>;
export type ConductorTranscriptQueryResult = z.infer<
  typeof conductorTranscriptQueryResultSchema
>;
