import type { Phase } from "../../src/domain/phase.ts";
import type { Run } from "../../src/domain/types.ts";
import type { LinearActivityRecord } from "./types.ts";

const DEFAULT_ATTEMPTS = 400;
const DEFAULT_INTERVAL_MS = 5;

/**
 * Poll until predicate is true or attempts exhausted. Prefer short intervals
 * over long sleeps — workers are also tickable directly.
 */
export async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  options?: { attempts?: number; intervalMs?: number; label?: string },
): Promise<void> {
  const attempts = options?.attempts ?? DEFAULT_ATTEMPTS;
  const intervalMs = options?.intervalMs ?? DEFAULT_INTERVAL_MS;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await predicate()) {
      return;
    }
    await Bun.sleep(intervalMs);
  }
  throw new Error(options?.label ?? "Condition was not met in time.");
}

export async function waitForRunPhase(
  getRun: () => Run | null,
  phase: Phase,
  options?: { attempts?: number; intervalMs?: number },
): Promise<Run> {
  let last: Run | null = null;
  const waitArgs: { attempts?: number; intervalMs?: number; label: string } = {
    label: `Run did not reach phase ${phase}.`,
  };
  if (options?.attempts !== undefined) {
    waitArgs.attempts = options.attempts;
  }
  if (options?.intervalMs !== undefined) {
    waitArgs.intervalMs = options.intervalMs;
  }
  await waitUntil(() => {
    last = getRun();
    return last !== null && last.phase === phase;
  }, waitArgs);
  if (last === null) {
    throw new Error(`Run missing after waiting for phase ${phase}.`);
  }
  return last;
}

export async function waitForActivity(
  activities: LinearActivityRecord[],
  predicate: (activity: LinearActivityRecord) => boolean,
  options?: {
    attempts?: number;
    intervalMs?: number;
    label?: string;
    pump?: () => Promise<void>;
  },
): Promise<LinearActivityRecord> {
  let found: LinearActivityRecord | undefined;
  const waitArgs: { attempts?: number; intervalMs?: number; label: string } = {
    label: options?.label ?? "Expected Linear activity was not recorded.",
  };
  if (options?.attempts !== undefined) {
    waitArgs.attempts = options.attempts;
  }
  if (options?.intervalMs !== undefined) {
    waitArgs.intervalMs = options.intervalMs;
  }
  await waitUntil(async () => {
    if (options?.pump !== undefined) {
      await options.pump();
    }
    found = activities.find(predicate);
    return found !== undefined;
  }, waitArgs);
  if (found === undefined) {
    throw new Error("Activity wait resolved without a match.");
  }
  return found;
}

export function countActivities(
  activities: LinearActivityRecord[],
  type: LinearActivityRecord["type"],
): number {
  return activities.filter((activity) => activity.type === type).length;
}

export function finalAnswerTranscript(input: {
  sessionId: string;
  sessionIndex: number;
  text: string;
  id?: string;
}) {
  return {
    id: input.id ?? `assistant-${input.sessionIndex}`,
    sessionId: input.sessionId,
    sessionIndex: input.sessionIndex,
    type: "agent",
    content: {
      rawPayload: {
        event: {
          item: {
            type: "agentMessage",
            phase: "final_answer",
            text: input.text,
          },
        },
      },
    },
    receivedAt: new Date().toISOString(),
  };
}
