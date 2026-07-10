/**
 * Convert Linear's raw `promptContext` transport string into concise Markdown
 * suitable for Conductor (SPEC §9).
 */

const SYNC_BOILERPLATE = /this comment thread is synced/i;

/** Default standing instruction when `CONDUCTOR_INITIAL_INSTRUCTION` is unset. */
export const DEFAULT_INITIAL_INSTRUCTION =
  "Work on the Linear issue below. Prefer a focused, correct change over a broad rewrite.";

export type BuildInitialPromptInput = {
  instruction: string;
  promptContext: string;
};

/**
 * Strip XML-ish Linear transport tags while keeping meaningful text: issue
 * identifier/title/description, guidance, and comment bodies with authors.
 * Drops sync-integration boilerplate and collapses blank runs.
 */
export function normalizePromptContext(promptContext: string): string {
  let text = promptContext;

  // Inline / nested issue mentions (no child tags) → keep visible identifier text.
  text = replaceLeafTags(text, "issue");

  // User mentions → keep display name.
  text = replaceLeafTags(text, "user");

  // Self-closing team → "Team: Name"
  text = text.replace(
    /<team\b[^>]*\bname="([^"]*)"[^>]*\/?>/gi,
    (_match, name: string) => `\nTeam: ${decodeXmlEntities(name)}\n`,
  );

  // Opening <issue …> with identifier attribute → emit the identifier.
  text = text.replace(/<issue\b([^>]*)>/gi, (_match, attrs: string) => {
    const identifier = attributeValue(attrs, "identifier");
    return identifier !== null ? `\n${identifier}\n` : "\n";
  });

  text = text.replace(
    /<title\b[^>]*>([\s\S]*?)<\/title>/gi,
    (_match, body: string) => `\n${body.trim()}\n`,
  );
  text = text.replace(
    /<description\b[^>]*>([\s\S]*?)<\/description>/gi,
    (_match, body: string) => `\n${body.trim()}\n`,
  );
  text = text.replace(
    /<guidance-rule\b[^>]*>([\s\S]*?)<\/guidance-rule>/gi,
    (_match, body: string) => `\n${body.trim()}\n`,
  );

  text = text.replace(
    /<comment\b([^>]*)>([\s\S]*?)<\/comment>/gi,
    (_match, attrs: string, body: string) => {
      const cleanedBody = stripRemainingTags(body).trim();
      if (cleanedBody.length === 0 || SYNC_BOILERPLATE.test(cleanedBody)) {
        return "";
      }
      const author = attributeValue(attrs, "author");
      if (author !== null && author.length > 0) {
        return `\n${author}: ${cleanedBody}\n`;
      }
      return `\n${cleanedBody}\n`;
    },
  );

  // Drop remaining scaffolding wrappers.
  text = text.replace(
    /<\/?(?:linear-context|issue|issue-relations|related-issue|parent-issue|primary-directive-thread|other-thread|guidance|label|project|team|title|description)\b[^>]*>/gi,
    "\n",
  );

  text = stripRemainingTags(text);
  text = decodeXmlEntities(text);
  text = text.replace(/[ \t]+\n/g, "\n");
  text = text.replace(/\n{3,}/g, "\n\n");
  return text.trim();
}

/**
 * Prepend the standing instruction to normalized Linear context.
 */
export function buildInitialPrompt(input: BuildInitialPromptInput): string {
  const normalized = normalizePromptContext(input.promptContext);
  const instruction = input.instruction.trim();
  if (normalized.length === 0) {
    return instruction;
  }
  return `${instruction}\n\n${normalized}`;
}

function replaceLeafTags(text: string, tagName: string): string {
  const pattern = new RegExp(`<${tagName}\\b[^>]*>([^<]*)<\\/${tagName}>`, "gi");
  let previous = "";
  let current = text;
  while (current !== previous) {
    previous = current;
    current = current.replace(pattern, (_match, inner: string) => inner.trim());
  }
  return current;
}

function attributeValue(attrs: string, name: string): string | null {
  const match = new RegExp(`\\b${name}="([^"]*)"`, "i").exec(attrs);
  if (match === null || match[1] === undefined) {
    return null;
  }
  return decodeXmlEntities(match[1]);
}

function stripRemainingTags(value: string): string {
  return value.replace(/<\/?[^>]+>/g, "");
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}
