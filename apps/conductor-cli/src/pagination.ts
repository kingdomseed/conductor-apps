import { MAX_ALL_ITEMS } from "./constants.ts";
import { CliError } from "./errors.ts";
import { isRecord } from "./output.ts";

export type ParsedPage = {
  data: unknown[];
  hasMore: boolean;
  offset?: number;
  raw: Record<string, unknown>;
};

export type ListOptions = {
  limit?: number;
  offset?: number;
  all?: boolean;
};

export function parsePage(value: unknown): ParsedPage {
  if (
    !isRecord(value) ||
    !Array.isArray(value.data) ||
    typeof value.hasMore !== "boolean"
  ) {
    throw invalidPage("expected data array and hasMore boolean");
  }
  const offset = value.offset;
  if (offset !== undefined && (typeof offset !== "number" || !Number.isFinite(offset))) {
    throw invalidPage("offset must be a finite number when present");
  }
  return {
    data: value.data,
    hasMore: value.hasMore,
    raw: value,
    ...(offset === undefined ? {} : { offset }),
  };
}

export async function listWithAll(
  options: ListOptions,
  fetchPage: (input: { limit?: number; offset?: number }) => Promise<unknown>,
): Promise<unknown> {
  if (options.all !== true) {
    return fetchPage(optionalPageInput(options.limit, options.offset));
  }
  const data: unknown[] = [];
  let offset = options.offset ?? 0;
  while (data.length < MAX_ALL_ITEMS) {
    const remaining = MAX_ALL_ITEMS - data.length;
    const requested = options.limit ?? 100;
    const limit = Math.min(requested, remaining);
    const page = parsePage(await fetchPage({ limit, offset }));
    if (page.data.length > remaining) {
      throw paginationLimitExceeded();
    }
    data.push(...page.data);
    if (!page.hasMore) {
      return { ...page.raw, data, offset: options.offset ?? 0, hasMore: false };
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
