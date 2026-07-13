#!/usr/bin/env -S bun --no-env-file --config=/dev/null
import { runCli } from "./program.ts";

const controller = new AbortController();
process.once("SIGINT", () => {
  controller.abort(new DOMException("Interrupted", "AbortError"));
});

const exitCode = await runCli(process.argv.slice(2), { signal: controller.signal });
process.exitCode = exitCode;
