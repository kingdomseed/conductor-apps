import { describe, expect, test } from "bun:test";
import { MAX_ALL_ITEMS } from "../src/constants.ts";
import { listWithAll, parsePage } from "../src/pagination.ts";

describe("bounded --all pagination", () => {
  test("preserves an omitted offset and rejects invalid offsets", () => {
    const withoutOffset = { data: [], hasMore: false };
    const parsed = parsePage(withoutOffset);
    expect(parsed).toEqual({ data: [], hasMore: false, raw: withoutOffset });
    expect(Object.hasOwn(parsed, "offset")).toBeFalse();
    for (const offset of ["0", Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => parsePage({ data: [], hasMore: false, offset })).toThrow(
        "invalid pagination response",
      );
    }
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
    const page = parsePage(result);
    expect(page.data.slice(0, 3)).toEqual([{ id: 0 }, { id: 1 }, { id: 2 }]);
    expect(page.hasMore).toBe(false);
    expect(page.offset).toBe(0);
    expect(page.data).toHaveLength(101);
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
    expect(parsePage(exact).data).toHaveLength(MAX_ALL_ITEMS);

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
