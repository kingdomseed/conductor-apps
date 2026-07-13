import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { commandContracts } from "../src/registry.ts";
import { parseEnvelope, runForTest } from "./test-utils.ts";

function helpFromEnvelope(output: string): string {
  const data = parseEnvelope(output).data;
  if (
    typeof data !== "object" ||
    data === null ||
    Array.isArray(data) ||
    !("help" in data) ||
    typeof data.help !== "string"
  ) {
    throw new Error("Expected a help string in the CLI envelope.");
  }
  return data.help;
}

describe("framework and help contract", () => {
  test.each([
    { argv: [], target: "conductor-cloud" },
    { argv: ["projects"], target: "projects" },
    { argv: ["workspaces"], target: "workspaces" },
    { argv: ["sessions"], target: "sessions" },
    { argv: ["messages"], target: "messages" },
    { argv: ["transcripts"], target: "transcripts" },
  ])("renders layered implicit help for $target", async ({ argv, target }) => {
    const human = await runForTest(argv);
    expect(human.exitCode).toBe(0);
    expect(human.stderr).toBe("");
    expect(human.stdout).toContain(
      `Usage: conductor-cloud${target === "conductor-cloud" ? "" : ` ${target}`}`,
    );
    expect(human.stdout).toContain("Commands:");
    expect(human.stdout).not.toContain("outputHelp");

    const json = await runForTest(["--json", ...argv]);
    expect(json.exitCode).toBe(0);
    expect(json.stderr).toBe("");
    expect(parseEnvelope(json.stdout)).toMatchObject({
      data: { target },
      ok: true,
    });
    expect(json.stdout).not.toContain("outputHelp");
  });

  test("does not turn an unknown command into implicit root help", async () => {
    const run = await runForTest(["--json", "unknown-command"]);
    expect(run.exitCode).toBe(2);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { kind: "usage" },
      ok: false,
    });
  });

  test("rejects an unknown nested command before rendering flag help", async () => {
    const human = await runForTest(["projects", "typo", "--help"]);
    expect(human.exitCode).toBe(2);
    expect(human.stdout).toBe("");
    expect(human.stderr).toBe("Error: Unknown command path: projects typo.\n");

    const json = await runForTest(["--json", "projects", "typo", "--help"]);
    expect(json.exitCode).toBe(2);
    expect(json.stderr).toBe("");
    expect(parseEnvelope(json.stdout)).toMatchObject({
      ok: false,
      error: { kind: "usage", code: "unknown_command" },
      meta: { command: "projects" },
    });
  });

  test("renders leaf help when its positional argument is present", async () => {
    const run = await runForTest(["--json", "projects", "get", "project_123", "--help"]);
    expect(run.exitCode).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: true,
      data: { target: "projects get" },
      meta: { command: "projects get" },
    });
  });

  test("source executable disables Bun dotenv and bunfig autoload", async () => {
    const source = await Bun.file(join(import.meta.dir, "../src/bin.ts")).text();
    expect(source.split("\n")[0]).toBe(
      "#!/usr/bin/env -S bun --no-env-file --config=/dev/null",
    );
  });

  test("emits one lossless JSON envelope for version", async () => {
    const run = await runForTest(["--json", "version"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(parseEnvelope(run.stdout)).toEqual({
      data: { version: "0.1.0" },
      meta: { command: "version" },
      ok: true,
    });
  });

  test.each([
    "-V",
    "--version",
  ])("does not consume %s when it is a leaf option payload", async (text) => {
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_test",
        "--text",
        text,
        "--dry-run",
      ],
      { env: {} },
    );
    expect(run.exitCode).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: true,
      data: { dryRun: true },
      meta: { command: "messages send" },
    });
  });

  test("keeps the root version option discoverable in help", async () => {
    const run = await runForTest(["--json", "--help"]);
    expect(parseEnvelope(run.stdout).data).toMatchObject({
      help: expect.stringContaining("-V, --version"),
    });
  });

  test.each([
    [["--json", "--version"], "version"],
    [["--json", "--help"], "help"],
    [["--json", "projects", "list", "--help"], "projects list"],
    [["--json", "help", "projects", "list"], "help"],
  ])("envelopes framework output for %j", async (argv, command) => {
    const run = await runForTest(argv);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout.trim().split("\n")).toHaveLength(1);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      meta: { command },
      ok: true,
    });
  });

  test("does not mistake a message value named help for the help command", async () => {
    const run = await runForTest([
      "--json",
      "messages",
      "send",
      "--session",
      "session_test",
      "--text",
      "help",
      "--dry-run",
    ]);
    expect(run.exitCode).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      data: { dryRun: true },
      meta: { command: "messages send" },
      ok: true,
    });
  });

  test.each([
    [["--json", "sessions", "list"], "sessions list"],
    [["--json", "projects", "get"], "projects get"],
  ])("attributes parser failures for %j to the requested leaf", async (argv, command) => {
    const run = await runForTest(argv);
    expect(run.exitCode).toBe(2);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      meta: { command },
      ok: false,
    });
  });

  test("registers layered help and examples for every leaf", async () => {
    for (const contract of commandContracts) {
      const explicit = await runForTest(["--json", "help", ...contract.path.split(" ")]);
      const flag = await runForTest(["--json", ...contract.path.split(" "), "--help"]);
      expect(explicit.exitCode).toBe(0);
      expect(flag.exitCode).toBe(0);
      const explicitHelp = helpFromEnvelope(explicit.stdout);
      const flagHelp = helpFromEnvelope(flag.stdout);
      expect(flagHelp).toBe(explicitHelp);
      const lines = flagHelp.trimEnd().split("\n");
      expect(lines.filter((line) => line === "Examples:")).toHaveLength(1);
      expect(flagHelp).toContain(contract.description);
      for (const example of contract.examples) {
        expect(lines.filter((line) => line === `  $ ${example}`)).toHaveLength(1);
      }
    }
  });

  test("reports missing credentials as a configuration failure on stdout", async () => {
    const run = await runForTest(["--json", "projects", "list"], { env: {} });
    expect(run.exitCode).toBe(10);
    expect(run.stderr).toBe("");
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: {
        code: "missing_conductor_api_key",
        kind: "configuration",
        status: null,
      },
      meta: { command: "projects list" },
      ok: false,
    });
  });
});
