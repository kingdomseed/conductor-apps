export { createProgram, type RunCliOptions, runCli } from "./program.ts";
export {
  type ApiOperationShape,
  apiOperationIds,
  type CommandContract,
  commandContract,
  commandContracts,
  compareOperationCoverage,
  type OperationContractMismatch,
  referencedOperationIds,
} from "./registry.ts";
export type { CliIo, ErrorEnvelope, SuccessEnvelope } from "./types.ts";
