import { afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningApp, startApp } from "../../src/index.ts";
import { buildTestEnv, createIdentity, reservePort } from "./env.ts";
import { type FakeConductor, startFakeConductor } from "./fake-conductor.ts";
import { type FakeLinear, startFakeLinear } from "./fake-linear.ts";
import { waitUntil } from "./poll.ts";
import type { HarnessIdentity, ScenarioScript } from "./types.ts";

export type ScenarioHarness = {
  identity: HarnessIdentity;
  app: RunningApp;
  baseUrl: string;
  databasePath: string;
  conductor: FakeConductor;
  linear: FakeLinear;
  /** Pump outbox + session poller once. */
  pump: () => Promise<void>;
  /** Pump until predicate or timeout. */
  pumpUntil: (
    predicate: () => boolean | Promise<boolean>,
    options?: { attempts?: number; label?: string },
  ) => Promise<void>;
  /** Flush pending outbox items (and poller) until drained or timeout. */
  flushOutbox: () => Promise<void>;
  stop: () => Promise<void>;
  /** Stop and reboot against the same DB file (restart recovery). */
  restart: (beforeStart?: () => void) => Promise<void>;
  getRun: (
    agentSessionId: string,
  ) => ReturnType<RunningApp["ctx"]["repos"]["runs"]["getRun"]>;
};

type ActiveHarness = {
  stop: () => Promise<void> | void;
  tempDir?: string;
};

const active: ActiveHarness[] = [];

afterEach(async () => {
  while (active.length > 0) {
    const entry = active.pop();
    if (entry === undefined) {
      break;
    }
    await entry.stop();
    if (entry.tempDir !== undefined) {
      rmSync(entry.tempDir, { force: true, recursive: true });
    }
  }
});

export type StartHarnessOptions = {
  script?: ScenarioScript;
  identity?: Partial<HarnessIdentity>;
  /** Use a temp-file DB (required for restart recovery). Default :memory:. */
  persistentDb?: boolean;
  dbPath?: string;
  extras?: Record<string, string | undefined>;
  /** Skip seeding the Linear installation (startup-only tests). */
  skipInstallation?: boolean;
  /** Installation token expiry (ms since epoch). Default: far future. */
  tokenExpiresAt?: number | null;
  accessToken?: string;
  refreshToken?: string | null;
};

/**
 * Boot fakes + `startApp` with short poll intervals. Seeds a Linear installation
 * so webhook flows can exercise the full path.
 */
export async function startScenarioHarness(
  options: StartHarnessOptions = {},
): Promise<ScenarioHarness> {
  const identity = createIdentity(options.identity);
  const conductor = startFakeConductor(identity);
  const linear = startFakeLinear(identity);
  if (options.script !== undefined) {
    conductor.setScript(options.script);
    linear.setScript(options.script);
  }

  let tempDir: string | undefined;
  let databasePath = options.dbPath ?? ":memory:";
  if (options.persistentDb === true && options.dbPath === undefined) {
    tempDir = mkdtempSync(join(tmpdir(), "linear-agent-scenario-"));
    databasePath = join(tempDir, "harness.sqlite");
  }

  const port = reservePort();
  const publicBaseUrl = `http://127.0.0.1:${port}`;
  const env = buildTestEnv({
    port,
    publicBaseUrl,
    dbPath: databasePath,
    identity,
    conductorBaseUrl: conductor.baseUrl,
    linearGraphqlUrl: linear.graphqlUrl,
    linearOauthTokenUrl: linear.tokenUrl,
    ...(options.extras !== undefined ? { extras: options.extras } : {}),
  });

  let app = await startApp(env);

  const seedInstallation = async (target: RunningApp): Promise<void> => {
    if (options.skipInstallation === true) {
      return;
    }
    const now = Date.now();
    const expiresAt =
      options.tokenExpiresAt === undefined
        ? now + 60 * 60 * 1_000
        : options.tokenExpiresAt;
    await target.ctx.repos.installations.save(
      {
        organizationId: identity.organizationId,
        organizationName: "Test Organization",
        appUserId: identity.appUserId,
        appUserName: "Test Agent",
      },
      {
        accessToken: options.accessToken ?? "test-linear-access-token",
        refreshToken:
          options.refreshToken === undefined
            ? "test-linear-refresh-token"
            : options.refreshToken,
        tokenType: "Bearer",
        scopes: "read,write,app:assignable,app:mentionable",
        expiresAt,
      },
      now,
    );
  };

  await seedInstallation(app);

  // Deterministic scenarios: drive workers via pump/pumpUntil only.
  app.ctx.outboxWorker.stop();
  app.poller.stop();

  const harness: ScenarioHarness = {
    identity,
    app,
    baseUrl: publicBaseUrl,
    databasePath,
    conductor,
    linear,
    pump: async () => {
      await app.ctx.outboxWorker.tick();
      await app.poller.tick();
    },
    pumpUntil: async (predicate, waitOptions) => {
      const waitArgs: { attempts: number; intervalMs: number; label?: string } = {
        attempts: waitOptions?.attempts ?? 400,
        intervalMs: 5,
      };
      if (waitOptions?.label !== undefined) {
        waitArgs.label = waitOptions.label;
      }
      await waitUntil(async () => {
        await app.ctx.outboxWorker.tick();
        await app.poller.tick();
        return await predicate();
      }, waitArgs);
    },
    flushOutbox: async () => {
      await waitUntil(
        async () => {
          await app.ctx.outboxWorker.tick();
          await app.poller.tick();
          return app.ctx.repos.outbox.listPending(Date.now() + 60_000).length === 0;
        },
        { attempts: 200, intervalMs: 5, label: "outbox did not drain" },
      );
    },
    stop: async () => {
      await app.stop();
      conductor.stop();
      linear.stop();
    },
    restart: async (beforeStart) => {
      await app.stop();
      beforeStart?.();
      app = await startApp(env);
      harness.app = app;
      app.ctx.outboxWorker.stop();
      app.poller.stop();
      // Installation already in DB for persistent path; re-seed for :memory: only.
      if (databasePath === ":memory:") {
        await seedInstallation(app);
      }
    },
    getRun: (agentSessionId) =>
      app.ctx.repos.runs.getRun(identity.organizationId, agentSessionId),
  };

  active.push({
    stop: async () => {
      try {
        await app.stop();
      } catch {
        // already stopped
      }
      conductor.stop();
      linear.stop();
    },
    ...(tempDir !== undefined ? { tempDir } : {}),
  });

  return harness;
}
