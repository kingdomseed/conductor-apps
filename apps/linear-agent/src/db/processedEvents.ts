import type { Database } from "bun:sqlite";

export class ProcessedEventsRepository {
  constructor(private readonly db: Database) {}

  getOutcome(organizationId: string, eventKey: string): string | null {
    const row = this.db
      .query<{ outcome: string }, [string, string]>(
        `
        SELECT outcome FROM processed_events
        WHERE organization_id = ? AND event_key = ?
      `,
      )
      .get(organizationId, eventKey);

    return row?.outcome ?? null;
  }

  /** First write wins — duplicate deliveries keep the original outcome. */
  saveOutcome(
    organizationId: string,
    eventKey: string,
    outcome: string,
    now: number,
  ): void {
    this.db
      .query(
        `
        INSERT OR IGNORE INTO processed_events (
          organization_id, event_key, outcome, processed_at
        ) VALUES (?, ?, ?, ?)
      `,
      )
      .run(organizationId, eventKey, outcome, now);
  }
}
