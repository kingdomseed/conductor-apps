import { describe, expect, test } from "bun:test";
import { ConductorConfigurationError } from "@conductor-apps/conductor-client";
import { normalizeError } from "../src/errors.ts";

describe("error normalization", () => {
  test("preserves configuration and interruption causes without exposing them", () => {
    const configurationCause = new ConductorConfigurationError("invalid origin");
    const configuration = normalizeError(configurationCause);
    expect(configuration.cause).toBe(configurationCause);
    expect(configuration.debugMessage).toBe("configuration validation failed");

    const abortCause = new DOMException("Interrupted", "AbortError");
    const interrupted = normalizeError(abortCause);
    expect(interrupted.cause).toBe(abortCause);
    expect(interrupted.debugMessage).toBeUndefined();
  });
});
