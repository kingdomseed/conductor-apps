import { z } from "zod";

/** Normalize absent/null optional strings to `null` for a stable public type. */
const nullableString = z
  .string()
  .nullish()
  .transform((value): string | null => value ?? null);

export const conductorAuthMethodSchema = z.enum([
  "api-key",
  "access-jwt",
  "legacy-api-token",
]);

export const conductorIdentitySchema = z.object({
  userId: z.string().min(1),
  email: nullableString,
  organizationId: nullableString,
  authMethod: conductorAuthMethodSchema,
});

export const conductorWorkspaceSchema = z.object({
  workspaceId: z.string().min(1),
  sessionId: z.string().min(1),
  deepLink: z.string().min(1),
});

export const conductorProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  gitRemote: z.string().min(1),
});

export const conductorProjectsPageSchema = z.object({
  data: z.array(conductorProjectSchema),
  offset: z.number().finite(),
  hasMore: z.boolean(),
});

export const conductorWorkspaceReferenceSchema = z.object({
  id: z.string().min(1),
  name: nullableString,
  deepLink: z.string().min(1),
});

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

const nullableLifecycleStep = conductorLifecycleStepSchema
  .nullish()
  .transform((value) => value ?? null);

export const conductorWorkspaceStatusSchema = z.object({
  workspaceId: z.string().min(1),
  status: conductorWorkspaceStatusValueSchema,
  lifecycleStep: nullableLifecycleStep,
  updatedAt: z.string().min(1),
  errorMessage: nullableString,
});

export const conductorMessageStateSchema = z.enum(["queued", "sent"]);

export const conductorMessageSchema = z.object({
  messageId: z.string().min(1),
  state: conductorMessageStateSchema,
});

export const conductorSessionStatusValueSchema = z.enum(["idle", "working", "error"]);

export const conductorSessionStatusSchema = z.object({
  workspaceId: z.string().min(1),
  sessionId: z.string().min(1),
  status: conductorSessionStatusValueSchema,
  updatedAt: z.string().min(1),
  errorMessage: nullableString,
  lastError: nullableString,
});

export const conductorTranscriptMessageSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  sessionIndex: z.number().finite(),
  type: z.string().min(1),
  content: z.unknown(),
  receivedAt: z.string().min(1),
});

export const conductorSessionMessagesPageSchema = z.object({
  data: z.array(conductorTranscriptMessageSchema),
  hasMore: z.boolean(),
});

/** Tolerant envelope for agent transcript events (lifecycle, tool, or message). */
export const conductorAgentContentEnvelopeSchema = z.object({
  rawPayload: z.object({
    event: z
      .object({
        type: z.string().min(1).optional(),
        item: z
          .object({
            type: z.string().min(1),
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
  }),
});

/** Final-answer agent message content proven live on 2026-07-10. */
export const conductorFinalAnswerContentSchema = z.object({
  rawPayload: z.object({
    event: z.object({
      item: z.object({
        type: z.literal("agentMessage"),
        phase: z.literal("final_answer"),
        text: z.string(),
      }),
    }),
  }),
});

export type ConductorIdentity = z.infer<typeof conductorIdentitySchema>;
export type ConductorProject = z.infer<typeof conductorProjectSchema>;
export type ConductorProjectsPage = z.infer<typeof conductorProjectsPageSchema>;
export type ConductorWorkspace = z.infer<typeof conductorWorkspaceSchema>;
export type ConductorWorkspaceReference = {
  workspaceId: string;
  name: string | null;
  deepLink: string;
};
export type ConductorWorkspaceStatus = z.infer<typeof conductorWorkspaceStatusSchema>;
export type ConductorMessage = z.infer<typeof conductorMessageSchema>;
export type ConductorSessionStatus = z.infer<typeof conductorSessionStatusSchema>;
export type ConductorTranscriptMessage = z.infer<typeof conductorTranscriptMessageSchema>;
export type ConductorSessionMessagesPage = z.infer<
  typeof conductorSessionMessagesPageSchema
>;
