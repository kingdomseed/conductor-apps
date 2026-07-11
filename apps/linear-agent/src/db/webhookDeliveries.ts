import type { Database } from "bun:sqlite";

export type DeliveryCapture = {
  organizationId: string | null;
  agentSessionId: string | null;
  action: string | null;
  deliveryId: string | null;
  webhookId: string | null;
  rawSha256: string;
  signature: string | null;
  headerTimestamp: string | null;
  bodyTimestamp: number | null;
  receivedAt: number;
  signatureValid: boolean;
  timestampFresh: boolean;
};

export class WebhookDeliveriesRepository {
  constructor(private readonly db: Database) {}

  capture(capture: DeliveryCapture): number {
    const result = this.db
      .query(
        `
        INSERT INTO webhook_deliveries (
          organization_id, agent_session_id, action, delivery_id, webhook_id,
          raw_sha256, signature, header_timestamp, body_timestamp, received_at,
          signature_valid, timestamp_fresh
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        capture.organizationId,
        capture.agentSessionId,
        capture.action,
        capture.deliveryId,
        capture.webhookId,
        capture.rawSha256,
        capture.signature,
        capture.headerTimestamp,
        capture.bodyTimestamp,
        capture.receivedAt,
        capture.signatureValid ? 1 : 0,
        capture.timestampFresh ? 1 : 0,
      );

    return Number(result.lastInsertRowid);
  }

  finish(id: number, outcome: string, responseStatus: number): void {
    this.db
      .query(
        `
        UPDATE webhook_deliveries
        SET outcome = ?, response_status = ?
        WHERE id = ?
      `,
      )
      .run(outcome, responseStatus, id);
  }
}
