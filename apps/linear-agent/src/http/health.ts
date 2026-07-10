import type { AppContext } from "../runs/types.ts";
import { json } from "./responses.ts";

export function handleHealthz(ctx: AppContext): Response {
  let dbOk = false;
  let deadLettered = 0;
  try {
    ctx.db.query("SELECT 1").get();
    dbOk = true;
    deadLettered = ctx.repos.outbox.listDeadLettered().length;
  } catch {
    dbOk = false;
    deadLettered = 0;
  }

  const status = dbOk ? 200 : 503;
  return json(
    {
      ok: dbOk,
      version: ctx.version,
      db: dbOk ? "ok" : "error",
      deadLetteredOutbox: deadLettered,
    },
    status,
  );
}
