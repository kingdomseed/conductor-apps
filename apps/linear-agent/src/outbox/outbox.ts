import type { Database } from "bun:sqlite";

export type OutboxKind = "thought" | "external_link" | "response" | "error" | "rejection";

export type OutboxItem = {
  id: number;
  organizationId: string;
  agentSessionId: string;
  kind: OutboxKind;
  externalId: string;
  payloadJson: string;
  attempts: number;
  nextAttemptAt: number;
  deadLetteredAt: number | null;
  reportedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export type EnsureOutboxItemInput = {
  organizationId: string;
  agentSessionId: string;
  kind: OutboxKind;
  externalId: string;
  payloadJson: string;
  now: number;
};

export type EnsureOutboxItemResult =
  | { kind: "inserted"; item: OutboxItem }
  | { kind: "existing"; item: OutboxItem };

type OutboxRow = {
  id: number;
  organization_id: string;
  agent_session_id: string;
  kind: string;
  external_id: string;
  payload_json: string;
  attempts: number;
  next_attempt_at: number;
  dead_lettered_at: number | null;
  reported_at: number | null;
  created_at: number;
  updated_at: number;
};

const OUTBOX_KINDS: ReadonlySet<string> = new Set([
  "thought",
  "external_link",
  "response",
  "error",
  "rejection",
]);

export function isOutboxKind(value: string): value is OutboxKind {
  return OUTBOX_KINDS.has(value);
}

/** Default base delay (ms) for exponential backoff: base * 2^attempts. */
export const OUTBOX_BACKOFF_BASE_MS = 1_000;

/** Cap on backoff delay between attempts. */
export const OUTBOX_BACKOFF_MAX_MS = 15 * 60 * 1_000;

/** Attempts before dead-lettering (inclusive of the failing attempt). */
export const OUTBOX_MAX_ATTEMPTS = 8;

export function computeNextAttemptAt(
  attemptsAfterIncrement: number,
  now: number,
  baseMs: number = OUTBOX_BACKOFF_BASE_MS,
  maxMs: number = OUTBOX_BACKOFF_MAX_MS,
): number {
  const exponent = Math.max(0, attemptsAfterIncrement - 1);
  const delay = Math.min(maxMs, baseMs * 2 ** exponent);
  return now + delay;
}

export class OutboxRepository {
  constructor(private readonly db: Database) {}

  /**
   * Idempotent insert keyed by preallocated `external_id`. Duplicate ensures
   * return the durable row without changing payload or counters.
   */
  ensureOutboxItem(input: EnsureOutboxItemInput): EnsureOutboxItemResult {
    const result = this.db
      .query(
        `
        INSERT OR IGNORE INTO outbox (
          organization_id, agent_session_id, kind, external_id, payload_json,
          attempts, next_attempt_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
      `,
      )
      .run(
        input.organizationId,
        input.agentSessionId,
        input.kind,
        input.externalId,
        input.payloadJson,
        input.now,
        input.now,
        input.now,
      );

    const item = this.getByExternalId(input.externalId);
    if (item === null) {
      throw new Error("Outbox item missing after ensure");
    }

    return result.changes === 1 ? { kind: "inserted", item } : { kind: "existing", item };
  }

  markReported(externalId: string, now: number): OutboxItem {
    this.db
      .query(
        `
        UPDATE outbox
        SET reported_at = COALESCE(reported_at, ?), updated_at = ?
        WHERE external_id = ?
      `,
      )
      .run(now, now, externalId);

    const item = this.getByExternalId(externalId);
    if (item === null) {
      throw new Error(`Outbox item not found for external_id ${externalId}`);
    }
    return item;
  }

  listPending(now: number, limit: number = 50): OutboxItem[] {
    return this.db
      .query<OutboxRow, [number, number]>(
        `
        SELECT * FROM outbox
        WHERE reported_at IS NULL
          AND dead_lettered_at IS NULL
          AND next_attempt_at <= ?
        ORDER BY next_attempt_at ASC, id ASC
        LIMIT ?
      `,
      )
      .all(now, limit)
      .map(mapOutbox);
  }

  /**
   * Return the due head of each session lane. A retrying head blocks later
   * items in that lane until it is reported or dead-lettered.
   */
  listDispatchable(now: number, limit: number = 50): OutboxItem[] {
    return this.db
      .query<OutboxRow, [number, number]>(
        `
        SELECT candidate.* FROM outbox AS candidate
        WHERE candidate.reported_at IS NULL
          AND candidate.dead_lettered_at IS NULL
          AND candidate.next_attempt_at <= ?
          AND NOT EXISTS (
            SELECT 1 FROM outbox AS earlier
            WHERE earlier.organization_id = candidate.organization_id
              AND earlier.agent_session_id = candidate.agent_session_id
              AND earlier.id < candidate.id
              AND earlier.reported_at IS NULL
              AND earlier.dead_lettered_at IS NULL
          )
        ORDER BY candidate.next_attempt_at ASC, candidate.id ASC
        LIMIT ?
      `,
      )
      .all(now, limit)
      .map(mapOutbox);
  }

  recordAttempt(externalId: string, now: number): OutboxItem {
    const current = this.getByExternalId(externalId);
    if (current === null) {
      throw new Error(`Outbox item not found for external_id ${externalId}`);
    }

    const attempts = current.attempts + 1;
    const nextAttemptAt = computeNextAttemptAt(attempts, now);

    this.db
      .query(
        `
        UPDATE outbox
        SET attempts = ?, next_attempt_at = ?, updated_at = ?
        WHERE external_id = ?
      `,
      )
      .run(attempts, nextAttemptAt, now, externalId);

    const updated = this.getByExternalId(externalId);
    if (updated === null) {
      throw new Error("Outbox item disappeared during recordAttempt");
    }
    return updated;
  }

  deadLetter(externalId: string, now: number): OutboxItem {
    this.db
      .query(
        `
        UPDATE outbox
        SET dead_lettered_at = COALESCE(dead_lettered_at, ?), updated_at = ?
        WHERE external_id = ?
      `,
      )
      .run(now, now, externalId);

    const item = this.getByExternalId(externalId);
    if (item === null) {
      throw new Error(`Outbox item not found for external_id ${externalId}`);
    }
    return item;
  }

  listDeadLettered(): OutboxItem[] {
    return this.db
      .query<OutboxRow, []>(
        `
        SELECT * FROM outbox
        WHERE dead_lettered_at IS NOT NULL
        ORDER BY dead_lettered_at ASC, id ASC
      `,
      )
      .all()
      .map(mapOutbox);
  }

  countDeadLettered(): number {
    const row = this.db
      .query<{ count: number }, []>(
        "SELECT COUNT(*) AS count FROM outbox WHERE dead_lettered_at IS NOT NULL",
      )
      .get();
    return row?.count ?? 0;
  }

  getByExternalId(externalId: string): OutboxItem | null {
    const row = this.db
      .query<OutboxRow, [string]>("SELECT * FROM outbox WHERE external_id = ?")
      .get(externalId);
    return row === null ? null : mapOutbox(row);
  }
}

function mapOutbox(row: OutboxRow): OutboxItem {
  if (!isOutboxKind(row.kind)) {
    throw new Error(`Corrupt outbox.kind value: ${row.kind}`);
  }

  return {
    id: row.id,
    organizationId: row.organization_id,
    agentSessionId: row.agent_session_id,
    kind: row.kind,
    externalId: row.external_id,
    payloadJson: row.payload_json,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    deadLetteredAt: row.dead_lettered_at,
    reportedAt: row.reported_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
