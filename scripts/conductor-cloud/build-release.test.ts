import { describe, expect, test } from "bun:test";
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { assertSafeOutputDirectory } from "./build-release.ts";
import { repoRoot } from "./lib.ts";

describe("release output boundary", () => {
  test("accepts only dedicated descendants of repository dist", async () => {
    await expect(
      assertSafeOutputDirectory(join(repoRoot, "dist", "conductor-cloud-release")),
    ).resolves.toBeUndefined();
    for (const path of ["/", repoRoot, join(repoRoot, "dist"), "/tmp/release-output"]) {
      await expect(assertSafeOutputDirectory(path)).rejects.toThrow(
        "dedicated directory inside repository dist",
      );
    }
  });

  test("rejects a symlinked parent before an outside victim can be deleted", async () => {
    const outside = await mkdtemp(join(tmpdir(), "conductor-cloud-release-boundary-"));
    const victim = join(outside, "victim");
    const marker = join(victim, "marker.txt");
    const link = join(repoRoot, "dist", `boundary-${basename(outside)}`);
    await mkdir(victim, { recursive: true });
    await writeFile(marker, "must survive\n");
    await mkdir(join(repoRoot, "dist"), { recursive: true });
    await symlink(outside, link);

    try {
      const candidate = join(link, "victim");
      await expect(assertSafeOutputDirectory(candidate)).rejects.toThrow(
        "dedicated directory inside repository dist",
      );
      expect(
        await access(marker).then(
          () => true,
          () => false,
        ),
      ).toBeTrue();
    } finally {
      await rm(link, { force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
