import type { ParsedAgentSessionEvent } from "../webhooks/schemas.ts";
import { RunControlWorker } from "./control-worker.ts";
import { handleCreated } from "./created.ts";
import { SessionPoller } from "./poller.ts";
import { handlePrompted } from "./prompted.ts";
import { recoverOnBoot } from "./recovery.ts";
import type { AppContext, EventResult } from "./types.ts";

export { RunControlWorker } from "./control-worker.ts";
export { handleCreated } from "./created.ts";
export {
  checkRunOwner,
  isDeployerOwner,
  isFollowupQueuePhase,
  isStopCommand,
  isTerminalPhase,
} from "./owner.ts";
export { SessionPoller } from "./poller.ts";
export { handlePrompted } from "./prompted.ts";
export {
  dispatchPendingTurn,
  drainInflightProvisions,
  hasInflightProvision,
  provisionRun,
  routingUrlForRun,
} from "./provision.ts";
export { recoverOnBoot } from "./recovery.ts";
export { drainInflightTurnDispatches } from "./turn-dispatch.ts";
export type { AppContext, AppRepositories, EventResult } from "./types.ts";
export {
  OAUTH_SCOPES,
  OAUTH_STATE_MAX_AGE_MS,
  OPEN_IN_CONDUCTOR_LABEL,
  OWNER_BOUND_REJECTION_BODY,
  THOUGHT_BODY,
} from "./types.ts";
export {
  createOutboxDispatcher,
  deterministicUuid,
  enqueueOwnerRejection,
  enqueueThought,
  failRunVisible,
  rejectionActivityId,
  responseActivityId,
  thoughtActivityId,
} from "./writeback.ts";

export async function processAgentSessionEvent(
  ctx: AppContext,
  event: ParsedAgentSessionEvent,
): Promise<EventResult> {
  switch (event.kind) {
    case "created":
      return await handleCreated(ctx, event);
    case "prompted":
      return handlePrompted(ctx, event);
    case "other":
      return { outcome: `ignored-action-${event.action}`, status: 200 };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}

export function startRunWorkers(ctx: AppContext): {
  poller: SessionPoller;
  controlWorker: RunControlWorker;
  recovery: { ambiguous: number; resumed: number };
} {
  const recovery = recoverOnBoot(ctx);
  const controlWorker = new RunControlWorker({ ctx });
  const poller = new SessionPoller({ ctx });
  controlWorker.start();
  poller.start();
  return { poller, controlWorker, recovery };
}
