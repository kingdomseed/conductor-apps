import { describe, expect, test } from "bun:test";
import {
  deterministicUuid,
  rejectionActivityId,
  responseActivityId,
  thoughtActivityId,
} from "../../src/runs/writeback.ts";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("deterministicUuid", () => {
  test("emits stable UUID v4-shaped ids", () => {
    const first = deterministicUuid("seed-a");
    const second = deterministicUuid("seed-a");
    const other = deterministicUuid("seed-b");
    expect(first).toBe(second);
    expect(first).not.toBe(other);
    expect(first).toMatch(UUID_V4);
    expect(other).toMatch(UUID_V4);
  });

  test("rejection / response / thought helpers are stable and v4-shaped", () => {
    expect(rejectionActivityId("org", "created:sess")).toMatch(UUID_V4);
    expect(rejectionActivityId("org", "created:sess")).toBe(
      rejectionActivityId("org", "created:sess"),
    );
    expect(responseActivityId("msg-1")).toMatch(UUID_V4);
    expect(responseActivityId("msg-1")).toBe(responseActivityId("msg-1"));
    expect(thoughtActivityId("org", "sess")).toMatch(UUID_V4);
    expect(thoughtActivityId("org", "sess")).toBe(thoughtActivityId("org", "sess"));
  });
});
