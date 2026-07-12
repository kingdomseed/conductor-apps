import { describe, expect, test } from "bun:test";
import {
  buildInitialPrompt,
  DEFAULT_INITIAL_INSTRUCTION,
  normalizePromptContext,
} from "../../src/prompt/normalize.ts";

/**
 * Recreated from the live TOM-65 AgentSessionEvent promptContext shape
 * (identifiers anonymized). Nested issue link + user mention in description,
 * team element, issue-relations, and an other-thread sync comment.
 */
const LIVE_SHAPED_PROMPT_CONTEXT = `<issue identifier="TOM-65">
<title>SID-37 live verification — disposable</title>
<description>Disposable verification issue for SID-37. See <issue id="11111111-1111-4111-8111-111111111111">TOM-1</issue> and ask <user id="22222222-2222-4222-8222-222222222222">Alice Example</user> before merging.</description>
<team name="Tome Keeper"/>
<issue-relations>
<related-issue identifier="TOM-1">
<title>Related setup</title>
</related-issue>
</issue-relations>
</issue>

<other-thread comment-id="33333333-3333-4333-8333-333333333333">
<comment author="GitHub Sync" created-at="2026-07-10 12:00:00">This comment thread is synced to a corresponding [GitHub thread](https://github.com/example/repo/issues/1). Replies are one-way synced from Linear to GitHub.</comment>
</other-thread>
`;

const EXPECTED_NORMALIZED = `TOM-65

SID-37 live verification — disposable

Disposable verification issue for SID-37. See TOM-1 and ask Alice Example before merging.

Team: Tome Keeper

Related setup`;

describe("prompt normalize", () => {
  test("normalizes the live-shaped TOM-65 fixture to exact Markdown", () => {
    expect(normalizePromptContext(LIVE_SHAPED_PROMPT_CONTEXT)).toBe(EXPECTED_NORMALIZED);
  });

  test("buildInitialPrompt prepends the standing instruction", () => {
    expect(
      buildInitialPrompt({
        instruction: DEFAULT_INITIAL_INSTRUCTION,
        promptContext: LIVE_SHAPED_PROMPT_CONTEXT,
      }),
    ).toBe(`${DEFAULT_INITIAL_INSTRUCTION}\n\n${EXPECTED_NORMALIZED}`);
  });
});
