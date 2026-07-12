import type {
  ConductorOperationId,
  ConductorOperationInput,
  ConductorPreparedRequest,
} from "@conductor-apps/conductor-client";
import type { RemoteConfig } from "./config.ts";

export type Channel = "prod" | "alpha" | "alpha-chromium" | "beta" | "patch" | "dev";
export type Agent = "claude" | "codex" | "cursor" | "acp";

export type PageInput = { limit?: number; offset?: number };
export type ChannelInput = { channel?: Channel };

type WorkspaceSource =
  | { projectId: string; repositoryUrl?: never }
  | { projectId?: never; repositoryUrl: string };

export type CreateWorkspaceInput = ChannelInput &
  WorkspaceSource & {
    branch?: string;
    name?: string;
    sessionName?: string;
    agent?: Agent;
    model?: string;
    env?: Readonly<Record<string, string>>;
  };

export type CreateSessionInput = ChannelInput & {
  workspaceId: string;
  sessionId?: string;
  name?: string;
  agent: Agent;
  model?: string;
};

export type PreparedRequest = ConductorPreparedRequest;

export type CloudClient = {
  identity: { get: () => Promise<unknown> };
  projects: {
    list: (input: PageInput) => Promise<unknown>;
    get: (input: { projectId: string }) => Promise<unknown>;
  };
  workspaces: {
    list: (input: PageInput & ChannelInput & { projectId: string }) => Promise<unknown>;
    create: (input: CreateWorkspaceInput) => Promise<unknown>;
    get: (input: ChannelInput & { workspaceId: string }) => Promise<unknown>;
    rename: (
      input: ChannelInput & { workspaceId: string; name: string },
    ) => Promise<unknown>;
    archive: (input: { workspaceId: string }) => Promise<unknown>;
    status: (input: { workspaceId: string }) => Promise<unknown>;
  };
  sessions: {
    list: (input: PageInput & ChannelInput & { workspaceId: string }) => Promise<unknown>;
    create: (input: CreateSessionInput) => Promise<unknown>;
    get: (input: ChannelInput & { sessionId: string }) => Promise<unknown>;
    rename: (
      input: ChannelInput & { sessionId: string; name: string },
    ) => Promise<unknown>;
    status: (input: { sessionId: string }) => Promise<unknown>;
    cancel: (input: { sessionId: string }) => Promise<unknown>;
  };
  messages: {
    list: (input: PageInput & { sessionId: string; after?: string }) => Promise<unknown>;
    create: (input: {
      sessionId: string;
      messageId?: string;
      message: string;
    }) => Promise<unknown>;
    get: (input: { messageId: string }) => Promise<unknown>;
  };
  transcripts: { query: (input: { query: string }) => Promise<unknown> };
  prepare: <Id extends ConductorOperationId>(
    operationId: Id,
    input: ConductorOperationInput<Id>,
  ) => PreparedRequest;
};

export type CloudClientFactory = (config: RemoteConfig) => CloudClient;
