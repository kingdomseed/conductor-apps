import type { AppContext } from "../runs/types.ts";
import { json } from "./responses.ts";

export function handleHealthz(ctx: AppContext): Response {
  let dbOk = false;
  try {
    ctx.db.query("SELECT 1").get();
    dbOk = true;
  } catch {
    dbOk = false;
  }

  const deadLettered = ctx.repos.outbox.listDeadLettered().length;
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
