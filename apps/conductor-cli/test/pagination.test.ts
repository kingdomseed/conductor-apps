import { describe, expect, test } from "bun:test";
import { MAX_ALL_ITEMS } from "../src/constants.ts";
import { listWithAll } from "../src/pagination.ts";

describe("bounded --all pagination", () => {
  test("trusts typed pages but rejects pagination that cannot make progress", async () => {
    await expect(
      listWithAll({ all: true }, async () => ({ data: [], hasMore: true })),
    ).rejects.toMatchObject({ code: "schema_drift" });
  });

  test("allows a small page limit to traverse more than 100 pages", async () => {
    let calls = 0;
    const result = await listWithAll({ all: true, limit: 1 }, async ({ offset }) => {
      calls += 1;
      const currentOffset = offset ?? 0;
      return {
        data: [{ id: currentOffset }],
        hasMore: currentOffset < 100,
        offset: currentOffset,
      };
    });

    expect(calls).toBe(101);
    expect(result.data.slice(0, 3)).toEqual([{ id: 0 }, { id: 1 }, { id: 2 }]);
    expect(result.hasMore).toBe(false);
    expect(result.offset).toBe(0);
    expect(result.data).toHaveLength(101);
  });

  test("allows exactly 10,000 one-item pages and rejects evidence of another item", async () => {
    let exactCalls = 0;
    const exact = await listWithAll({ all: true, limit: 1 }, async ({ offset }) => {
      exactCalls += 1;
      const currentOffset = offset ?? 0;
      return {
        data: [currentOffset],
        hasMore: currentOffset + 1 < MAX_ALL_ITEMS,
        offset: currentOffset,
      };
    });
    expect(exactCalls).toBe(MAX_ALL_ITEMS);
    expect(exact.data).toHaveLength(MAX_ALL_ITEMS);

    let overflowCalls = 0;
    await expect(
      listWithAll({ all: true, limit: 1 }, async ({ offset }) => {
        overflowCalls += 1;
        return { data: [offset ?? 0], hasMore: true, offset: offset ?? 0 };
      }),
    ).rejects.toMatchObject({ code: "pagination_limit_exceeded" });
    expect(overflowCalls).toBe(MAX_ALL_ITEMS);

    await expect(
      listWithAll({ all: true }, async ({ offset }) =>
        offset === 0
          ? { data: Array.from({ length: MAX_ALL_ITEMS - 1 }), hasMore: true, offset }
          : { data: ["extra-one", "extra-two"], hasMore: false, offset },
      ),
    ).rejects.toMatchObject({ code: "pagination_limit_exceeded" });
  });
});
