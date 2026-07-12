import type { Database } from "bun:sqlite";
import { advanceTurnStatus, isTurnStatus } from "../domain/turn-status.ts";
import type { Turn } from "../domain/types.ts";

export type TurnKind = "initial" | "followup";

type TurnRow = {
  id: number;
  organization_id: string;
  agent_session_id: string;
  message_id: string;
  body: string;
  baseline_session_index: number | null;
  status: string;
  kind: string;
  dispatch_started_at: number | null;
  dispatch_not_found_at: number | null;
  sent_at: number | null;
  response_activity_id: string | null;
  completed_at: number | null;
  created_at: number;
  updated_at: number;
};

export type CreatePendingTurnInput = {
  organizationId: string;
  agentSessionId: string;
  messageId: string;
  body: string;
  now: number;
  /** Defaults to `followup`. Initial turns are never deleted by follow-up replace. */
  kind?: TurnKind;
  /**
   * When true (default for follow-ups), replaces any existing unsent pending
   * *follow-up* turn (queue depth 1). Never deletes a pending initial turn.
   * When false, inserts alongside any existing pending rows (used for the
   * initial prompt so an early follow-up stays durable).
   */
  replaceExistingPending?: boolean;
  /**
   * Pending follow-up already captured by an immediate dispatcher. Queue-depth
   * replacement must leave this row intact while replacing any later queued row.
   */
  preservePendingMessageId?: string;
};

export type MarkDispatchingInput = {
  organizationId: string;
  agentSessionId: string;
  messageId: string;
  baselineSessionIndex: number;
  now: number;
};

export type MarkDispatchingResult =
  | { kind: "dispatching"; turn: Turn }
  | { kind: "aborted"; turn: Turn };

export type MarkSentInput = {
  organizationId: string;
  agentSessionId: string;
  messageId: string;
  now: number;
};

export type MarkSentResult =
  | { kind: "sent"; turn: Turn }
  | { kind: "aborted"; turn: Turn };

export type MarkRespondedInput = {
  organizationId: string;
  agentSessionId: string;
  messageId: string;
  responseActivityId: string;
  now: number;
};

export type MarkFailedInput = {
  organizationId: string;
  agentSessionId: string;
  messageId: string;
  now: number;
};

function isTurnKind(value: string): value is TurnKind {
  return value === "initial" || value === "followup";
}

export class TurnsRepository {
  constructor(private readonly db: Database) {}

  /**
   * Queue-depth 1 for follow-ups by default: a newer owner prompt replaces any
   * unsent pending follow-up. Pending initial turns and sent/responded turns
   * are left intact.
   */
  createPendingTurn(input: CreatePendingTurnInput): Turn {
    const kind: TurnKind = input.kind ?? "followup";
    const replaceExisting = input.replaceExistingPending !== false;
    // Join a caller-owned transaction when one is active; own one otherwise.
    const ownsTransaction = !this.db.inTransaction;
    if (ownsTransaction) {
      this.db.exec("BEGIN IMMEDIATE");
    }
    try {
      if (kind === "initial") {
        const existingInitial = this.getPendingInitialTurn(
          input.organizationId,
          input.agentSessionId,
        );
        if (existingInitial !== null) {
          if (ownsTransaction) {
            this.db.exec("COMMIT");
          }
          return existingInitial;
        }
      } else if (replaceExisting) {
        const preservedMessageId = input.preservePendingMessageId ?? null;
        this.db
          .query(
            `
            DELETE FROM turns
            WHERE organization_id = ?
              AND agent_session_id = ?
              AND status = 'pending'
              AND kind = 'followup'
              AND (? IS NULL OR message_id <> ?)
          `,
          )
          .run(
            input.organizationId,
            input.agentSessionId,
            preservedMessageId,
            preservedMessageId,
          );
      }

      this.db
        .query(
          `
          INSERT INTO turns (
            organization_id, agent_session_id, message_id, body, status, kind,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
        `,
        )
        .run(
          input.organizationId,
          input.agentSessionId,
          input.messageId,
          input.body,
          kind,
          input.now,
          input.now,
        );

      const turn = this.getByMessageId(input.messageId);
      if (turn === null) {
        throw new Error("Pending turn insert was not readable");
      }
      if (ownsTransaction) {
        this.db.exec("COMMIT");
      }
      return turn;
    } catch (error) {
      if (ownsTransaction) {
        this.db.exec("ROLLBACK");
      }
      throw error;
    }
  }

  /**
   * pending → dispatching. If the turn was concurrently failed (owner stop) or is
   * otherwise no longer pending, returns `aborted` so the caller skips
   * createMessage without failing the run again.
   */
  markDispatching(input: MarkDispatchingInput): MarkDispatchingResult {
    const current = this.requireTurn(input.messageId);
    if (current.status !== "pending") {
      return { kind: "aborted", turn: current };
    }

    const transition = advanceTurnStatus(current.status, "dispatching");
    if (transition.kind === "rejected") {
      throw new Error(transition.reason);
    }

    const result = this.db
      .query(
        `
        UPDATE turns
        SET status = 'dispatching',
            baseline_session_index = ?,
            dispatch_started_at = ?,
            updated_at = ?
        WHERE message_id = ? AND status = 'pending'
      `,
      )
      .run(input.baselineSessionIndex, input.now, input.now, input.messageId);

    const turn = this.requireTurn(input.messageId);
    if (result.changes === 0) {
      return { kind: "aborted", turn };
    }
    return { kind: "dispatching", turn };
  }

  /** dispatching → sent only after Conductor confirms the message exists. */
  markSent(input: MarkSentInput): MarkSentResult {
    const current = this.requireTurn(input.messageId);
    if (current.status !== "dispatching") {
      return { kind: "aborted", turn: current };
    }

    const transition = advanceTurnStatus(current.status, "sent");
    if (transition.kind === "rejected") {
      throw new Error(transition.reason);
    }

    const result = this.db
      .query(
        `
        UPDATE turns
        SET status = 'sent',
            sent_at = ?,
            dispatch_not_found_at = NULL,
            updated_at = ?
        WHERE message_id = ? AND status = 'dispatching'
      `,
      )
      .run(input.now, input.now, input.messageId);

    const turn = this.requireTurn(input.messageId);
    if (result.changes === 0) {
      return { kind: "aborted", turn };
    }
    return { kind: "sent", turn };
  }

  updateDispatchBaseline(
    messageId: string,
    baselineSessionIndex: number,
    now: number,
  ): Turn {
    this.db
      .query(
        `
        UPDATE turns
        SET baseline_session_index = ?, updated_at = ?
        WHERE message_id = ? AND status = 'dispatching'
      `,
      )
      .run(baselineSessionIndex, now, messageId);
    return this.requireTurn(messageId);
  }

  recordDispatchNotFound(messageId: string, now: number): Turn {
    this.db
      .query(
        `
        UPDATE turns
        SET dispatch_not_found_at = COALESCE(dispatch_not_found_at, ?),
            updated_at = ?
        WHERE message_id = ? AND status = 'dispatching'
      `,
      )
      .run(now, now, messageId);
    return this.requireTurn(messageId);
  }

  resetDispatchNotFound(messageId: string, now: number): Turn {
    this.db
      .query(
        `
        UPDATE turns
        SET dispatch_not_found_at = NULL, updated_at = ?
        WHERE message_id = ? AND status = 'dispatching'
      `,
      )
      .run(now, messageId);
    return this.requireTurn(messageId);
  }

  markResponded(input: MarkRespondedInput): Turn {
    const current = this.requireTurn(input.messageId);
    const transition = advanceTurnStatus(current.status, "responded");
    if (transition.kind === "rejected") {
      throw new Error(transition.reason);
    }

    this.db
      .query(
        `
        UPDATE turns
        SET status = 'responded',
            response_activity_id = ?,
            completed_at = ?,
            updated_at = ?
        WHERE message_id = ? AND status = 'sent'
      `,
      )
      .run(input.responseActivityId, input.now, input.now, input.messageId);

    return this.requireTurn(input.messageId);
  }

  markFailed(input: MarkFailedInput): Turn {
    const current = this.requireTurn(input.messageId);
    const transition = advanceTurnStatus(current.status, "failed");
    if (transition.kind === "rejected") {
      throw new Error(transition.reason);
    }

    this.db
      .query(
        `
        UPDATE turns
        SET status = 'failed',
            completed_at = COALESCE(completed_at, ?),
            updated_at = ?
        WHERE message_id = ? AND status IN ('pending', 'dispatching', 'sent')
      `,
      )
      .run(input.now, input.now, input.messageId);

    return this.requireTurn(input.messageId);
  }

  getActiveTurn(organizationId: string, agentSessionId: string): Turn | null {
    const row = this.db
      .query<TurnRow, [string, string]>(
        `
        SELECT * FROM turns
        WHERE organization_id = ? AND agent_session_id = ? AND status = 'sent'
        ORDER BY created_at DESC
        LIMIT 1
      `,
      )
      .get(organizationId, agentSessionId);

    return row === null ? null : mapTurn(row);
  }

  getInFlightTurn(organizationId: string, agentSessionId: string): Turn | null {
    const row = this.db
      .query<TurnRow, [string, string]>(
        `
        SELECT * FROM turns
        WHERE organization_id = ? AND agent_session_id = ?
          AND status IN ('dispatching', 'sent')
        ORDER BY created_at DESC
        LIMIT 1
      `,
      )
      .get(organizationId, agentSessionId);

    return row === null ? null : mapTurn(row);
  }

  getDispatchingTurn(organizationId: string, agentSessionId: string): Turn | null {
    const row = this.db
      .query<TurnRow, [string, string]>(
        `
        SELECT * FROM turns
        WHERE organization_id = ? AND agent_session_id = ?
          AND status = 'dispatching'
        ORDER BY created_at DESC
        LIMIT 1
      `,
      )
      .get(organizationId, agentSessionId);

    return row === null ? null : mapTurn(row);
  }

  listDispatchingTurns(): Turn[] {
    return this.db
      .query<TurnRow, []>(
        `
        SELECT * FROM turns
        WHERE status = 'dispatching'
        ORDER BY dispatch_started_at ASC, created_at ASC
      `,
      )
      .all()
      .map(mapTurn);
  }

  /**
   * Oldest pending *follow-up* turn. Initial turns are excluded so dispatch
   * never races startInitialTurn's in-flight pending initial.
   */
  getPendingTurn(organizationId: string, agentSessionId: string): Turn | null {
    const row = this.db
      .query<TurnRow, [string, string]>(
        `
        SELECT * FROM turns
        WHERE organization_id = ? AND agent_session_id = ?
          AND status = 'pending' AND kind = 'followup'
        ORDER BY created_at ASC
        LIMIT 1
      `,
      )
      .get(organizationId, agentSessionId);

    return row === null ? null : mapTurn(row);
  }

  getPendingInitialTurn(organizationId: string, agentSessionId: string): Turn | null {
    const row = this.db
      .query<TurnRow, [string, string]>(
        `
        SELECT * FROM turns
        WHERE organization_id = ? AND agent_session_id = ?
          AND status = 'pending' AND kind = 'initial'
        ORDER BY created_at ASC
        LIMIT 1
      `,
      )
      .get(organizationId, agentSessionId);

    return row === null ? null : mapTurn(row);
  }

  /**
   * All pending turns for a run (initial and follow-up), oldest first.
   * Used by owner stop to halt unsent work before it reaches Conductor.
   */
  listPendingTurns(organizationId: string, agentSessionId: string): Turn[] {
    return this.db
      .query<TurnRow, [string, string]>(
        `
        SELECT * FROM turns
        WHERE organization_id = ? AND agent_session_id = ?
          AND status = 'pending'
        ORDER BY created_at ASC
      `,
      )
      .all(organizationId, agentSessionId)
      .map(mapTurn);
  }

  getByMessageId(messageId: string): Turn | null {
    const row = this.db
      .query<TurnRow, [string]>("SELECT * FROM turns WHERE message_id = ?")
      .get(messageId);
    return row === null ? null : mapTurn(row);
  }

  private requireTurn(messageId: string): Turn {
    const turn = this.getByMessageId(messageId);
    if (turn === null) {
      throw new Error(`Turn not found for message_id ${messageId}`);
    }
    return turn;
  }
}

function mapTurn(row: TurnRow): Turn {
  if (!isTurnStatus(row.status)) {
    throw new Error(`Corrupt turns.status value: ${row.status}`);
  }
  if (!isTurnKind(row.kind)) {
    throw new Error(`Corrupt turns.kind value: ${row.kind}`);
  }

  return {
    id: row.id,
    organizationId: row.organization_id,
    agentSessionId: row.agent_session_id,
    messageId: row.message_id,
    body: row.body,
    baselineSessionIndex: row.baseline_session_index,
    status: row.status,
    dispatchStartedAt: row.dispatch_started_at,
    dispatchNotFoundAt: row.dispatch_not_found_at,
    sentAt: row.sent_at,
    responseActivityId: row.response_activity_id,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
