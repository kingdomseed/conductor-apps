import { OUTBOX_MAX_ATTEMPTS, type OutboxItem, type OutboxRepository } from "./outbox.ts";

export type OutboxDispatcher = (item: OutboxItem) => Promise<void>;

export type OutboxWorkerOptions = {
  outbox: OutboxRepository;
  dispatch: OutboxDispatcher;
  pollIntervalMs?: number;
  maxConcurrentSessions?: number;
  maxAttempts?: number;
  now?: () => number;
  onError?: (error: unknown, item: OutboxItem | null) => void;
};

/** Bound concurrent Linear writes without coupling unrelated agent sessions. */
export const OUTBOX_MAX_CONCURRENT_SESSIONS = 4;

/**
 * Small retry loop over due pending outbox rows. Never throws out of the loop;
 * failures increment attempts / dead-letter and are reported via onError.
 */
export class OutboxWorker {
  private readonly outbox: OutboxRepository;
  private readonly dispatch: OutboxDispatcher;
  private readonly pollIntervalMs: number;
  private readonly maxConcurrentSessions: number;
  private readonly maxAttempts: number;
  private readonly now: () => number;
  private readonly onError: (error: unknown, item: OutboxItem | null) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private acceptsResults = true;
  private tickPromise: Promise<void> | null = null;

  constructor(options: OutboxWorkerOptions) {
    this.outbox = options.outbox;
    this.dispatch = options.dispatch;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.maxConcurrentSessions =
      options.maxConcurrentSessions ?? OUTBOX_MAX_CONCURRENT_SESSIONS;
    if (
      !Number.isSafeInteger(this.maxConcurrentSessions) ||
      this.maxConcurrentSessions < 1
    ) {
      throw new Error("maxConcurrentSessions must be a positive integer");
    }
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

  /**
   * Terminal shutdown-timeout guard. In-flight remote calls may finish, but
   * their results must not access repositories after the database is closed.
   */
  abandonPendingResults(): void {
    this.acceptsResults = false;
  }

  /** Await the in-flight tick (if any). Used by shutdown drain. */
  drain(): Promise<void> {
    return this.tickPromise ?? Promise.resolve();
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Process one batch of due items. Concurrent calls join the same batch. */
  tick(): Promise<void> {
    if (!this.acceptsResults) {
      return Promise.resolve();
    }
    if (this.tickPromise !== null) {
      return this.tickPromise;
    }

    const tracked = this.processBatch().finally(() => {
      if (this.tickPromise === tracked) {
        this.tickPromise = null;
      }
    });
    this.tickPromise = tracked;
    return tracked;
  }

  private async processBatch(): Promise<void> {
    const due = this.outbox.listDispatchable(this.now());
    const lanes = groupBySession(due);
    let nextLane = 0;
    const errors: unknown[] = [];

    const processNextLane = async (): Promise<void> => {
      while (nextLane < lanes.length) {
        if (!this.acceptsResults) {
          return;
        }
        const lane = lanes[nextLane];
        nextLane += 1;
        if (lane === undefined) {
          continue;
        }

        try {
          for (const item of lane) {
            const completed = await this.processItem(item);
            if (!completed) {
              break;
            }
          }
        } catch (error) {
          errors.push(error);
        }
      }
    };

    const workerCount = Math.min(this.maxConcurrentSessions, lanes.length);
    await Promise.all(Array.from({ length: workerCount }, processNextLane));

    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, `${errors.length} outbox session lanes failed`);
    }
  }

  private async safeTick(): Promise<void> {
    try {
      await this.tick();
    } catch (error) {
      this.onError(error, null);
    }
  }

  /** Whether later items in this session may proceed. */
  private async processItem(item: OutboxItem): Promise<boolean> {
    if (!this.acceptsResults) {
      return false;
    }
    try {
      await this.dispatch(item);
    } catch (error) {
      if (!this.acceptsResults) {
        return false;
      }
      this.onError(error, item);
      const updated = this.outbox.recordAttempt(item.externalId, this.now());
      if (updated.attempts >= this.maxAttempts) {
        this.outbox.deadLetter(item.externalId, this.now());
        return true;
      }
      return false;
    }

    if (!this.acceptsResults) {
      return false;
    }
    this.outbox.markReported(item.externalId, this.now());
    return true;
  }
}

/**
 * Build FIFO lanes in the repository's due-item order. Organization is part of
 * the key because Linear agent-session ids are only meaningful within a tenant.
 */
function groupBySession(items: readonly OutboxItem[]): OutboxItem[][] {
  const lanes: OutboxItem[][] = [];
  const organizations = new Map<string, Map<string, OutboxItem[]>>();

  for (const item of items) {
    let sessions = organizations.get(item.organizationId);
    if (sessions === undefined) {
      sessions = new Map();
      organizations.set(item.organizationId, sessions);
    }

    let lane = sessions.get(item.agentSessionId);
    if (lane === undefined) {
      lane = [];
      sessions.set(item.agentSessionId, lane);
      lanes.push(lane);
    }
    lane.push(item);
  }

  return lanes;
}

function defaultOnError(error: unknown, item: OutboxItem | null): void {
  const label = item === null ? "outbox-worker" : `outbox:${item.externalId}`;
  console.error(`[${label}]`, error);
}
