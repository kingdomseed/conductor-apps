const sensitiveKeys = new Set([
  "apikey",
  "authorization",
  "accesstoken",
  "authtoken",
  "bearertoken",
  "clientsecret",
  "credential",
  "credentials",
  "idtoken",
  "message",
  "password",
  "privatekey",
  "prompt",
  "query",
  "refreshtoken",
  "secret",
  "secretkey",
  "signingkey",
  "text",
  "token",
]);

export function isSensitiveKey(key: string): boolean {
  return sensitiveKeys.has(key.replace(/[^a-z0-9]/gi, "").toLowerCase());
}

export function isSensitiveContainerKey(key: string): boolean {
  return /^(env|environment)$/i.test(key);
}
