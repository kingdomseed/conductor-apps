import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig } from "../../src/config.ts";

const SECRET_32 = "x".repeat(32);
const SECRET_HEX = "a".repeat(64);

function validEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    LINEAR_OAUTH_CLIENT_ID: "client-id",
    LINEAR_OAUTH_CLIENT_SECRET: "client-secret",
    LINEAR_WEBHOOK_SIGNING_SECRET: "webhook-secret",
    LINEAR_ORGANIZATION_ID: "org-id",
    LINEAR_OWNER_USER_ID: "owner-id",
    CONDUCTOR_API_KEY: "conductor-key",
    CONDUCTOR_PROJECT_ID: "project-id",
    ROUTING_MARKER_SIGNING_SECRET: SECRET_32,
    TOKEN_ENCRYPTION_KEY: SECRET_HEX,
    PUBLIC_BASE_URL: "https://agent.example.com",
    ...overrides,
  };
}

describe("loadConfig", () => {
  test("parses a complete env and applies defaults", () => {
    const config = loadConfig(validEnv());
    expect(config.linearOauthClientId).toBe("client-id");
    expect(config.port).toBe(3131);
    expect(config.dbPath).toBe("./data/linear-agent.sqlite");
    expect(config.publicBaseUrl).toBe("https://agent.example.com");
    expect(config.conductorBranch).toBeUndefined();
    expect(config.conductorAllowInsecureHttpForTests).toBeFalse();
  });

  test("requires an explicit test-only flag for insecure Conductor doubles", () => {
    const base = loadConfig(
      validEnv({ CONDUCTOR_API_BASE_URL: "http://127.0.0.1:4312" }),
    );
    expect(base.conductorAllowInsecureHttpForTests).toBeFalse();
    const enabled = loadConfig(
      validEnv({
        CONDUCTOR_API_BASE_URL: "http://127.0.0.1:4312",
        CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
      }),
    );
    expect(enabled.conductorAllowInsecureHttpForTests).toBeTrue();
    const remote = loadConfig(
      validEnv({
        CONDUCTOR_API_BASE_URL: "http://api.example.com",
        CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
      }),
    );
    expect(remote.conductorAllowInsecureHttpForTests).toBeFalse();
    const hosted = loadConfig(
      validEnv({
        CONDUCTOR_API_BASE_URL: "https://api.conductor.build",
        CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
      }),
    );
    expect(hosted.conductorAllowInsecureHttpForTests).toBeFalse();
  });

  test("lists every missing required variable", () => {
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
    expect(joined).toContain("LINEAR_OAUTH_CLIENT_ID");
    expect(joined).toContain("LINEAR_OAUTH_CLIENT_SECRET");
    expect(joined).toContain("LINEAR_WEBHOOK_SIGNING_SECRET");
    expect(joined).toContain("LINEAR_ORGANIZATION_ID");
    expect(joined).toContain("LINEAR_OWNER_USER_ID");
    expect(joined).toContain("CONDUCTOR_API_KEY");
    expect(joined).toContain("CONDUCTOR_PROJECT_ID");
    expect(joined).toContain("ROUTING_MARKER_SIGNING_SECRET");
    expect(joined).toContain("TOKEN_ENCRYPTION_KEY");
    expect(joined).toContain("PUBLIC_BASE_URL");
  });

  test("rejects short secrets and non-https public URLs", () => {
    let caught: unknown;
    try {
      loadConfig(
        validEnv({
          ROUTING_MARKER_SIGNING_SECRET: "short",
          TOKEN_ENCRYPTION_KEY: "also-short",
          PUBLIC_BASE_URL: "http://agent.example.com",
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    if (!(caught instanceof ConfigError)) {
      throw new Error("expected ConfigError");
    }
    expect(caught.issues.some((i) => i.includes("ROUTING_MARKER_SIGNING_SECRET"))).toBe(
      true,
    );
    expect(caught.issues.some((i) => i.includes("TOKEN_ENCRYPTION_KEY"))).toBe(true);
    expect(caught.issues.some((i) => i.includes("PUBLIC_BASE_URL"))).toBe(true);
  });

  test("allows http://localhost public base URL", () => {
    const config = loadConfig(validEnv({ PUBLIC_BASE_URL: "http://localhost:3131" }));
    expect(config.publicBaseUrl).toBe("http://localhost:3131");
  });

  test("rejects PORT outside 1–65535", () => {
    let caught: unknown;
    try {
      loadConfig(validEnv({ PORT: "70000" }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    if (!(caught instanceof ConfigError)) {
      throw new Error("expected ConfigError");
    }
    expect(caught.issues.some((issue) => issue.includes("PORT"))).toBe(true);
  });
});
