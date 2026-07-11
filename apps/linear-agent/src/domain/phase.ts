/**
 * Run lifecycle phases. Happy path is linear; `failed` and `ambiguous` are
 * terminal; `complete → turn_active` resumes the same Conductor session for an
 * owner follow-up.
 */
export type Phase =
  | "claimed"
  | "acknowledged"
  | "target_bound"
  | "linked"
  | "ready"
  | "turn_active"
  | "complete"
  | "failed"
  | "ambiguous";

export type PhaseTransitionResult =
  | { kind: "allowed"; from: Phase; to: Phase }
  | { kind: "rejected"; from: Phase; to: Phase; reason: string };

export function isPhase(value: string): value is Phase {
  switch (value) {
    case "claimed":
    case "acknowledged":
    case "target_bound":
    case "linked":
    case "ready":
    case "turn_active":
    case "complete":
    case "failed":
    case "ambiguous":
      return true;
    default:
      return false;
  }
}

function allowedNext(current: Phase): ReadonlySet<Phase> {
  switch (current) {
    case "claimed":
      return new Set<Phase>(["acknowledged", "failed", "ambiguous"]);
    case "acknowledged":
      // Ambiguous covers the create-response-before-persist window after thought.
      return new Set<Phase>(["target_bound", "failed", "ambiguous"]);
    case "target_bound":
      return new Set<Phase>(["linked", "failed"]);
    case "linked":
      return new Set<Phase>(["ready", "failed"]);
    case "ready":
      return new Set<Phase>(["turn_active", "failed"]);
    case "turn_active":
      return new Set<Phase>(["complete", "failed"]);
    case "complete":
      // Owner stop (and similar explicit halts) may end a completed run.
      return new Set<Phase>(["turn_active", "failed"]);
    case "failed":
      return new Set<Phase>();
    case "ambiguous":
      return new Set<Phase>();
    default: {
      const _exhaustive: never = current;
      return _exhaustive;
    }
  }
}

export function advancePhase(current: Phase, next: Phase): PhaseTransitionResult {
  if (current === next) {
    return {
      kind: "rejected",
      from: current,
      to: next,
      reason: `Phase is already ${current}`,
    };
  }

  if (allowedNext(current).has(next)) {
    return { kind: "allowed", from: current, to: next };
  }

  return {
    kind: "rejected",
    from: current,
    to: next,
    reason: `Illegal phase transition ${current} → ${next}`,
  };
}
