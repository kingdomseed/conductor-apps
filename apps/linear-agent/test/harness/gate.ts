/**
 * Controllable async gate for scenario tests: park a fake HTTP handler until
 * the test releases it (stop-during-await races).
 */
export type ControllableGate = {
  /** Block until {@link release} (no-op if already released). */
  wait: () => Promise<void>;
  /** Unblock every current waiter; future {@link wait} calls pass through. */
  release: () => void;
  /** Re-arm so subsequent {@link wait} calls block again. */
  reset: () => void;
  /** Callers currently inside {@link wait}. */
  waiterCount: () => number;
  isReleased: () => boolean;
};

export function createControllableGate(): ControllableGate {
  let released = false;
  let waiters = 0;
  let resolvers: Array<() => void> = [];

  return {
    wait: async () => {
      if (released) {
        return;
      }
      waiters += 1;
      try {
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
      } finally {
        waiters -= 1;
      }
    },
    release: () => {
      released = true;
      const pending = resolvers;
      resolvers = [];
      for (const resolve of pending) {
        resolve();
      }
    },
    reset: () => {
      released = false;
    },
    waiterCount: () => waiters,
    isReleased: () => released,
  };
}
