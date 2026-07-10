import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../../src/db/database.ts";
import { InstallationsRepository } from "../../src/db/installations.ts";

const SECRET = "token-encryption-key-at-least-32-bytes!!";
const databases: Database[] = [];

afterEach(() => {
  while (databases.length > 0) {
    databases.pop()?.close();
  }
});

describe("InstallationsRepository", () => {
  test("save encrypts tokens and get decrypts them", async () => {
    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const repo = new InstallationsRepository(db, SECRET);

    await repo.save(
      {
        organizationId: "org-1",
        organizationName: "Acme",
        appUserId: "app-user",
        appUserName: "Agent",
      },
      {
        accessToken: "access-secret",
        refreshToken: "refresh-secret",
        tokenType: "Bearer",
        scopes: "read,write",
        expiresAt: 99,
      },
      10,
    );

    const raw = db
      .query<{ access_token: string; refresh_token: string | null }, [string]>(
        "SELECT access_token, refresh_token FROM installations WHERE organization_id = ?",
      )
      .get("org-1");
    expect(raw?.access_token).not.toBe("access-secret");
    expect(raw?.access_token.includes(":")).toBe(true);
    expect(raw?.refresh_token).not.toBe("refresh-secret");

    const installation = await repo.get("org-1");
    expect(installation?.accessToken).toBe("access-secret");
    expect(installation?.refreshToken).toBe("refresh-secret");
    expect(installation?.organizationName).toBe("Acme");
  });

  test("get returns null for unknown org", async () => {
    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const repo = new InstallationsRepository(db, SECRET);
    expect(await repo.get("missing")).toBeNull();
  });
});
