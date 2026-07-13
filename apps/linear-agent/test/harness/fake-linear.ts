import type {
  FakeAgentSession,
  HarnessIdentity,
  JsonRecord,
  LinearActivityRecord,
  LinearExternalLinkRecord,
  LinearTokenRefreshRecord,
  ScenarioScript,
} from "./types.ts";

function asJsonRecord(value: unknown): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a JSON object.");
  }
  return Object.fromEntries(Object.entries(value));
}

export type FakeLinear = {
  graphqlUrl: string;
  tokenUrl: string;
  activities: LinearActivityRecord[];
  externalLinks: LinearExternalLinkRecord[];
  tokenRefreshes: LinearTokenRefreshRecord[];
  graphqlRequests: JsonRecord[];
  stop: () => void;
  setScript: (script: ScenarioScript) => void;
  setRequiredAccessToken: (token: string | null) => void;
  currentAccessToken: () => string | null;
};

/**
 * Local Linear GraphQL + OAuth token double. Records every activity create and
 * external-link attach for scenario assertions.
 */
export function startFakeLinear(identity: HarnessIdentity): FakeLinear {
  const activities: LinearActivityRecord[] = [];
  const externalLinks: LinearExternalLinkRecord[] = [];
  const tokenRefreshes: LinearTokenRefreshRecord[] = [];
  const graphqlRequests: JsonRecord[] = [];
  let script: ScenarioScript = {};
  let requiredAccessToken: string | null = "test-linear-access-token";
  let currentAccessToken: string | null = "test-linear-access-token";
  let unauthorizedRemaining = 0;

  const server = Bun.serve({
    port: 0,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);

      if (request.method === "POST" && url.pathname === "/oauth/token") {
        const form = await request.formData();
        const grant = String(form.get("grant_type") ?? "");
        if (grant !== "refresh_token") {
          return Response.json({ error: "unsupported_grant" }, { status: 400 });
        }
        const refreshToken = String(form.get("refresh_token") ?? "");
        tokenRefreshes.push({ refreshToken, receivedAt: Date.now() });
        currentAccessToken = "refreshed-linear-access-token";
        requiredAccessToken = currentAccessToken;
        return Response.json({
          access_token: currentAccessToken,
          refresh_token: "refreshed-linear-refresh-token",
          token_type: "Bearer",
          scope: "read,write,app:assignable,app:mentionable",
          expires_in: 3600,
        });
      }

      if (request.method === "POST" && url.pathname === "/graphql") {
        if (unauthorizedRemaining > 0) {
          unauthorizedRemaining -= 1;
          return new Response("unauthorized", { status: 401 });
        }

        const auth = request.headers.get("authorization");
        if (requiredAccessToken !== null && auth !== `Bearer ${requiredAccessToken}`) {
          return new Response("unauthorized", { status: 401 });
        }

        const requestBody = asJsonRecord(await request.json());
        graphqlRequests.push(requestBody);
        return await handleGraphql(requestBody);
      }

      return Response.json({ error: "not found" }, { status: 404 });
    },
  });

  const port = server.port;
  if (port === undefined) {
    server.stop(true);
    throw new Error("Fake Linear did not bind a port.");
  }

  const base = `http://127.0.0.1:${port}`;

  async function handleGraphql(requestBody: JsonRecord): Promise<Response> {
    const query = requestBody.query;
    const variables =
      requestBody.variables === undefined ? {} : asJsonRecord(requestBody.variables);

    if (typeof query !== "string") {
      return Response.json({ errors: [{ message: "missing query" }] });
    }

    if (query.includes("ConductorAppsViewer")) {
      return Response.json({
        data: {
          viewer: {
            id: identity.appUserId,
            name: "Test Agent",
            organization: {
              id: identity.organizationId,
              name: "Test Organization",
            },
          },
        },
      });
    }

    if (query.includes("agentActivityCreate")) {
      const gate = script.agentActivityCreateGate;
      if (gate !== undefined) {
        await gate.wait();
      }
      const input = asJsonRecord(variables.input);
      const content = asJsonRecord(input.content);
      const type = content.type;
      if (type !== "thought" && type !== "response" && type !== "error") {
        return Response.json({
          errors: [{ message: `unexpected activity type ${String(type)}` }],
        });
      }
      const id = String(input.id ?? "");
      const agentSessionId = String(input.agentSessionId ?? "");
      const body = typeof content.body === "string" ? content.body : "";
      activities.push({
        id,
        agentSessionId,
        type,
        body,
        receivedAt: Date.now(),
      });
      return Response.json({
        data: {
          agentActivityCreate: {
            success: true,
            agentActivity: { id },
          },
        },
      });
    }

    if (query.includes("agentSessionUpdate")) {
      const sessionId = String(variables.id ?? "");
      const input = asJsonRecord(variables.input);
      const added = input.addedExternalUrls;
      if (Array.isArray(added)) {
        for (const entry of added) {
          const link = asJsonRecord(entry);
          if (typeof link.label === "string" && typeof link.url === "string") {
            externalLinks.push({
              agentSessionId: sessionId,
              label: link.label,
              url: link.url,
              receivedAt: Date.now(),
            });
          }
        }
      }
      return Response.json({
        data: { agentSessionUpdate: { success: true } },
      });
    }

    if (query.includes("ConductorAppsAgentSessionLinks")) {
      const gate = script.agentSessionLinksGate;
      if (gate !== undefined) {
        await gate.wait();
      }
      const sessionId = String(variables.id ?? "");
      const fromScript = script.externalLinks ?? [];
      const recorded = externalLinks
        .filter((link) => link.agentSessionId === sessionId)
        .map((link) => ({ label: link.label, url: link.url }));
      return Response.json({
        data: {
          agentSession: {
            id: sessionId,
            externalLinks: [...fromScript, ...recorded],
          },
        },
      });
    }

    if (query.includes("ConductorAppsIssueRepositorySuggestions")) {
      return Response.json({
        data: {
          issueRepositorySuggestions: {
            suggestions: script.repositorySuggestions ?? [
              {
                repositoryFullName: "jason-holt-digital/tome_keeper",
                hostname: "github.com",
                confidence: 0.99,
              },
            ],
          },
        },
      });
    }

    if (
      query.includes("query ConductorAppsAgentSession") ||
      (query.includes("ConductorAppsAgentSession") &&
        !query.includes("ConductorAppsAgentSessionLink"))
    ) {
      const gate = script.agentSessionReadGate;
      if (gate !== undefined) {
        await gate.wait();
      }
      const sessionId = String(variables.id ?? "");
      const current =
        script.currentAgentSession === undefined
          ? ({ status: "pending" } satisfies FakeAgentSession)
          : script.currentAgentSession;
      if (current === null) {
        return Response.json({ data: { agentSession: null } });
      }
      return Response.json({
        data: {
          agentSession: {
            id: sessionId,
            status: current.status,
            dismissedAt: current.dismissedAt ?? null,
            archivedAt: current.archivedAt ?? null,
            endedAt: current.endedAt ?? null,
            appUser: { id: identity.appUserId },
          },
        },
      });
    }

    return Response.json({ errors: [{ message: "unexpected operation" }] });
  }

  return {
    graphqlUrl: `${base}/graphql`,
    tokenUrl: `${base}/oauth/token`,
    activities,
    externalLinks,
    tokenRefreshes,
    graphqlRequests,
    stop: () => {
      server.stop(true);
    },
    setScript: (next) => {
      script = next;
      unauthorizedRemaining = next.graphqlUnauthorizedRemaining ?? 0;
    },
    setRequiredAccessToken: (token) => {
      requiredAccessToken = token;
    },
    currentAccessToken: () => currentAccessToken,
  };
}
