import { CommanderError } from "@commander-js/extra-typings";
import { CliError, normalizeError, usageError } from "./errors.ts";

/** Marker error used after a command has already rendered its failure exactly once. */
export class RenderedCliError extends Error {
  readonly exitCode: number;

  constructor(error: CliError) {
    super(error.message, { cause: error });
    this.name = "RenderedCliError";
    this.exitCode = error.exitCode;
  }
}

export function writeableError(error: CliError): RenderedCliError {
  return new RenderedCliError(error);
}

export function normalizeTopLevelError(error: unknown): CliError {
  if (error instanceof CommanderError) {
    if (error.code === "commander.helpDisplayed" || error.code === "commander.version") {
      return new CliError(error.message, {
        kind: "internal",
        code: "already_rendered",
        exitCode: 0,
      });
    }
    return usageError(cleanCommanderMessage(error.message), error.code);
  }
  return normalizeError(error);
}

function cleanCommanderMessage(message: string): string {
  return message.replace(/^error:\s*/i, "").trim();
}
