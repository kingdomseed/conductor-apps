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

const PORT_BIND_ATTEMPTS = 5;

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
  /** Override the app's bounded shutdown drain for timeout-path tests. */
  shutdownDrainMs?: number;
};

function isAddressInUse(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "EADDRINUSE"
  );
}

/**
 * Boot fakes + `startApp` with short poll intervals. Seeds a Linear installation
 * so webhook flows can exercise the full path.
 *
 * Port selection retries on EADDRINUSE (reserve → boot) because PORT=0 is
 * rejected by config validation (1–65535) and a bare reserve-then-rebind has a
 * TOCTOU window.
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

  let app: RunningApp | undefined;
  let publicBaseUrl = "";
  let env: Record<string, string | undefined> = {};
  let lastBindError: unknown;

  for (let attempt = 0; attempt < PORT_BIND_ATTEMPTS; attempt += 1) {
    const port = reservePort();
    publicBaseUrl = `http://127.0.0.1:${port}`;
    env = buildTestEnv({
      port,
      publicBaseUrl,
      dbPath: databasePath,
      identity,
      conductorBaseUrl: conductor.baseUrl,
      linearGraphqlUrl: linear.graphqlUrl,
      linearOauthTokenUrl: linear.tokenUrl,
      ...(options.extras !== undefined ? { extras: options.extras } : {}),
    });
    try {
      app = await startApp(env, {
        ...(options.shutdownDrainMs === undefined
          ? {}
          : { shutdownDrainMs: options.shutdownDrainMs }),
      });
      break;
    } catch (error) {
      lastBindError = error;
      if (!isAddressInUse(error)) {
        conductor.stop();
        linear.stop();
        throw error;
      }
    }
  }

  if (app === undefined) {
    conductor.stop();
    linear.stop();
    throw lastBindError instanceof Error
      ? lastBindError
      : new Error(`Failed to bind a test port after ${PORT_BIND_ATTEMPTS} attempts.`);
  }

  // Narrowed binding for the rest of the harness (restart reassigns).
  let runningApp: RunningApp = app;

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

  await seedInstallation(runningApp);

  // Deterministic scenarios: drive workers via pump/pumpUntil only.
  runningApp.ctx.outboxWorker.stop();
  runningApp.poller.stop();
  runningApp.controlWorker.stop();

  const harness: ScenarioHarness = {
    identity,
    app: runningApp,
    baseUrl: publicBaseUrl,
    databasePath,
    conductor,
    linear,
    pump: async () => {
      await runningApp.ctx.outboxWorker.tick();
      await runningApp.controlWorker.tick();
      await runningApp.poller.tick();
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
        await runningApp.ctx.outboxWorker.tick();
        await runningApp.controlWorker.tick();
        await runningApp.poller.tick();
        return await predicate();
      }, waitArgs);
    },
    flushOutbox: async () => {
      await waitUntil(
        async () => {
          await runningApp.ctx.outboxWorker.tick();
          await runningApp.controlWorker.tick();
          await runningApp.poller.tick();
          return (
            runningApp.ctx.repos.outbox.listPending(Date.now() + 60_000).length === 0
          );
        },
        { attempts: 200, intervalMs: 5, label: "outbox did not drain" },
      );
    },
    stop: async () => {
      await runningApp.stop();
      conductor.stop();
      linear.stop();
    },
    restart: async (beforeStart) => {
      await runningApp.stop();
      beforeStart?.();
      runningApp = await startApp(env, {
        ...(options.shutdownDrainMs === undefined
          ? {}
          : { shutdownDrainMs: options.shutdownDrainMs }),
      });
      harness.app = runningApp;
      runningApp.ctx.outboxWorker.stop();
      runningApp.poller.stop();
      runningApp.controlWorker.stop();
      // Installation already in DB for persistent path; re-seed for :memory: only.
      if (databasePath === ":memory:") {
        await seedInstallation(runningApp);
      }
    },
    getRun: (agentSessionId) =>
      runningApp.ctx.repos.runs.getRun(identity.organizationId, agentSessionId),
  };

  active.push({
    stop: async () => {
      try {
        await runningApp.stop();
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
