import type { Database } from "bun:sqlite";
import { advancePhase, isPhase, type Phase } from "../domain/phase.ts";
import type { Run, RunClaim } from "../domain/types.ts";

type RunRow = {
  organization_id: string;
  agent_session_id: string;
  phase: string;
  owner_linear_user_id: string;
  owner_conductor_user_id: string;
  workspace_id: string | null;
  conductor_session_id: string | null;
  conductor_deep_link: string | null;
  issue_id: string | null;
  issue_identifier: string | null;
  prompt_context: string | null;
  create_calls: number;
  failure_message: string | null;
  created_at: number;
  updated_at: number;
};

export type ClaimRunInput = {
  organizationId: string;
  agentSessionId: string;
  ownerLinearUserId: string;
  ownerConductorUserId: string;
  promptContext: string | null;
  issueId: string | null;
  issueIdentifier: string | null;
  now: number;
};

export type AdvanceRunPhaseResult =
  | { kind: "advanced"; run: Run }
  | { kind: "rejected"; run: Run; reason: string }
  | { kind: "missing" };

export type ReserveWorkspaceCreateResult =
  | { kind: "reserved"; run: Run }
  | { kind: "lost-race"; run: Run }
  | { kind: "terminal"; run: Run };
export class RunsRepository {
  constructor(private readonly db: Database) {}

  /**
   * Insert phase=`claimed` under BEGIN IMMEDIATE so concurrent webhook
   * deliveries serialize on the same (org, session) key before any network I/O.
   */
  claimRun(input: ClaimRunInput): RunClaim {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.getRun(input.organizationId, input.agentSessionId);
      if (existing !== null) {
        this.db.exec("COMMIT");
        if (
          existing.ownerLinearUserId === input.ownerLinearUserId &&
          existing.ownerConductorUserId === input.ownerConductorUserId
        ) {
          return { kind: "existing", run: existing };
        }
        return { kind: "owner-conflict", run: existing };
      }

      this.db
        .query(
          `
          INSERT INTO runs (
            organization_id, agent_session_id, phase,
            owner_linear_user_id, owner_conductor_user_id,
            prompt_context, issue_id, issue_identifier, created_at, updated_at
          ) VALUES (?, ?, 'claimed', ?, ?, ?, ?, ?, ?, ?)
        `,
        )
        .run(
          input.organizationId,
          input.agentSessionId,
          input.ownerLinearUserId,
          input.ownerConductorUserId,
          input.promptContext,
          input.issueId,
          input.issueIdentifier,
          input.now,
          input.now,
        );

      const inserted = this.getRun(input.organizationId, input.agentSessionId);
      if (inserted === null) {
        throw new Error("Run insert was not readable after claim");
      }
      this.db.exec("COMMIT");
      return { kind: "new", run: inserted };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getRun(organizationId: string, agentSessionId: string): Run | null {
    const row = this.db
      .query<RunRow, [string, string]>(
        `
        SELECT * FROM runs
        WHERE organization_id = ? AND agent_session_id = ?
      `,
      )
      .get(organizationId, agentSessionId);

    if (row === null) {
      return null;
    }
    return mapRun(row);
  }

  advanceRunPhase(
    organizationId: string,
    agentSessionId: string,
    next: Phase,
    now: number,
  ): AdvanceRunPhaseResult {
    const current = this.getRun(organizationId, agentSessionId);
    if (current === null) {
      return { kind: "missing" };
    }

    const transition = advancePhase(current.phase, next);
    if (transition.kind === "rejected") {
      return { kind: "rejected", run: current, reason: transition.reason };
    }

    this.db
      .query(
        `
        UPDATE runs
        SET phase = ?, updated_at = ?
        WHERE organization_id = ? AND agent_session_id = ? AND phase = ?
      `,
      )
      .run(next, now, organizationId, agentSessionId, current.phase);

    const updated = this.getRun(organizationId, agentSessionId);
    if (updated === null) {
      throw new Error("Run disappeared during phase advance");
    }
    return { kind: "advanced", run: updated };
  }

  recordProvisionedTarget(
    organizationId: string,
    agentSessionId: string,
    workspaceId: string,
    conductorSessionId: string,
    conductorDeepLink: string,
    now: number,
  ): Run {
    this.db
      .query(
        `
        UPDATE runs
        SET workspace_id = ?,
            conductor_session_id = ?,
            conductor_deep_link = ?,
            updated_at = ?
        WHERE organization_id = ? AND agent_session_id = ?
      `,
      )
      .run(
        workspaceId,
        conductorSessionId,
        conductorDeepLink,
        now,
        organizationId,
        agentSessionId,
      );

    const run = this.getRun(organizationId, agentSessionId);
    if (run === null) {
      throw new Error("Run not found when recording provisioned target");
    }
    return run;
  }

  incrementCreateCalls(organizationId: string, agentSessionId: string, now: number): Run {
    this.db
      .query(
        `
        UPDATE runs
        SET create_calls = create_calls + 1, updated_at = ?
        WHERE organization_id = ? AND agent_session_id = ?
      `,
      )
      .run(now, organizationId, agentSessionId);

    const run = this.getRun(organizationId, agentSessionId);
    if (run === null) {
      throw new Error("Run not found when incrementing create_calls");
    }
    return run;
  }

  /**
   * Atomically claim the workspace-create slot (create_calls 0→1 while unbound
   * and non-terminal). Concurrent provisioners lose the race; owner-stop /
   * failure during recovery yields `terminal` so createWorkspace is never called.
   */
  tryReserveWorkspaceCreate(
    organizationId: string,
    agentSessionId: string,
    now: number,
  ): ReserveWorkspaceCreateResult {
    const result = this.db
      .query(
        `
        UPDATE runs
        SET create_calls = create_calls + 1, updated_at = ?
        WHERE organization_id = ?
          AND agent_session_id = ?
          AND workspace_id IS NULL
          AND create_calls = 0
          AND phase NOT IN ('failed', 'ambiguous')
      `,
      )
      .run(now, organizationId, agentSessionId);

    const run = this.getRun(organizationId, agentSessionId);
    if (run === null) {
      throw new Error("Run not found when reserving workspace create");
    }
    if (result.changes === 1) {
      return { kind: "reserved", run };
    }
    if (run.phase === "failed" || run.phase === "ambiguous") {
      return { kind: "terminal", run };
    }
    return { kind: "lost-race", run };
  }

  failRun(
    organizationId: string,
    agentSessionId: string,
    failureMessage: string,
    now: number,
  ): AdvanceRunPhaseResult {
    const current = this.getRun(organizationId, agentSessionId);
    if (current === null) {
      return { kind: "missing" };
    }

    const transition = advancePhase(current.phase, "failed");
    if (transition.kind === "rejected") {
      return { kind: "rejected", run: current, reason: transition.reason };
    }

    this.db
      .query(
        `
        UPDATE runs
        SET phase = 'failed',
            failure_message = COALESCE(failure_message, ?),
            updated_at = ?
        WHERE organization_id = ? AND agent_session_id = ? AND phase = ?
      `,
      )
      .run(failureMessage, now, organizationId, agentSessionId, current.phase);

    const updated = this.getRun(organizationId, agentSessionId);
    if (updated === null) {
      throw new Error("Run disappeared during failRun");
    }
    return { kind: "advanced", run: updated };
  }

  /**
   * Mark a run ambiguous after a crash in the create-response-before-persist
   * window (`create_calls > 0` and no workspace id). Never auto-retried.
   */
  markAmbiguous(
    organizationId: string,
    agentSessionId: string,
    now: number,
  ): AdvanceRunPhaseResult {
    const current = this.getRun(organizationId, agentSessionId);
    if (current === null) {
      return { kind: "missing" };
    }

    if (current.createCalls <= 0 || current.workspaceId !== null) {
      return {
        kind: "rejected",
        run: current,
        reason:
          "Ambiguous requires create_calls > 0 and a null workspace_id (create window)",
      };
    }

    const transition = advancePhase(current.phase, "ambiguous");
    if (transition.kind === "rejected") {
      return { kind: "rejected", run: current, reason: transition.reason };
    }

    this.db
      .query(
        `
        UPDATE runs
        SET phase = 'ambiguous', updated_at = ?
        WHERE organization_id = ? AND agent_session_id = ? AND phase = ?
          AND create_calls > 0 AND workspace_id IS NULL
      `,
      )
      .run(now, organizationId, agentSessionId, current.phase);

    const updated = this.getRun(organizationId, agentSessionId);
    if (updated === null) {
      throw new Error("Run disappeared during markAmbiguous");
    }
    return { kind: "advanced", run: updated };
  }

  listRunsByPhase(phase: Phase): Run[] {
    return this.db
      .query<RunRow, [string]>(
        "SELECT * FROM runs WHERE phase = ? ORDER BY created_at ASC",
      )
      .all(phase)
      .map(mapRun);
  }
}

function mapRun(row: RunRow): Run {
  if (!isPhase(row.phase)) {
    throw new Error(`Corrupt runs.phase value: ${row.phase}`);
  }

  return {
    organizationId: row.organization_id,
    agentSessionId: row.agent_session_id,
    phase: row.phase,
    ownerLinearUserId: row.owner_linear_user_id,
    ownerConductorUserId: row.owner_conductor_user_id,
    workspaceId: row.workspace_id,
    conductorSessionId: row.conductor_session_id,
    conductorDeepLink: row.conductor_deep_link,
    issueId: row.issue_id,
    issueIdentifier: row.issue_identifier,
    promptContext: row.prompt_context,
    createCalls: row.create_calls,
    failureMessage: row.failure_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
