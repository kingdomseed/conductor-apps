import { describe, expect, test } from "bun:test";
import {
  buildRoutingUrl,
  isAllowedConductorRedirect,
  RoutingMarkerError,
  verifyRoutingUrl,
} from "../../src/routing/marker.ts";

const SECRET = "routing-marker-signing-secret-32bytes!!";
const PUBLIC_BASE = "https://agent.example.com";

const payload = {
  version: 1 as const,
  organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  agentSessionId: "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  workspaceId: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  sessionId: "cs-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  ownerLinearUserId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  ownerConductorUserId: "cu-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
};

describe("routing marker", () => {
  test("build + verify round-trip", () => {
    const url = buildRoutingUrl({
      publicBaseUrl: PUBLIC_BASE,
      signingSecret: SECRET,
      payload,
    });
    expect(url.startsWith(`${PUBLIC_BASE}/open?`)).toBe(true);

    const verified = verifyRoutingUrl({
      value: url,
      publicBaseUrl: PUBLIC_BASE,
      signingSecret: SECRET,
    });
    expect(verified).toEqual(payload);
  });

  test("rejects tampered signature", () => {
    const url = new URL(
      buildRoutingUrl({
        publicBaseUrl: PUBLIC_BASE,
        signingSecret: SECRET,
        payload,
      }),
    );
    url.searchParams.set("signature", "ab".repeat(32));
    expect(() =>
      verifyRoutingUrl({
        value: url,
        publicBaseUrl: PUBLIC_BASE,
        signingSecret: SECRET,
      }),
    ).toThrow(RoutingMarkerError);
  });

  test("rejects wrong origin", () => {
    const url = buildRoutingUrl({
      publicBaseUrl: PUBLIC_BASE,
      signingSecret: SECRET,
      payload,
    }).replace(PUBLIC_BASE, "https://evil.example.com");
    expect(() =>
      verifyRoutingUrl({
        value: url,
        publicBaseUrl: PUBLIC_BASE,
        signingSecret: SECRET,
      }),
    ).toThrow(RoutingMarkerError);
  });

  test("isAllowedConductorRedirect allowlist", () => {
    expect(isAllowedConductorRedirect(new URL("conductor://open/ws-1"))).toBe(true);
    expect(isAllowedConductorRedirect(new URL("https://conductor.build/w/1"))).toBe(true);
    expect(isAllowedConductorRedirect(new URL("https://app.conductor.build/w/1"))).toBe(
      true,
    );
    expect(isAllowedConductorRedirect(new URL("https://evil.example.com/w"))).toBe(false);
    expect(
      isAllowedConductorRedirect(new URL("https://conductor.build.evil.com/w")),
    ).toBe(false);
    expect(isAllowedConductorRedirect(new URL("http://conductor.build/w"))).toBe(false);
    expect(isAllowedConductorRedirect(new URL("javascript:alert(1)"))).toBe(false);
  });
});
