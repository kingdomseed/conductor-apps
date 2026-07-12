export {
  type ApiOperationShape,
  compareOperationCoverage,
  type OperationContractMismatch,
} from "@conductor-apps/conductor-client";
export { createProgram, type RunCliOptions, runCli } from "./program.ts";
export {
  apiOperationIds,
  apiOperationShapes,
  type CommandContract,
  commandContract,
  commandContracts,
  referencedOperationIds,
} from "./registry.ts";
export type { CliIo, ErrorEnvelope, SuccessEnvelope } from "./types.ts";
