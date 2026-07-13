import { describe, expect, test } from "bun:test";
import {
  captureNonFollowProcess,
  captureReadyFollowStream,
  type ExampleCaptureTimeouts,
} from "./example-acceptance.ts";

const fastTimeouts: ExampleCaptureTimeouts = {
  readyReadMs: 100,
  drainReadMs: 15,
  drainTotalMs: 40,
  exitMs: 25,
  nonFollowTotalMs: 40,
};

describe("documented follow example capture", () => {
  test("preserves split UTF-8 chunks and a clean SIGINT exit", async () => {
    const line = `${JSON.stringify({ ok: true, data: { text: "café" } })}\n`;
    const encoded = new TextEncoder().encode(line);
    const split = encoded.indexOf(0xc3) + 1;
    const exited = Promise.withResolvers<number>();
    const signals: Array<number | NodeJS.Signals | undefined> = [];
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const child = {
      stdout: new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
          controller.enqueue(encoded.slice(0, split));
          controller.enqueue(encoded.slice(split));
        },
      }),
      exited: exited.promise,
      kill(signal?: number | NodeJS.Signals) {
        signals.push(signal);
        streamController?.close();
        exited.resolve(signal === "SIGINT" ? 130 : 137);
      },
    };

    expect(await captureReadyFollowStream(child, "messages list", fastTimeouts)).toBe(
      line,
    );
    expect(signals).toEqual(["SIGINT"]);
  });

  test.each([
    "silent",
    "chatty",
  ] as const)("force-kills a %s stdout handle within the drain deadline", async (mode) => {
    const line = `${JSON.stringify({ ok: true, data: { id: "message" } })}\n`;
    const exited = Promise.withResolvers<number>();
    const signals: Array<number | NodeJS.Signals | undefined> = [];
    const child = {
      stdout: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(line));
        },
        async pull(controller) {
          if (mode === "silent") {
            await new Promise<void>(() => {});
            return;
          }
          await Bun.sleep(1);
          controller.enqueue(new Uint8Array([0x20]));
        },
      }),
      exited: exited.promise,
      kill(signal?: number | NodeJS.Signals) {
        signals.push(signal);
        if (signal === "SIGKILL") {
          exited.resolve(137);
        }
      },
    };
    const startedAt = performance.now();

    await expect(
      captureReadyFollowStream(child, "messages list", fastTimeouts),
    ).rejects.toThrow("did not close stdout after SIGINT");
    expect(performance.now() - startedAt).toBeLessThan(250);
    expect(signals).toEqual(["SIGINT", "SIGKILL"]);
  });
});

describe("documented non-follow example capture", () => {
  test("preserves normal stdout, stderr, and exit status", async () => {
    const signals: Array<number | NodeJS.Signals | undefined> = [];
    const child = {
      stdout: new Blob(["normal output\n"]).stream(),
      stderr: new Blob([""]).stream(),
      exited: Promise.resolve(0),
      kill(signal?: number | NodeJS.Signals) {
        signals.push(signal);
      },
    };

    expect(await captureNonFollowProcess(child, "projects list", fastTimeouts)).toEqual({
      stdout: "normal output\n",
      stderr: "",
      exitCode: 0,
    });
    expect(signals).toEqual([]);
  });

  test("bounds a hung stdout and child with SIGTERM then SIGKILL", async () => {
    const exited = Promise.withResolvers<number>();
    const signals: Array<number | NodeJS.Signals | undefined> = [];
    let stdoutController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const child = {
      stdout: new ReadableStream<Uint8Array>({
        start(controller) {
          stdoutController = controller;
          controller.enqueue(new TextEncoder().encode("partial output"));
        },
      }),
      stderr: new Blob([""]).stream(),
      exited: exited.promise,
      kill(signal?: number | NodeJS.Signals) {
        signals.push(signal);
        if (signal === "SIGKILL") {
          stdoutController?.close();
          exited.resolve(137);
        }
      },
    };
    const startedAt = performance.now();

    await expect(
      captureNonFollowProcess(child, "projects list", fastTimeouts),
    ).rejects.toThrow("Documented example for projects list timed out");
    expect(performance.now() - startedAt).toBeLessThan(250);
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
  });
});
