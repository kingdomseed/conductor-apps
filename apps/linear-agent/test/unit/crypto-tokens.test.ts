import { describe, expect, test } from "bun:test";
import {
  decryptToken,
  encryptToken,
  TokenEncryptionError,
} from "../../src/crypto/tokens.ts";

const SECRET = "unit-test-token-encryption-key-32b!";

describe("encryptToken / decryptToken", () => {
  test("round-trips plaintext", async () => {
    const payload = await encryptToken(SECRET, "linear-access-token");
    expect(payload.includes(":")).toBe(true);
    expect(await decryptToken(SECRET, payload)).toBe("linear-access-token");
  });

  test("uses a fresh IV each encryption", async () => {
    const a = await encryptToken(SECRET, "same");
    const b = await encryptToken(SECRET, "same");
    expect(a).not.toBe(b);
  });

  test("rejects tampered ciphertext", async () => {
    const payload = await encryptToken(SECRET, "secret");
    const [iv, ciphertext] = payload.split(":");
    if (iv === undefined || ciphertext === undefined) {
      throw new Error("expected iv:ciphertext");
    }
    const flipped = ciphertext.startsWith("A")
      ? `B${ciphertext.slice(1)}`
      : `A${ciphertext.slice(1)}`;
    await expect(decryptToken(SECRET, `${iv}:${flipped}`)).rejects.toBeInstanceOf(
      TokenEncryptionError,
    );
  });

  test("rejects wrong key and malformed payloads", async () => {
    const payload = await encryptToken(SECRET, "secret");
    await expect(
      decryptToken("different-token-encryption-key-32b!!", payload),
    ).rejects.toBeInstanceOf(TokenEncryptionError);
    await expect(decryptToken(SECRET, "not-valid")).rejects.toBeInstanceOf(
      TokenEncryptionError,
    );
  });

  test("rejects short secrets", async () => {
    await expect(encryptToken("too-short", "x")).rejects.toBeInstanceOf(
      TokenEncryptionError,
    );
  });
});
