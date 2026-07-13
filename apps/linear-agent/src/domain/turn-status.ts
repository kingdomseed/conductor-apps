export type TurnStatus = "pending" | "dispatching" | "sent" | "responded" | "failed";

export type TurnStatusTransitionResult =
  | { kind: "allowed"; from: TurnStatus; to: TurnStatus }
  | { kind: "rejected"; from: TurnStatus; to: TurnStatus; reason: string };

export function isTurnStatus(value: string): value is TurnStatus {
  switch (value) {
    case "pending":
    case "dispatching":
    case "sent":
    case "responded":
    case "failed":
      return true;
    default:
      return false;
  }
}

function allowedNext(current: TurnStatus): ReadonlySet<TurnStatus> {
  switch (current) {
    case "pending":
      return new Set<TurnStatus>(["dispatching", "failed"]);
    case "dispatching":
      return new Set<TurnStatus>(["sent", "failed"]);
    case "sent":
      return new Set<TurnStatus>(["responded", "failed"]);
    case "responded":
      return new Set<TurnStatus>();
    case "failed":
      return new Set<TurnStatus>();
    default: {
      const _exhaustive: never = current;
      return _exhaustive;
    }
  }
}

export function advanceTurnStatus(
  current: TurnStatus,
  next: TurnStatus,
): TurnStatusTransitionResult {
  if (current === next) {
    return {
      kind: "rejected",
      from: current,
      to: next,
      reason: `Turn status is already ${current}`,
    };
  }

  if (allowedNext(current).has(next)) {
    return { kind: "allowed", from: current, to: next };
  }

  return {
    kind: "rejected",
    from: current,
    to: next,
    reason: `Illegal turn status transition ${current} → ${next}`,
  };
}
