import type {
  ConductorOperationId,
  ConductorOperationInput,
} from "@conductor-apps/conductor-client";
import type { Agent, Channel, CreateWorkspaceInput, RequestPreparer } from "../cloud.ts";
import { usageError } from "../errors.ts";
import {
  parseNonNegativeInteger,
  parsePositiveInteger,
  redactRequest,
  requireExactlyOne,
} from "../input.ts";
import { isRecord, renderFields, renderList } from "../output.ts";
import type { CommandExecution } from "../types.ts";

const CHANNELS: readonly Channel[] = [
  "prod",
  "alpha",
  "alpha-chromium",
  "beta",
  "patch",
  "dev",
];
const AGENTS: readonly Agent[] = ["claude", "codex", "cursor", "acp"];

export function positiveInteger(value: string): number {
  return parsePositiveInteger(value, "Value");
}

export function nonNegativeInteger(value: string): number {
  return parseNonNegativeInteger(value, "Value");
}

export function channelValue(value: string): Channel {
  for (const channel of CHANNELS) {
    if (channel === value) {
      return channel;
    }
  }
  throw usageError(`Channel must be one of: ${CHANNELS.join(", ")}.`);
}

export function agentValue(value: string): Agent {
  for (const agent of AGENTS) {
    if (agent === value) {
      return agent;
    }
  }
  throw usageError(`Agent must be one of: ${AGENTS.join(", ")}.`);
}

export function result(
  command: string,
  data: unknown,
  fields: readonly string[],
): CommandExecution {
  return { command, data, human: renderFields(data, fields) };
}

export function listResult(
  command: string,
  data: unknown,
  fields: readonly string[],
): CommandExecution {
  return { command, data, human: renderList(data, fields) };
}

export function dryRunResult<Id extends ConductorOperationId>(
  command: string,
  preparer: RequestPreparer,
  operationId: Id,
  input: ConductorOperationInput<Id>,
): CommandExecution {
  const request = redactRequest(preparer.prepare(operationId, input));
  return {
    command,
    data: { dryRun: true, request },
    human: `Dry run; no request sent.\n${renderFields(request, [
      "operationId",
      "method",
      "path",
      "query",
      "body",
    ])}`,
  };
}

export function requiredStringField(value: unknown, key: string): string {
  if (!isRecord(value) || typeof value[key] !== "string" || value[key].length === 0) {
    throw usageError(`API response did not include ${key}.`, "schema_drift");
  }
  return value[key];
}

export function optionalPageOptions(values: {
  limit?: number;
  offset?: number;
  all?: boolean;
}): { limit?: number; offset?: number; all?: boolean } {
  return {
    ...(values.limit === undefined ? {} : { limit: values.limit }),
    ...(values.offset === undefined ? {} : { offset: values.offset }),
    ...(values.all === undefined ? {} : { all: values.all }),
  };
}

export function assertYesOrDryRun(values: { yes?: boolean; dryRun?: boolean }): void {
  if (values.dryRun !== true && values.yes !== true) {
    throw usageError(
      "Refusing destructive action without --yes.",
      "confirmation_required",
    );
  }
}

export function optionalChannel(channel: Channel | undefined): { channel?: Channel } {
  return channel === undefined ? {} : { channel };
}

export function workspaceCreationInput(values: {
  project?: string;
  repository?: string;
  branch?: string;
  name?: string;
  sessionName?: string;
  agent?: Agent;
  model?: string;
  channel?: Channel;
  env: Readonly<Record<string, string>>;
}): CreateWorkspaceInput {
  requireExactlyOne({ project: values.project, repository: values.repository }, [
    "--project",
    "--repository",
  ]);
  const options = {
    ...(values.branch === undefined ? {} : { branch: values.branch }),
    ...(values.name === undefined ? {} : { name: values.name }),
    ...(values.sessionName === undefined ? {} : { sessionName: values.sessionName }),
    ...(values.agent === undefined ? {} : { agent: values.agent }),
    ...(values.model === undefined ? {} : { model: values.model }),
    ...optionalChannel(values.channel),
    ...(Object.keys(values.env).length === 0 ? {} : { env: values.env }),
  };
  if (values.project !== undefined) {
    return { projectId: values.project, ...options };
  }
  if (values.repository !== undefined) {
    return { repositoryUrl: values.repository, ...options };
  }
  throw usageError("Provide exactly one of --project or --repository.");
}
