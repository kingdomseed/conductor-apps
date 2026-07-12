import cliPackage from "../package.json" with { type: "json" };

export const CLI_NAME = "conductor-cloud";
export const CLI_VERSION = cliPackage.version;
export const DEFAULT_API_URL = "https://api.conductor.build";
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_WAIT_TIMEOUT_MS = 30 * 60 * 1_000;
export const DEFAULT_POLL_INTERVAL_MS = 2_000;
export const MAX_ALL_ITEMS = 10_000;
export const MAX_ALL_PAGES = 100;

export const EXIT_CODES = {
  success: 0,
  internal: 1,
  usage: 2,
  notFound: 3,
  auth: 4,
  api: 5,
  conflict: 6,
  rateLimit: 7,
  network: 8,
  configuration: 10,
  interrupted: 130,
} satisfies Record<string, number>;
