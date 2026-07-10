import type { Database } from "bun:sqlite";

export class OauthStatesRepository {
  constructor(private readonly db: Database) {}

  /**
   * Persist a fresh OAuth state, opportunistically pruning consumed rows and
   * rows older than maxAgeMs relative to createdAt.
   */
  save(state: string, createdAt: number, maxAgeMs: number): void {
    this.db
      .query(
        `
        DELETE FROM oauth_states
        WHERE consumed_at IS NOT NULL
           OR created_at < ?
      `,
      )
      .run(createdAt - maxAgeMs);

    this.db
      .query("INSERT INTO oauth_states (state, created_at) VALUES (?, ?)")
      .run(state, createdAt);
  }

  /**
   * Single-use consume under BEGIN IMMEDIATE. Returns true only when the state
   * exists, is unconsumed, and is within maxAgeMs of created_at.
   */
  consume(state: string, now: number, maxAgeMs: number): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .query<{ created_at: number; consumed_at: number | null }, [string]>(
          "SELECT created_at, consumed_at FROM oauth_states WHERE state = ?",
        )
        .get(state);

      const valid =
        row !== null &&
        row.consumed_at === null &&
        now - row.created_at >= 0 &&
        now - row.created_at <= maxAgeMs;

      if (valid) {
        this.db
          .query("UPDATE oauth_states SET consumed_at = ? WHERE state = ?")
          .run(now, state);
      }

      this.db.exec("COMMIT");
      return valid;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
