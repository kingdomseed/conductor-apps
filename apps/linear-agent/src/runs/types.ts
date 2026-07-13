import type { Database } from "bun:sqlite";
import type { ConductorClient } from "@conductor-apps/conductor-client";
import type { AppConfig } from "../config.ts";
import type {
  InstallationsRepository,
  OauthStatesRepository,
  ProcessedEventsRepository,
  RunsRepository,
  TurnsRepository,
  WebhookDeliveriesRepository,
} from "../db/index.ts";
import type { LinearTokenProvider } from "../linear/tokens.ts";
import type { OutboxRepository, OutboxWorker } from "../outbox/index.ts";

export type AppRepositories = {
  installations: InstallationsRepository;
  runs: RunsRepository;
  turns: TurnsRepository;
  outbox: OutboxRepository;
  processedEvents: ProcessedEventsRepository;
  webhookDeliveries: WebhookDeliveriesRepository;
  oauthStates: OauthStatesRepository;
};

export type AppContext = {
  config: AppConfig;
  db: Database;
  repos: AppRepositories;
  conductor: ConductorClient;
  /** Conductor user id from GET /me at startup — the owner binding. */
  conductorOwnerUserId: string;
  tokens: LinearTokenProvider;
  outboxWorker: OutboxWorker;
  version: string;
  now: () => number;
  /** Set during graceful shutdown so background work exits without DB writes. */
  shuttingDown: boolean;
  /** Set immediately before SQLite closes after the bounded shutdown drain. */
  databaseClosed: boolean;
};

export type EventResult = {
  outcome: string;
  status: number;
};

export const OAUTH_SCOPES = "read,write,app:assignable,app:mentionable" as const;
export const OAUTH_STATE_MAX_AGE_MS = 10 * 60 * 1_000;
export const OPEN_IN_CONDUCTOR_LABEL = "Open in Conductor" as const;

export const OWNER_BOUND_REJECTION_BODY =
  "This Agent Session is owner-bound to the person who started it. To use Conductor from your own account, deploy your own Linear Agent instance (or, later, link your Conductor account), then start your own Agent Session on this issue.";

export const THOUGHT_BODY =
  "I'm starting a Conductor cloud workspace for this issue." as const;
