import {
  ConductorClient,
  prepareConductorRequest,
} from "@conductor-apps/conductor-client";
import type { CloudClient, CloudClientFactory } from "./cloud.ts";

export const createCloudClient: CloudClientFactory = (config): CloudClient => {
  const client = new ConductorClient({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    allowInsecureHttpForTests: config.allowInsecureHttpForTests,
    ...(config.sessionId === undefined ? {} : { sessionId: config.sessionId }),
  });
  return {
    identity: client.identity,
    projects: client.projects,
    workspaces: client.workspaces,
    sessions: client.sessions,
    messages: {
      list: client.messages.list,
      create: client.messages.create,
      get: client.messages.get,
    },
    transcripts: client.transcripts,
    prepare: prepareConductorRequest,
  };
};
