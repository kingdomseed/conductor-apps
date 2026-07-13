import type { Database } from "bun:sqlite";
import { createHmac, randomUUID } from "node:crypto";
import { ConductorClient } from "@conductor-apps/conductor-client";
import type { AppConfig } from "../../src/config.ts";
import {
  InstallationsRepository,
  OauthStatesRepository,
  openDatabase,
  ProcessedEventsRepository,
  RunsRepository,
  TurnsRepository,
  WebhookDeliveriesRepository,
} from "../../src/db/index.ts";
import { LinearTokenProvider } from "../../src/linear/tokens.ts";
import { OutboxRepository, OutboxWorker } from "../../src/outbox/index.ts";
import { createOutboxDispatcher } from "../../src/runs/index.ts";
import type { AppContext } from "../../src/runs/types.ts";

export const WEBHOOK_SECRET = "test-webhook-signing-secret";
const TOKEN_KEY = "t".repeat(32);
const databases: Database[] = [];

export function testDb(): Database {
  const db = openDatabase({ path: ":memory:" });
  databases.push(db);
  return db;
}

export function closeTestDatabases(): void {
  while (databases.length > 0) {
    databases.pop()?.close();
  }
}

function stubConfig(): AppConfig {
  return {
    linearOauthClientId: "cid",
    linearOauthClientSecret: "csecret",
    linearWebhookSigningSecret: WEBHOOK_SECRET,
    linearOrganizationId: "org-1",
    linearOwnerUserId: "user-owner",
    conductorApiKey: "ckey",
    conductorProjectId: "proj",
    routingMarkerSigningSecret: "r".repeat(32),
    tokenEncryptionKey: TOKEN_KEY,
    publicBaseUrl: "https://agent.example.com",
    port: 3131,
    dbPath: ":memory:",
    conductorInitialInstruction: "Work the task.",
    conductorStatusPollMs: 2000,
    conductorStatusTimeoutMs: 60_000,
    conductorSessionPollMs: 2000,
    conductorSessionTimeoutMs: 60_000,
    conductorBranch: undefined,
    outboxPollMs: 1000,
    conductorApiBaseUrl: undefined,
    conductorAllowInsecureHttpForTests: false,
    linearGraphqlUrl: undefined,
    linearOauthTokenUrl: undefined,
  };
}

export function buildCtx(db: Database): AppContext {
  const config = stubConfig();
  const installations = new InstallationsRepository(db, TOKEN_KEY);
  const outbox = new OutboxRepository(db);
  const tokens = new LinearTokenProvider({
    installations,
    clientId: config.linearOauthClientId,
    clientSecret: config.linearOauthClientSecret,
  });
  const outboxWorker = new OutboxWorker({
    outbox,
    dispatch: createOutboxDispatcher({ tokens }),
  });
  return {
    config,
    db,
    repos: {
      installations,
      runs: new RunsRepository(db),
      turns: new TurnsRepository(db),
      outbox,
      processedEvents: new ProcessedEventsRepository(db),
      webhookDeliveries: new WebhookDeliveriesRepository(db),
      oauthStates: new OauthStatesRepository(db),
    },
    conductor: new ConductorClient({ apiKey: "unused" }),
    conductorOwnerUserId: "conductor-owner",
    tokens,
    outboxWorker,
    version: "0.1.0",
    now: () => Date.now(),
    shuttingDown: false,
    databaseClosed: false,
  };
}

function sign(body: string): string {
  return createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");
}

export function webhookRequest(body: unknown, signature?: string | null): Request {
  const raw = JSON.stringify(body);
  const headers = new Headers({
    "content-type": "application/json",
    "linear-delivery": randomUUID(),
  });
  if (signature !== null) {
    headers.set("linear-signature", signature ?? sign(raw));
  }
  return new Request("http://localhost/webhooks/linear", {
    method: "POST",
    headers,
    body: raw,
  });
}
