export function isSensitiveKey(key: string): boolean {
  return /^(apiKey|authorization|message|prompt|query|text|token|secret|password)$/i.test(
    key,
  );
}

export function isSensitiveContainerKey(key: string): boolean {
  return /^(env|environment)$/i.test(key);
}
