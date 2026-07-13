import type { Phase } from "./phase.ts";
import type { TurnStatus } from "./turn-status.ts";

export type Run = {
  organizationId: string;
  agentSessionId: string;
  phase: Phase;
  ownerLinearUserId: string;
  ownerConductorUserId: string;
  workspaceId: string | null;
  conductorSessionId: string | null;
  conductorDeepLink: string | null;
  issueId: string | null;
  issueIdentifier: string | null;
  promptContext: string | null;
  createCalls: number;
  failureMessage: string | null;
  cancellationRequestedAt: number | null;
  cancellationSentAt: number | null;
  cancellationCompletedAt: number | null;
  cancellationAttempts: number;
  cancellationNextAttemptAt: number | null;
  cancellationLastError: string | null;
  createdAt: number;
  updatedAt: number;
};

export type Turn = {
  id: number;
  organizationId: string;
  agentSessionId: string;
  messageId: string;
  body: string;
  baselineSessionIndex: number | null;
  status: TurnStatus;
  dispatchStartedAt: number | null;
  dispatchNotFoundAt: number | null;
  sentAt: number | null;
  responseActivityId: string | null;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export type RunClaim =
  | { kind: "new"; run: Run }
  | { kind: "existing"; run: Run }
  | { kind: "owner-conflict"; run: Run };
