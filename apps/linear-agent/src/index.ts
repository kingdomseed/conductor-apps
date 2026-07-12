import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { ConductorClient } from "@conductor-apps/conductor-client";
import { isLoopbackHttpUrl, loadConfig } from "./config.ts";
import {
  InstallationsRepository,
  OauthStatesRepository,
  openDatabase,
  ProcessedEventsRepository,
  RunsRepository,
  TurnsRepository,
  WebhookDeliveriesRepository,
} from "./db/index.ts";
import { type AppServer, createServer } from "./http/index.ts";
import { LinearTokenProvider } from "./linear/tokens.ts";
import { OutboxRepository, OutboxWorker } from "./outbox/index.ts";
import {
  type AppContext,
  createOutboxDispatcher,
  drainInflightProvisions,
  drainInflightTurnDispatches,
  type RunControlWorker,
  type SessionPoller,
  startRunWorkers,
} from "./runs/index.ts";

const VERSION = "0.1.0";
/** Bound so a hung remote call cannot block process exit forever. */
const SHUTDOWN_DRAIN_MS = 10_000;

async function settlesBeforeDeadline(
  operation: () => Promise<unknown>,
  deadlineAt: number,
): Promise<boolean> {
  const remainingMs = Math.max(0, deadlineAt - Date.now());
  if (remainingMs === 0) {
    return false;
  }
  return await Promise.race([
    operation().then(() => true),
    Bun.sleep(remainingMs).then(() => false),
  ]);
}

export type StartAppOptions = {
  /** Test override for the bounded graceful-shutdown drain. */
  shutdownDrainMs?: number;
};

export type RunningApp = {
  ctx: AppContext;
  server: AppServer;
  poller: SessionPoller;
  controlWorker: RunControlWorker;
  stop: () => Promise<void>;
};

/**
 * Boot the Linear Agent: config → db → workers → HTTP. Validates the Conductor
 * API key via GET /me before accepting traffic (SPEC §7).
 */
export async function startApp(
  env: Record<string, string | undefined> = process.env,
  options: StartAppOptions = {},
): Promise<RunningApp> {
  const config = loadConfig(env);
  const shutdownDrainMs = options.shutdownDrainMs ?? SHUTDOWN_DRAIN_MS;

  if (config.dbPath !== ":memory:") {
    mkdirSync(dirname(config.dbPath), { recursive: true });
  }

  // Owner-only mode for DB files created during open (WAL/SHM sidecars).
  process.umask(0o077);
  const db = openDatabase({ path: config.dbPath });
  const installations = new InstallationsRepository(db, config.tokenEncryptionKey);
  const repos = {
    installations,
    runs: new RunsRepository(db),
    turns: new TurnsRepository(db),
    outbox: new OutboxRepository(db),
    processedEvents: new ProcessedEventsRepository(db),
    webhookDeliveries: new WebhookDeliveriesRepository(db),
    oauthStates: new OauthStatesRepository(db),
  };

  const conductor = new ConductorClient({
    apiKey: config.conductorApiKey,
    ...(config.conductorApiBaseUrl !== undefined
      ? { baseUrl: config.conductorApiBaseUrl }
      : {}),
    ...(config.conductorAllowInsecureHttpForTests &&
    isLoopbackHttpUrl(config.conductorApiBaseUrl)
      ? { allowInsecureHttpForTests: true }
      : {}),
  });
  const identity = await conductor.identity.get();
  if (identity.authMethod !== "api-key") {
    db.close();
    throw new Error(
      `CONDUCTOR_API_KEY must authenticate with authMethod "api-key" (got "${identity.authMethod}").`,
    );
  }

  const tokens = new LinearTokenProvider({
    installations,
    clientId: config.linearOauthClientId,
    clientSecret: config.linearOauthClientSecret,
    ...(config.linearGraphqlUrl !== undefined
      ? { graphqlUrl: config.linearGraphqlUrl }
      : {}),
    ...(config.linearOauthTokenUrl !== undefined
      ? { tokenUrl: config.linearOauthTokenUrl }
      : {}),
  });

  const outboxWorker = new OutboxWorker({
    outbox: repos.outbox,
    dispatch: createOutboxDispatcher({ tokens }),
    pollIntervalMs: config.outboxPollMs,
  });

  const ctx: AppContext = {
    config,
    db,
    repos,
    conductor,
    conductorOwnerUserId: identity.userId,
    tokens,
    outboxWorker,
    version: VERSION,
    now: Date.now,
    shuttingDown: false,
    databaseClosed: false,
  };

  outboxWorker.start();
  const { poller, controlWorker, recovery } = startRunWorkers(ctx);
  const server = createServer({ ctx });

  console.log(
    `linear-agent ${VERSION} listening on ${server.url}; db=${config.dbPath}; recovered=${recovery.resumed}; ambiguous=${recovery.ambiguous}`,
  );

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) {
      return;
    }
    stopping = true;
    ctx.shuttingDown = true;
    console.log("linear-agent shutting down…");
    server.stop(true);
    poller.stop();
    controlWorker.stop();
    outboxWorker.stop();

    const shutdownDeadlineAt = Date.now() + shutdownDrainMs;
    let drainTimedOut = !(await settlesBeforeDeadline(
      () =>
        Promise.all([
          drainInflightProvisions(ctx),
          drainInflightTurnDispatches(ctx),
          poller.drain(),
          controlWorker.drain(),
          outboxWorker.drain(),
        ]),
      shutdownDeadlineAt,
    ));

    // The final flush consumes only time left in the original shutdown budget.
    if (!drainTimedOut) {
      try {
        drainTimedOut = !(await settlesBeforeDeadline(
          () => outboxWorker.tick(),
          shutdownDeadlineAt,
        ));
      } catch (error) {
        console.error("[shutdown] outbox flush failed", error);
      }
    }
    if (drainTimedOut) {
      outboxWorker.abandonPendingResults();
      console.error(
        `[shutdown] drain timed out after ${shutdownDrainMs}ms; proceeding to close`,
      );
    }
    ctx.databaseClosed = true;
    db.close();
  };

  return { ctx, server, poller, controlWorker, stop };
}

async function main(): Promise<void> {
  const app = await startApp();

  const onSignal = (): void => {
    void app.stop().finally(() => {
      process.exit(0);
    });
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
