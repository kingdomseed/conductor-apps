import { describe, expect, test } from "bun:test";
import {
  ConductorInputError,
  type ConductorOperationId,
  conductorOperationIds,
  conductorOperations,
  prepareConductorRequest,
} from "../src/index.ts";

const expectedOperations: Readonly<Record<ConductorOperationId, string>> = {
  "projects.list": "GET /v0/projects",
  "project.get": "GET /v0/projects/{projectId}",
  "project.workspaces.list": "GET /v0/projects/{projectId}/workspaces",
  "workspace.create": "POST /v0/workspaces",
  "workspace.get": "GET /v0/workspaces/{workspaceId}",
  "workspace.rename": "POST /v0/workspaces/{workspaceId}/rename",
  "workspace.archive": "POST /v0/workspaces/{workspaceId}/archive",
  "workspace.sessions.list": "GET /v0/workspaces/{workspaceId}/sessions",
  "session.create": "POST /v0/sessions",
  "session.get": "GET /v0/sessions/{sessionId}",
  "session.rename": "POST /v0/sessions/{sessionId}/rename",
  "session.messages.list": "GET /v0/sessions/{sessionId}/messages",
  "message.create": "POST /v0/sessions/{sessionId}/messages",
  "message.get": "GET /v0/messages/{messageId}",
  "workspace.status.get": "GET /v0/workspaces/{workspaceId}/status",
  "session.status.get": "GET /v0/sessions/{sessionId}/status",
  "session.cancel": "POST /v0/sessions/{sessionId}/cancel",
  "sql.query": "POST /v0/sql",
  "me.get": "GET /me",
};

describe("Conductor operation registry", () => {
  test("defines the complete 19-operation contract exactly once", () => {
    expect(conductorOperationIds).toHaveLength(19);
    expect(new Set(conductorOperationIds).size).toBe(19);
    expect(Object.keys(conductorOperations).sort()).toEqual(
      Object.keys(expectedOperations).sort(),
    );
    for (const operationId of conductorOperationIds) {
      const operation = conductorOperations[operationId];
      expect(`${operation.method} ${operation.pathTemplate}`).toBe(
        expectedOperations[operationId],
      );
    }
  });

  test("workspace creation requires exactly one source and preserves open models", () => {
    const request = prepareConductorRequest("workspace.create", {
      repositoryUrl: "https://example.com/owner/repository.git",
      model: "future-model-not-in-current-openapi",
      agent: "codex",
      env: { SECRET_NAME: "value" },
      channel: "beta",
    });

    expect(request.path).toBe("/v0/workspaces?channel=beta");
    expect(request.body).toEqual({
      repositoryUrl: "https://example.com/owner/repository.git",
      model: "future-model-not-in-current-openapi",
      agent: "codex",
      env: { SECRET_NAME: "value" },
    });

    expect(() =>
      conductorOperations["workspace.create"].prepare({
        projectId: "project-1",
        repositoryUrl: "https://example.com/owner/repository.git",
      }),
    ).toThrow(ConductorInputError);
  });

  test("invalid input is a stable operation-specific boundary error", () => {
    try {
      prepareConductorRequest("session.create", {
        workspaceId: "workspace-1",
        agent: "codex",
        model: "",
      });
      throw new Error("expected ConductorInputError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorInputError);
      if (error instanceof ConductorInputError) {
        expect(error.operationId).toBe("session.create");
        expect(error.issues.join(" ")).toContain("model");
      }
    }
  });

  test("message cursor and offset cannot be combined", () => {
    expect(() =>
      prepareConductorRequest("session.messages.list", {
        sessionId: "session-1",
        after: "message-1",
        offset: 2,
      }),
    ).toThrow(ConductorInputError);
  });
});
