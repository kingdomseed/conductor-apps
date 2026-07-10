import { OUTBOX_MAX_ATTEMPTS, type OutboxItem, type OutboxRepository } from "./outbox.ts";

export type OutboxDispatcher = (item: OutboxItem) => Promise<void>;

export type OutboxWorkerOptions = {
  outbox: OutboxRepository;
  dispatch: OutboxDispatcher;
  pollIntervalMs?: number;
  maxAttempts?: number;
  now?: () => number;
  onError?: (error: unknown, item: OutboxItem | null) => void;
};

/**
 * Small retry loop over due pending outbox rows. Never throws out of the loop;
 * failures increment attempts / dead-letter and are reported via onError.
 */
export class OutboxWorker {
  private readonly outbox: OutboxRepository;
  private readonly dispatch: OutboxDispatcher;
  private readonly pollIntervalMs: number;
  private readonly maxAttempts: number;
  private readonly now: () => number;
  private readonly onError: (error: unknown, item: OutboxItem | null) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private tickPromise: Promise<void> | null = null;

  constructor(options: OutboxWorkerOptions) {
    this.outbox = options.outbox;
    this.dispatch = options.dispatch;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.maxAttempts = options.maxAttempts ?? OUTBOX_MAX_ATTEMPTS;
    this.now = options.now ?? Date.now;
    this.onError = options.onError ?? defaultOnError;
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.running = true;
    void this.safeTick();
    this.timer = setInterval(() => {
      void this.safeTick();
    }, this.pollIntervalMs);
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Await the in-flight tick (if any). Used by shutdown drain. */
  drain(): Promise<void> {
    return this.tickPromise ?? Promise.resolve();
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Process one batch of due items. Safe to call from tests without start(). */
  async tick(): Promise<void> {
    const due = this.outbox.listPending(this.now());
    for (const item of due) {
      await this.processItem(item);
    }
  }

  private async safeTick(): Promise<void> {
    if (this.tickPromise !== null) {
      return;
    }
    this.tickPromise = (async () => {
      try {
        await this.tick();
      } catch (error) {
        this.onError(error, null);
      }
    })().finally(() => {
      this.tickPromise = null;
    });
    await this.tickPromise;
  }

  private async processItem(item: OutboxItem): Promise<void> {
    try {
      await this.dispatch(item);
      this.outbox.markReported(item.externalId, this.now());
    } catch (error) {
      this.onError(error, item);
      const updated = this.outbox.recordAttempt(item.externalId, this.now());
      if (updated.attempts >= this.maxAttempts) {
        this.outbox.deadLetter(item.externalId, this.now());
      }
    }
  }
}

function defaultOnError(error: unknown, item: OutboxItem | null): void {
  const label = item === null ? "outbox-worker" : `outbox:${item.externalId}`;
  console.error(`[${label}]`, error);
}
