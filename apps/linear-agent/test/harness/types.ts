/** Shared harness types for scenario tests. */

import type { ControllableGate } from "./gate.ts";

export type JsonRecord = Record<string, unknown>;

export type { ControllableGate };

export type ConductorRequest = {
  method: string;
  path: string;
  body: JsonRecord | null;
};

export type LinearActivityRecord = {
  id: string;
  agentSessionId: string;
  type: "thought" | "response" | "error";
  body: string;
  receivedAt: number;
};

export type LinearExternalLinkRecord = {
  agentSessionId: string;
  label: string;
  url: string;
  receivedAt: number;
};

export type LinearTokenRefreshRecord = {
  refreshToken: string;
  receivedAt: number;
};

export type FakeAgentSession = {
  status: string;
  dismissedAt?: string | null;
  archivedAt?: string | null;
  endedAt?: string | null;
};

export type FakeWorkspaceStatus = {
  workspaceId: string;
  status: "initializing" | "ready" | "sleeping" | "archived" | "deleted" | "updating";
  lifecycleStep?: string | null;
  updatedAt: string;
  errorMessage?: string | null;
};

export type FakeSessionStatus = {
  workspaceId: string;
  sessionId: string;
  status: "idle" | "working" | "error";
  updatedAt: string;
  errorMessage?: string | null;
  lastError?: string | null;
};

export type FakeTranscriptMessage = {
  id: string;
  sessionId: string;
  sessionIndex: number;
  type: string;
  content: unknown;
  receivedAt: string;
};

export type ScenarioScript = {
  workspaceStatuses?: FakeWorkspaceStatus[];
  sessionStatuses?: FakeSessionStatus[];
  transcript?: FakeTranscriptMessage[];
  /** When set, each list-messages call advances through these snapshots. */
  transcriptSnapshots?: FakeTranscriptMessage[][];
  /** Full response-page snapshots for exercising pagination and schema handling. */
  transcriptPageSnapshots?: unknown[];
  /** Delay workspace create (ms). */
  createDelayMs?: number;
  /** Delay before workspace becomes ready (status reads before ready). */
  readyAfterStatusReads?: number;
  /** Current Agent Session readback for launch-validity gate. */
  currentAgentSession?: FakeAgentSession | null;
  /** External links already on the Agent Session (marker recovery). */
  externalLinks?: Array<{ label: string; url: string }>;
  /** Force GraphQL to reject the first N requests with HTTP 401. */
  graphqlUnauthorizedRemaining?: number;
  /** HTTP statuses returned by successive Conductor create-message calls. */
  createMessageStatuses?: number[];
  /** Return drifted/unrecognized transcript content. */
  driftedTranscript?: boolean;
  /** Park Linear AgentSession external-links reads until released. */
  agentSessionLinksGate?: ControllableGate;
  /** Park Linear AgentSession launch-validation reads until released. */
  agentSessionReadGate?: ControllableGate;
  /** Park Conductor GET session messages until released. */
  listSessionMessagesGate?: ControllableGate;
  /** Park Conductor POST session message until released. */
  createMessageGate?: ControllableGate;
  /** Park Conductor GET session status until released. */
  getSessionStatusGate?: ControllableGate;
  /** Park Conductor POST /v0/workspaces until released. */
  createWorkspaceGate?: ControllableGate;
};
export type HarnessIdentity = {
  organizationId: string;
  ownerLinearUserId: string;
  ownerConductorUserId: string;
  appUserId: string;
  projectId: string;
  workspaceId: string;
  sessionId: string;
  deepLink: string;
};
