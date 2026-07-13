import { z } from "zod";

const nullableString = z
  .string()
  .nullish()
  .transform((value): string | null => value ?? null);

const agentActivityBodySchema = z
  .object({
    content: z
      .object({
        body: z.string().optional(),
      })
      .optional(),
    body: z.string().optional(),
    id: z.string().min(1),
    userId: z.string().min(1),
    signal: nullableString,
  })
  .transform((activity) => {
    const fromContent = activity.content?.body;
    const body =
      typeof fromContent === "string"
        ? fromContent
        : typeof activity.body === "string"
          ? activity.body
          : null;
    return {
      id: activity.id,
      userId: activity.userId,
      body,
      signal: activity.signal,
    };
  });

/**
 * Raw AgentSessionEvent webhook body. Extra fields are stripped (never fail).
 * Activity body prefers `agentActivity.content.body` (current schema).
 */
export const agentSessionEventWebhookSchema = z.object({
  action: z.string().min(1),
  type: z.string().min(1),
  organizationId: z.string().min(1),
  webhookId: nullableString,
  webhookTimestamp: z.number().finite(),
  promptContext: nullableString,
  agentSession: z.object({
    id: z.string().min(1),
    creatorId: nullableString,
    issue: z
      .object({
        id: z.string().min(1).optional(),
        identifier: z.string().min(1).optional(),
      })
      .nullish()
      .transform((issue) => {
        if (issue === null || issue === undefined) {
          return null;
        }
        return {
          id: issue.id ?? null,
          identifier: issue.identifier ?? null,
        };
      }),
  }),
  agentActivity: agentActivityBodySchema.nullish().transform((value) => value ?? null),
});

export type AgentSessionEventWebhook = z.infer<typeof agentSessionEventWebhookSchema>;

export type ParsedAgentSessionEvent =
  | {
      kind: "created";
      action: "created";
      type: string;
      organizationId: string;
      webhookId: string | null;
      webhookTimestamp: number;
      agentSessionId: string;
      creatorId: string | null;
      issueId: string | null;
      issueIdentifier: string | null;
      promptContext: string | null;
    }
  | {
      kind: "prompted";
      action: "prompted";
      type: string;
      organizationId: string;
      webhookId: string | null;
      webhookTimestamp: number;
      agentSessionId: string;
      creatorId: string | null;
      issueId: string | null;
      issueIdentifier: string | null;
      promptContext: string | null;
      agentActivityId: string;
      agentActivityUserId: string;
      agentActivityBody: string | null;
      agentActivitySignal: string | null;
    }
  | {
      kind: "other";
      action: string;
      type: string;
      organizationId: string;
      webhookId: string | null;
      webhookTimestamp: number;
      agentSessionId: string;
      creatorId: string | null;
      issueId: string | null;
      issueIdentifier: string | null;
      promptContext: string | null;
      agentActivityId: string | null;
      agentActivityUserId: string | null;
      agentActivityBody: string | null;
      agentActivitySignal: string | null;
    };
