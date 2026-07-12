import {
  ConductorApiError,
  ConductorSchemaError,
} from "@conductor-apps/conductor-client";

/** Retry only transport failures, throttling, and server-side API failures. */
export function isRetryableConductorReadError(error: unknown): boolean {
  if (error instanceof ConductorSchemaError) {
    return false;
  }
  if (error instanceof ConductorApiError) {
    return error.status === null || error.status === 429 || error.status >= 500;
  }
  // Fetch reports connection resets and similar transport failures as TypeError.
  return error instanceof TypeError;
}
