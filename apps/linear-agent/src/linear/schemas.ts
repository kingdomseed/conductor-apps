import { z } from "zod";

const nullableString = z
  .string()
  .nullish()
  .transform((value): string | null => value ?? null);

/** Empty / whitespace-only refresh tokens are treated as absent. */
const nullableRefreshToken = z
  .string()
  .nullish()
  .transform((value): string | null => {
    if (value == null) {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length === 0 ? null : trimmed;
  });

/** Linear may return `scope` as a string or string array. */
const scopeSchema = z.union([z.string(), z.array(z.string())]).transform((value) => {
  if (typeof value === "string") {
    return value;
  }
  return value.join(" ");
});

export const linearTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: nullableRefreshToken,
  token_type: z
    .string()
    .min(1)
    .optional()
    .transform((value) => value ?? "Bearer"),
  scope: scopeSchema.optional().transform((value) => value ?? ""),
  expires_in: z
    .number()
    .finite()
    .nullish()
    .transform((value) => value ?? null),
});

export const linearViewerIdentitySchema = z.object({
  viewer: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    organization: z.object({
      id: z.string().min(1),
      name: z.string().min(1),
    }),
  }),
});

export const linearAgentSessionStatusSchema = z.enum([
  "active",
  "awaitingInput",
  "complete",
  "error",
  "pending",
  "stale",
]);

export const linearAgentSessionSchema = z.object({
  id: z.string().min(1),
  status: linearAgentSessionStatusSchema,
  dismissedAt: nullableString,
  archivedAt: nullableString,
  endedAt: nullableString,
  appUser: z.object({
    id: z.string().min(1),
  }),
});

export const linearExternalLinkSchema = z.object({
  label: z.string().min(1),
  url: z.string().min(1),
});

export const linearRepositorySuggestionSchema = z.object({
  repositoryFullName: z.string().min(1),
  hostname: z.string().min(1),
  confidence: z.number().finite(),
});

export const linearRepositorySuggestionsSchema = z.object({
  issueRepositorySuggestions: z.object({
    suggestions: z.array(linearRepositorySuggestionSchema),
  }),
});

export const linearAgentSessionLinksSchema = z.object({
  id: z.string().min(1),
  externalLinks: z.array(linearExternalLinkSchema),
});

export const linearAgentActivityCreateResultSchema = z.object({
  success: z.literal(true),
  agentActivity: z.object({
    id: z.string().min(1),
  }),
});

export const linearGraphqlErrorSchema = z.object({
  message: z.string(),
  path: z.array(z.union([z.string(), z.number()])).optional(),
  extensions: z.unknown().optional(),
});

export const linearGraphqlResponseSchema = z.object({
  data: z.unknown().optional(),
  errors: z.array(linearGraphqlErrorSchema).optional(),
});

export type LinearTokenResponse = z.infer<typeof linearTokenResponseSchema>;
export type LinearTokenBundle = {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  scope: string;
  expiresIn: number | null;
};
export type LinearViewerIdentity = {
  appUserId: string;
  appUserName: string;
  organizationId: string;
  organizationName: string;
};
export type LinearAgentSessionStatus = z.infer<typeof linearAgentSessionStatusSchema>;
export type LinearAgentSession = {
  id: string;
  status: LinearAgentSessionStatus;
  appUserId: string;
  dismissedAt: string | null;
  archivedAt: string | null;
  endedAt: string | null;
};
export type LinearExternalLink = z.infer<typeof linearExternalLinkSchema>;
export type LinearRepositorySuggestion = z.infer<typeof linearRepositorySuggestionSchema>;
