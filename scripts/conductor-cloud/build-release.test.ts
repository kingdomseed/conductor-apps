import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { assertSafeOutputDirectory } from "./build-release.ts";
import { repoRoot } from "./lib.ts";

describe("release output boundary", () => {
  test("accepts only dedicated descendants of repository dist", () => {
    expect(() =>
      assertSafeOutputDirectory(join(repoRoot, "dist", "conductor-cloud-release")),
    ).not.toThrow();
    for (const path of ["/", repoRoot, join(repoRoot, "dist"), "/tmp/release-output"]) {
      expect(() => assertSafeOutputDirectory(path)).toThrow(
        "dedicated directory inside repository dist",
      );
    }
  });
});
