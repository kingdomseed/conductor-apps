import type { Command } from "@commander-js/extra-typings";
import { interruptedError, usageError, withRecoveryDetails } from "../errors.ts";
import {
  parseDuration,
  readExclusiveText,
  redactRequest,
  resolveMessageId,
} from "../input.ts";
import { listData, renderFields, stableJson } from "../output.ts";
import { listWithAll, parsePage } from "../pagination.ts";
import { transcriptBaseline, waitForFinalAnswer } from "../polling.ts";
import { examplesFor } from "../registry.ts";
import type { CliRuntime } from "../runtime.ts";
import type { SuccessEnvelope } from "../types.ts";
import {
  dryRunResult,
  listResult,
  nonNegativeInteger,
  optionalPageOptions,
  positiveInteger,
  result,
} from "./common.ts";

export function registerMessageCommands(program: Command, runtime: CliRuntime): void {
  const messages = program.command("messages").description("Read and send messages.");
  registerList(messages, runtime);
  registerGet(messages, runtime);
  registerSend(messages, runtime);
}

function registerList(messages: Command, runtime: CliRuntime): void {
  messages
    .command("list")
    .description("List or follow remote transcript messages.")
    .requiredOption("--session <session-id>", "Session ID.")
    .option("--limit <count>", "Maximum items per page.", positiveInteger)
    .option("--offset <count>", "Zero-based result offset.", nonNegativeInteger)
    .option("--after <message-id>", "Return messages after this message ID.")
    .option("--all", "Fetch all pages, bounded to 10,000 items.")
    .option("--follow", "Poll continuously and emit NDJSON.")
    .option("--interval <duration>", "Follow polling interval.", durationValue, 2_000)
    .addHelpText("after", `\nExamples:\n${examplesFor("messages list")}`)
    .action(async (options) => {
      validateListModes(options);
      if (options.follow === true) {
        await runtime.stream("messages list", () => followMessages(runtime, options));
        return;
      }
      await runtime.execute("messages list", async () => {
        const client = runtime.client();
        const data =
          options.after === undefined
            ? await listWithAll(optionalPageOptions(options), (page) =>
                client.messages.list({ sessionId: options.session, ...page }),
              )
            : await client.messages.list({
                sessionId: options.session,
                ...(options.limit === undefined ? {} : { limit: options.limit }),
                after: options.after,
              });
        return listResult("messages list", data, [
          "id",
          "sessionIndex",
          "type",
          "receivedAt",
          "content",
        ]);
      });
    });
}

async function followMessages(
  runtime: CliRuntime,
  options: { session: string; after?: string; limit?: number; interval: number },
): Promise<void> {
  let after = options.after;
  const client = runtime.client();
  while (!runtime.signal.aborted) {
    const response = await client.messages.list({
      sessionId: options.session,
      limit: options.limit ?? 100,
      ...(after === undefined ? {} : { after }),
    });
    const page = parsePage(response);
    for (const message of page.data) {
      const envelope: SuccessEnvelope = {
        ok: true,
        data: message,
        meta: { command: "messages list" },
      };
      runtime.io.stdout(stableJson(envelope));
    }
    const newest = listData(response).at(-1);
    if (typeof newest === "object" && newest !== null && "id" in newest) {
      const candidate = Reflect.get(newest, "id");
      if (typeof candidate === "string") {
        after = candidate;
      }
    }
    await runtime.io.sleep(options.interval, runtime.signal);
  }
  throw interruptedError();
}

function registerGet(messages: Command, runtime: CliRuntime): void {
  messages
    .command("get")
    .description("Get one remote transcript message.")
    .argument("<message-id>", "Message ID.")
    .addHelpText("after", `\nExamples:\n${examplesFor("messages get")}`)
    .action(async (messageId) => {
      await runtime.execute("messages get", async () =>
        result("messages get", await runtime.client().messages.get({ messageId }), [
          "id",
          "sessionId",
          "sessionIndex",
          "type",
          "receivedAt",
          "content",
        ]),
      );
    });
}

function registerSend(messages: Command, runtime: CliRuntime): void {
  messages
    .command("send")
    .description("Send a message to a remote session.")
    .requiredOption("--session <session-id>", "Session ID.")
    .option("--message-id <message-id>", "Caller-supplied message ID.")
    .option("--text <message>", "Message text.")
    .option("--file <path>", "Read message text from a file.")
    .option("--stdin", "Read message text from stdin.")
    .option("--wait", "Wait for a correlated final answer.")
    .option("--timeout <duration>", "Wait timeout.", durationValue, 1_800_000)
    .option("--interval <duration>", "Polling interval.", durationValue, 2_000)
    .option("--dry-run", "Preview the redacted request without sending it.")
    .addHelpText("after", `\nExamples:\n${examplesFor("messages send")}`)
    .action(async (options) => {
      await runtime.execute("messages send", async () => {
        const message = await readExclusiveText(
          options,
          runtime.io,
          "text",
          runtime.signal,
        );
        const input = {
          sessionId: options.session,
          messageId: resolveMessageId(options.messageId, options.dryRun === true),
          message,
        };
        const client = runtime.client();
        if (options.dryRun === true) {
          if (options.wait !== true) {
            return dryRunResult("messages send", client, "message.create", input);
          }
          const requests = [
            client.prepare("session.messages.list", {
              sessionId: options.session,
              limit: 100,
            }),
            client.prepare("message.create", input),
            client.prepare("session.messages.list", {
              sessionId: options.session,
              limit: 100,
            }),
            client.prepare("session.status.get", { sessionId: options.session }),
          ].map((request) => redactRequest(request));
          return {
            command: "messages send",
            data: { dryRun: true, requests },
            human: `Dry run; no requests sent.\n${renderFields({ requests }, ["requests"])}`,
          };
        }
        const baseline =
          options.wait === true
            ? await transcriptBaseline(client, options.session)
            : undefined;
        let receipt: unknown;
        try {
          receipt = await client.messages.create(input);
        } catch (error) {
          throw withRecoveryDetails(error, {
            stage: "message-send",
            sessionId: options.session,
            messageId: input.messageId,
          });
        }
        if (baseline === undefined) {
          return result("messages send", receipt, ["messageId", "state"]);
        }
        let completion: unknown;
        try {
          completion = await waitForFinalAnswer(
            client,
            options.session,
            baseline,
            input.messageId,
            runtime.io,
            {
              timeoutMs: options.timeout,
              intervalMs: options.interval,
              signal: runtime.signal,
              clientForTimeout: (timeoutMs) => runtime.pollingClient(timeoutMs),
            },
          );
        } catch (error) {
          throw withRecoveryDetails(error, {
            stage: "message-wait",
            sessionId: options.session,
            messageId: input.messageId,
            ...optionalStatus(receipt),
          });
        }
        return result("messages send", { receipt, finalAnswer: completion }, [
          "receipt",
          "finalAnswer",
        ]);
      });
    });
}

function optionalStatus(value: unknown): { status?: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const status = Reflect.get(value, "state");
  return typeof status === "string" && status.length > 0 ? { status } : {};
}

function validateListModes(options: {
  all?: boolean;
  follow?: boolean;
  after?: string;
  offset?: number;
}): void {
  if (options.after !== undefined && options.offset !== undefined) {
    throw usageError("--after cannot be combined with --offset.");
  }
  if (options.after !== undefined && options.all === true) {
    throw usageError("--after cannot be combined with --all.");
  }
  if (options.follow === true && (options.all === true || options.offset !== undefined)) {
    throw usageError("--follow cannot be combined with --all or --offset.");
  }
}

function durationValue(value: string): number {
  return parseDuration(value, "Duration");
}
