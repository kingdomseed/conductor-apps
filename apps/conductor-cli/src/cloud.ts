import type {
  ConductorAgent,
  ConductorChannel,
  ConductorClient,
  ConductorOperationId,
  ConductorOperationInput,
  ConductorPreparedRequest,
} from "@conductor-apps/conductor-client";
import type { RemoteConfig } from "./config.ts";

export type Channel = ConductorChannel;
export type Agent = ConductorAgent;

export type CreateWorkspaceInput = ConductorOperationInput<"workspace.create">;

export type PreparedRequest = ConductorPreparedRequest;

export type CloudClient = Pick<
  ConductorClient,
  "identity" | "projects" | "workspaces" | "sessions" | "messages" | "transcripts"
> & {
  prepare: <Id extends ConductorOperationId>(
    operationId: Id,
    input: ConductorOperationInput<Id>,
  ) => PreparedRequest;
};

export type CloudClientFactory = (
  config: RemoteConfig,
  signal?: AbortSignal,
) => CloudClient;
