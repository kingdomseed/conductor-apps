export type UnknownRecord = Record<string, unknown>;

export type OutputWriter = (text: string) => void;

export type CliIo = {
  env: Readonly<Record<string, string | undefined>>;
  stdin: ReadableStream<Uint8Array>;
  stdout: OutputWriter;
  stderr: OutputWriter;
  now: () => number;
  sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
};

export type GlobalOptions = {
  json: boolean;
  debug: boolean;
  apiUrl?: string;
  requestTimeoutMs?: number;
};

export type SuccessEnvelope = {
  ok: true;
  data: unknown;
  meta: { command: string };
};

export type ErrorKind =
  | "usage"
  | "not_found"
  | "auth"
  | "api"
  | "conflict"
  | "rate_limit"
  | "network"
  | "configuration"
  | "internal"
  | "interrupted";

export type ErrorEnvelope = {
  ok: false;
  error: {
    kind: ErrorKind;
    code: string;
    message: string;
    status: number | null;
    retryable: boolean;
    details?: unknown;
    requestId?: string;
    retryAfterMs?: number;
  };
  meta: { command: string };
};

export type RecoveryDetails = {
  recovery: true;
  stage: string;
  workspaceId?: string;
  sessionId?: string;
  messageId?: string;
  deepLink?: string;
  status?: string;
  messageStatus?: string;
  remote?: unknown;
};

export type CommandExecution = {
  command: string;
  human: string;
  data: unknown;
};
