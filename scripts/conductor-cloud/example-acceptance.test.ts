import { describe, expect, test } from "bun:test";
import {
  captureReadyFollowStream,
  type FollowCaptureTimeouts,
} from "./example-acceptance.ts";

const fastTimeouts: FollowCaptureTimeouts = {
  readyReadMs: 100,
  drainReadMs: 15,
  drainTotalMs: 40,
  exitMs: 25,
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
