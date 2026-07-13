import { MAX_ALL_ITEMS } from "./constants.ts";
import { CliError } from "./errors.ts";

export type ListPage<Item = unknown> = {
  data: Item[];
  hasMore: boolean;
  offset?: number | undefined;
};

export type ListOptions = {
  limit?: number;
  offset?: number;
  all?: boolean;
};

export async function listWithAll<Item>(
  options: ListOptions,
  fetchPage: (input: { limit?: number; offset?: number }) => Promise<ListPage<Item>>,
): Promise<ListPage<Item>> {
  if (options.all !== true) {
    return fetchPage(optionalPageInput(options.limit, options.offset));
  }
  const data: Item[] = [];
  let offset = options.offset ?? 0;
  while (data.length < MAX_ALL_ITEMS) {
    const remaining = MAX_ALL_ITEMS - data.length;
    const requested = options.limit ?? 100;
    const limit = Math.min(requested, remaining);
    const page = await fetchPage({ limit, offset });
    if (page.data.length > remaining) {
      throw paginationLimitExceeded();
    }
    data.push(...page.data);
    if (!page.hasMore) {
      return { ...page, data, offset: options.offset ?? 0, hasMore: false };
    }
    if (page.data.length === 0) {
      throw invalidPage("received an empty page with hasMore=true");
    }
    offset += page.data.length;
  }
  throw paginationLimitExceeded();
}

function paginationLimitExceeded(): CliError {
  return new CliError(`--all exceeded the safety bound of ${MAX_ALL_ITEMS} items.`, {
    kind: "api",
    code: "pagination_limit_exceeded",
    exitCode: 5,
  });
}

function optionalPageInput(
  limit?: number,
  offset?: number,
): {
  limit?: number;
  offset?: number;
} {
  return {
    ...(limit === undefined ? {} : { limit }),
    ...(offset === undefined ? {} : { offset }),
  };
}

function invalidPage(detail: string): CliError {
  return new CliError("The Conductor API returned an invalid pagination response.", {
    kind: "api",
    code: "schema_drift",
    exitCode: 5,
    debugMessage: detail,
  });
}
