import {
  type ConductorOperationId,
  type ConductorOperationInput,
  type ConductorPreparedRequest,
  prepareConductorRequest,
} from "@conductor-apps/conductor-client";
import type { CloudClient, CloudClientFactory, RequestPreparer } from "./cloud.ts";
import { loadRemoteConfig, type RemoteConfig } from "./config.ts";
import { CLI_NAME } from "./constants.ts";
import { normalizeError } from "./errors.ts";
import { writeError, writeSuccess } from "./output.ts";
import { RenderedCliError, writeableError } from "./runtime-errors.ts";
import type { CliIo, CommandExecution, GlobalOptions } from "./types.ts";

export class CliRuntime {
  readonly io: CliIo;
  readonly signal: AbortSignal;
  readonly #clientFactory: CloudClientFactory;
  readonly #globalOptions: () => GlobalOptions;
  #client: CloudClient | undefined;
  #config: RemoteConfig | undefined;
  #activeCommand = CLI_NAME;

  constructor(options: {
    io: CliIo;
    signal: AbortSignal;
    clientFactory: CloudClientFactory;
    globalOptions: () => GlobalOptions;
  }) {
    this.io = options.io;
    this.signal = options.signal;
    this.#clientFactory = options.clientFactory;
    this.#globalOptions = options.globalOptions;
  }

  get activeCommand(): string {
    return this.#activeCommand;
  }

  activate(command: string): void {
    this.#activeCommand = command;
  }

  globalOptions(): GlobalOptions {
    return this.#globalOptions();
  }

  prepare<Id extends ConductorOperationId>(
    operationId: Id,
    input: ConductorOperationInput<Id>,
  ): ConductorPreparedRequest {
    this.config(false);
    return prepareConductorRequest(operationId, input);
  }

  preview(): RequestPreparer {
    return this;
  }

  config(requireApiKey = true): RemoteConfig {
    if (
      this.#config === undefined ||
      (requireApiKey && this.#config.apiKey.length === 0)
    ) {
      this.#config = loadRemoteConfig(this.io.env, this.globalOptions(), requireApiKey);
    }
    return this.#config;
  }

  client(): CloudClient {
    if (this.#client === undefined) {
      this.#client = this.#clientFactory(this.config(), this.signal);
    }
    return this.#client;
  }

  pollingClient(timeoutMs: number): CloudClient {
    const deadlineSignal = AbortSignal.timeout(Math.max(1, Math.ceil(timeoutMs)));
    return this.#clientFactory(
      this.config(),
      AbortSignal.any([this.signal, deadlineSignal]),
    );
  }

  async execute(
    fallbackPath: string,
    action: () => Promise<CommandExecution>,
  ): Promise<void> {
    const path = this.#activeCommand === CLI_NAME ? fallbackPath : this.#activeCommand;
    this.#activeCommand = path;
    const options = this.globalOptions();
    try {
      const result = await action();
      writeSuccess(this.io, { ...result, command: path }, options.json);
    } catch (error) {
      const normalized = normalizeError(error);
      writeError(this.io, path, normalized, options.json, options.debug);
      throw writeableError(normalized);
    }
  }

  async stream(
    fallbackPath: string,
    action: () => Promise<void>,
    errorFormat: "global" | "json" = "global",
  ): Promise<void> {
    const path = this.#activeCommand === CLI_NAME ? fallbackPath : this.#activeCommand;
    this.#activeCommand = path;
    const options = this.globalOptions();
    try {
      await action();
    } catch (error) {
      const normalized = normalizeError(error);
      if (normalized.kind !== "interrupted") {
        writeError(
          this.io,
          path,
          normalized,
          errorFormat === "json" || options.json,
          options.debug,
        );
      }
      throw new RenderedCliError(normalized);
    }
  }
}

export function defaultIo(): CliIo {
  return {
    env: process.env,
    stdin: Bun.stdin.stream(),
    stdout: (text) => {
      process.stdout.write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
    now: Date.now,
    sleep: abortableSleep,
  };
}

function abortableSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    const onAbort = (): void => {
      clearTimeout(timer);
      if (signal !== undefined) {
        signal.removeEventListener("abort", onAbort);
        reject(signal.reason);
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
