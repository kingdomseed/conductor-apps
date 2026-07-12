import { describe, expect, test } from "bun:test";
import { loadRemoteConfig } from "../src/config.ts";

const keyEnv = { CONDUCTOR_API_KEY: "test-key" };
const options = { json: false, debug: false };

describe("remote configuration boundary", () => {
  test("validates option-supplied request timeouts", () => {
    for (const requestTimeoutMs of [0, -1, Number.POSITIVE_INFINITY, 1.5]) {
      expect(() => loadRemoteConfig(keyEnv, { ...options, requestTimeoutMs })).toThrow(
        "positive integer",
      );
    }
  });

  test("uses parsed protocols and restricts insecure mode to loopback", () => {
    expect(
      loadRemoteConfig(keyEnv, { ...options, apiUrl: "HTTPS://example.com/" }).baseUrl,
    ).toBe("https://example.com");
    expect(() =>
      loadRemoteConfig(
        {
          ...keyEnv,
          CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
        },
        { ...options, apiUrl: "http://example.com" },
      ),
    ).toThrow("explicit loopback tests");
    expect(
      loadRemoteConfig(
        {
          ...keyEnv,
          CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
        },
        { ...options, apiUrl: "http://127.0.0.1:4312" },
      ).allowInsecureHttpForTests,
    ).toBeTrue();
    expect(() =>
      loadRemoteConfig(keyEnv, {
        ...options,
        apiUrl: "https://example.com/path?apiKey=secret",
      }),
    ).toThrow("origin without path");
  });
});
