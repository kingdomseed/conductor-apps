import type { Database } from "bun:sqlite";
import { decryptToken, encryptToken } from "../crypto/tokens.ts";

export type Installation = {
  organizationId: string;
  organizationName: string;
  appUserId: string;
  appUserName: string;
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  scopes: string;
  expiresAt: number | null;
  installedAt: number;
  updatedAt: number;
};

export type InstallationTokens = {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  scopes: string;
  expiresAt: number | null;
};

export type InstallationIdentity = {
  organizationId: string;
  organizationName: string;
  appUserId: string;
  appUserName: string;
};

type InstallationRow = {
  organization_id: string;
  organization_name: string;
  app_user_id: string;
  app_user_name: string;
  access_token: string;
  refresh_token: string | null;
  token_type: string;
  scopes: string;
  expires_at: number | null;
  installed_at: number;
  updated_at: number;
};

export class InstallationsRepository {
  constructor(
    private readonly db: Database,
    private readonly tokenEncryptionKey: string,
  ) {}

  async save(
    identity: InstallationIdentity,
    tokens: InstallationTokens,
    now: number,
  ): Promise<void> {
    const accessToken = await encryptToken(this.tokenEncryptionKey, tokens.accessToken);
    const refreshToken =
      tokens.refreshToken === null
        ? null
        : await encryptToken(this.tokenEncryptionKey, tokens.refreshToken);

    this.db
      .query(
        `
        INSERT INTO installations (
          organization_id, organization_name, app_user_id, app_user_name,
          access_token, refresh_token, token_type, scopes, expires_at,
          installed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (organization_id) DO UPDATE SET
          organization_name = excluded.organization_name,
          app_user_id = excluded.app_user_id,
          app_user_name = excluded.app_user_name,
          access_token = excluded.access_token,
          refresh_token = excluded.refresh_token,
          token_type = excluded.token_type,
          scopes = excluded.scopes,
          expires_at = excluded.expires_at,
          updated_at = excluded.updated_at
      `,
      )
      .run(
        identity.organizationId,
        identity.organizationName,
        identity.appUserId,
        identity.appUserName,
        accessToken,
        refreshToken,
        tokens.tokenType,
        tokens.scopes,
        tokens.expiresAt,
        now,
        now,
      );
  }

  async get(organizationId: string): Promise<Installation | null> {
    const row = this.db
      .query<InstallationRow, [string]>(
        "SELECT * FROM installations WHERE organization_id = ?",
      )
      .get(organizationId);

    if (row === null) {
      return null;
    }

    return this.toInstallation(row);
  }

  private async toInstallation(row: InstallationRow): Promise<Installation> {
    const accessToken = await decryptToken(this.tokenEncryptionKey, row.access_token);
    const refreshToken =
      row.refresh_token === null
        ? null
        : await decryptToken(this.tokenEncryptionKey, row.refresh_token);

    return {
      organizationId: row.organization_id,
      organizationName: row.organization_name,
      appUserId: row.app_user_id,
      appUserName: row.app_user_name,
      accessToken,
      refreshToken,
      tokenType: row.token_type,
      scopes: row.scopes,
      expiresAt: row.expires_at,
      installedAt: row.installed_at,
      updatedAt: row.updated_at,
    };
  }
}
