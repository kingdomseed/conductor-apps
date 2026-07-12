export function isSensitiveKey(key: string): boolean {
  return /^(apiKey|authorization|message|prompt|query|text|token|secret|password)$/i.test(
    key,
  );
}
