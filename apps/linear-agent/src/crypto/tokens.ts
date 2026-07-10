const IV_BYTES = 12;
const MIN_SECRET_BYTES = 32;

export class TokenEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenEncryptionError";
  }
}

function requireSecret(secret: string): void {
  const encoded = new TextEncoder().encode(secret);
  if (encoded.byteLength < MIN_SECRET_BYTES) {
    throw new TokenEncryptionError(
      `TOKEN_ENCRYPTION_KEY must be at least ${MIN_SECRET_BYTES} bytes`,
    );
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Copy into a fresh ArrayBuffer-backed view for WebCrypto BufferSource typing. */
function asBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  requireSecret(secret);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** Encrypt a token string. Output format: `iv:ciphertext` (both base64url). */
export async function encryptToken(secret: string, plaintext: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: asBufferSource(iv) },
      key,
      new TextEncoder().encode(plaintext),
    ),
  );
  return `${bytesToBase64Url(iv)}:${bytesToBase64Url(ciphertext)}`;
}

/** Decrypt a payload produced by {@link encryptToken}. Rejects tampered input. */
export async function decryptToken(secret: string, payload: string): Promise<string> {
  const separator = payload.indexOf(":");
  if (separator <= 0 || separator === payload.length - 1) {
    throw new TokenEncryptionError("Encrypted token must be iv:ciphertext base64url");
  }

  const ivPart = payload.slice(0, separator);
  const ciphertextPart = payload.slice(separator + 1);
  let iv: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    iv = base64UrlToBytes(ivPart);
    ciphertext = base64UrlToBytes(ciphertextPart);
  } catch {
    throw new TokenEncryptionError("Encrypted token is not valid base64url");
  }

  if (iv.byteLength !== IV_BYTES) {
    throw new TokenEncryptionError(`IV must be ${IV_BYTES} bytes`);
  }

  const key = await deriveAesKey(secret);
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: asBufferSource(iv) },
      key,
      asBufferSource(ciphertext),
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new TokenEncryptionError("Token decryption failed (tampered or wrong key)");
  }
}
