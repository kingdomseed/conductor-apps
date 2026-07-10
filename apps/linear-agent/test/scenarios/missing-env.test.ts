import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig } from "../../src/config.ts";
import { startApp } from "../../src/index.ts";

describe("scenario: missing env at startup", () => {
  test("loadConfig lists every missing required variable", () => {
    let caught: unknown;
    try {
      loadConfig({});
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    if (!(caught instanceof ConfigError)) {
      throw new Error("expected ConfigError");
    }
    const joined = caught.issues.join("\n");
    for (const name of [
      "LINEAR_OAUTH_CLIENT_ID",
      "LINEAR_OAUTH_CLIENT_SECRET",
      "LINEAR_WEBHOOK_SIGNING_SECRET",
      "LINEAR_ORGANIZATION_ID",
      "LINEAR_OWNER_USER_ID",
      "CONDUCTOR_API_KEY",
      "CONDUCTOR_PROJECT_ID",
      "ROUTING_MARKER_SIGNING_SECRET",
      "TOKEN_ENCRYPTION_KEY",
      "PUBLIC_BASE_URL",
    ]) {
      expect(joined).toContain(name);
    }
  });

  test("startApp fails before listening when required env is missing", async () => {
    let caught: unknown;
    try {
      await startApp({});
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    if (!(caught instanceof ConfigError)) {
      throw new Error("expected ConfigError");
    }
    expect(caught.issues.length).toBeGreaterThanOrEqual(10);

    // Default PORT is 3131; ConfigError must leave no listener bound.
    let connected = false;
    try {
      await fetch("http://127.0.0.1:3131/");
      connected = true;
    } catch {
      // Expected: connection refused / failed to fetch.
    }
    expect(connected).toBe(false);
  });
});
