import type { ConductorProject } from "@conductor-apps/conductor-client";
import type { Run } from "../domain/types.ts";
import type { CandidateRepositoryInput } from "../linear/client.ts";
import type { AppContext } from "./types.ts";

type ProjectCandidate = {
  project: ConductorProject;
  repository: CandidateRepositoryInput;
  key: string;
};

export async function resolveConductorProjectId(
  ctx: AppContext,
  run: Run,
): Promise<string> {
  if (run.issueId === null) {
    throw new Error(
      "Linear did not provide agentSession.issue.id, so the repository cannot be selected safely.",
    );
  }

  const candidates = (await ctx.conductor.projects.list()).data
    .map(toProjectCandidate)
    .filter((candidate): candidate is ProjectCandidate => candidate !== null);
  if (candidates.length === 0) {
    throw new Error("No Conductor projects have usable Git remotes for Linear routing.");
  }

  const client = await ctx.tokens.getClient(run.organizationId);
  const suggestions = await client.suggestRepositories({
    issueId: run.issueId,
    agentSessionId: run.agentSessionId,
    candidateRepositories: candidates.map((candidate) => candidate.repository),
  });

  for (const suggestion of suggestions) {
    const key = repositoryKey({
      hostname: suggestion.hostname,
      repositoryFullName: suggestion.repositoryFullName,
    });
    const candidate = candidates.find((item) => item.key === key);
    if (candidate !== undefined) {
      return candidate.project.id;
    }
  }

  throw new Error(
    `Linear did not match ${run.issueIdentifier ?? run.issueId} to any available Conductor project.`,
  );
}

function toProjectCandidate(project: ConductorProject): ProjectCandidate | null {
  const repository = parseGitRemote(project.gitRemote);
  if (repository === null) {
    return null;
  }
  return {
    project,
    repository,
    key: repositoryKey(repository),
  };
}

function parseGitRemote(remote: string): CandidateRepositoryInput | null {
  const trimmed = remote.trim();
  const ssh = /^git@([^:]+):(.+)$/.exec(trimmed);
  if (ssh !== null && ssh[1] !== undefined && ssh[2] !== undefined) {
    return normalizeRepository(ssh[1], ssh[2]);
  }

  try {
    const url = new URL(trimmed);
    return normalizeRepository(url.hostname, url.pathname);
  } catch {
    return null;
  }
}

function normalizeRepository(
  hostname: string,
  pathOrFullName: string,
): CandidateRepositoryInput | null {
  const repositoryFullName = pathOrFullName
    .replace(/^\/+/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
  if (!repositoryFullName.includes("/") || repositoryFullName.endsWith("/")) {
    return null;
  }
  return {
    hostname: hostname.toLowerCase(),
    repositoryFullName,
  };
}

function repositoryKey(repository: CandidateRepositoryInput): string {
  return `${repository.hostname.toLowerCase()}/${repository.repositoryFullName.toLowerCase()}`;
}
