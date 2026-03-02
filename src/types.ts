export type AgentStateKind = "OFFLINE" | "IDLE" | "THINKING" | "TOOLING" | "ERROR";

export type AgentState = {
  sessionKey: string;
  state: AgentStateKind;
  runId?: string;
  tool?: string;
  ts: number;
  note?: string;
};

export type GatewayEventFrame = {
  type: "event";
  event: string;
  payload: unknown;
  seq?: number;
  stateVersion?: number;
};

export type GatewayResponseFrame = {
  type: "res";
  id: string;
  ok: boolean;
  payload?: any;
  error?: { message?: string };
};

export type GatewayRequestFrame = {
  type: "req";
  id: string;
  method: string;
  params: unknown;
};

export type ConnectChallengeEvent = {
  nonce: string;
  ts: number;
};

export type HelloOk = {
  type: "hello-ok";
  protocol: number;
  policy?: { tickIntervalMs?: number };
  auth?: {
    deviceToken?: string;
    role?: string;
    scopes?: string[];
  };
};

export type ChatEvent = {
  runId: string;
  sessionKey: string;
  seq: number;
  state: "delta" | "final" | "aborted" | "error";
  message?: unknown;
  errorMessage?: string;
  stopReason?: string;
};

export type AgentEvent = {
  runId: string;
  seq: number;
  stream: string;
  ts: number;
  data: Record<string, unknown>;
};
