import "dotenv/config";

import type { AgentEvent, ChatEvent, GatewayEventFrame } from "./types.js";
import { defaultIdentityPath } from "./identity.js";
import { StateReducer } from "./reducer.js";
import { GatewayWsClient } from "./gateway-client.js";
import { StateBusServer } from "./statebus-server.js";

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  return (typeof v === "string" && v.length > 0 ? v : fallback) ?? "";
}

const SESSION_KEY = env("STATEBUS_SESSION_KEY", "agent:main:main");
const SEND_ALL_EVENTS = SESSION_KEY.trim() === "*";
const ERROR_HOLD_MS = Number(env("STATEBUS_ERROR_HOLD_MS", "2000"));

const GATEWAY_URL = env("OPENCLAW_GATEWAY_URL", "ws://127.0.0.1:1877");
const GATEWAY_TOKEN = env("OPENCLAW_GATEWAY_TOKEN", "") || undefined;

const IDENTITY_PATH = env("STATEBUS_IDENTITY_PATH", defaultIdentityPath());

const STATEBUS_BIND = env("STATEBUS_BIND", "0.0.0.0");
const STATEBUS_PORT = Number(env("STATEBUS_PORT", "8790"));
const STATEBUS_API_KEY = env("STATEBUS_API_KEY", "") || undefined;

const reducer = new StateReducer({
  sessionKey: SESSION_KEY,
  errorHoldMs: Number.isFinite(ERROR_HOLD_MS) ? ERROR_HOLD_MS : 2000,
});

const server = new StateBusServer({
  bind: STATEBUS_BIND,
  port: Number.isFinite(STATEBUS_PORT) ? STATEBUS_PORT : 8790,
  apiKey: STATEBUS_API_KEY,
  getInitial: () =>
    SEND_ALL_EVENTS
      ? { kind: "statebus.status", ok: false, sessionKey: SESSION_KEY, ts: Date.now() }
      : reducer.getState(),
});

// Used only in multi-session event feed mode (STATEBUS_SESSION_KEY=*)
const runIdToSessionKey = new Map<string, string>();

function publishIfChanged(next: any | null) {
  if (!next) return;
  server.broadcast(next);
}

const client = new GatewayWsClient({
  url: GATEWAY_URL,
  token: GATEWAY_TOKEN,
  identityPath: IDENTITY_PATH,
  clientId: "gateway-client",
  clientVersion: "0.1.2",
  mode: "backend",
  minProtocol: 3,
  maxProtocol: 3,
  role: "operator",
  scopes: ["operator.read"],
  deviceFamily: "clawd-paw-gateway",
  onHelloOk: () => {
    if (SEND_ALL_EVENTS) {
      server.broadcast({ kind: "statebus.status", ok: true, sessionKey: SESSION_KEY, ts: Date.now() });
    } else {
      publishIfChanged(reducer.setOnlineIdle());
    }
    console.log(`[statebus] connected to gateway: ${GATEWAY_URL}`);
    console.log(`[statebus] target sessionKey: ${SESSION_KEY}`);
  },
  onClose: (code, reason) => {
    console.error(`[statebus] gateway closed (${code}): ${reason}`);
    if (SEND_ALL_EVENTS) {
      server.broadcast({ kind: "statebus.status", ok: false, sessionKey: SESSION_KEY, ts: Date.now(), note: `gateway closed (${code}): ${reason}` });
    } else {
      publishIfChanged(reducer.setOffline(`gateway closed (${code}): ${reason}`));
    }
  },
  onConnectError: (err) => {
    console.error(`[statebus] gateway connect error: ${err.message}`);
    if (SEND_ALL_EVENTS) {
      server.broadcast({ kind: "statebus.status", ok: false, sessionKey: SESSION_KEY, ts: Date.now(), note: `gateway connect error: ${err.message}` });
    } else {
      publishIfChanged(reducer.setOffline(`gateway connect error: ${err.message}`));
    }
  },
  onEvent: (evt) => {
    handleGatewayEvent(evt);
  },
});

client.start();
console.log(`[statebus] ws server: ws://${STATEBUS_BIND}:${STATEBUS_PORT}/state (x-api-key required=${Boolean(STATEBUS_API_KEY)})`);

function handleGatewayEvent(evt: GatewayEventFrame) {
  if (SEND_ALL_EVENTS) {
    // Multi-session event feed mode.
    // Only forward *session-related* events (chat/agent). Clients can filter by sessionKey.
    if (evt.event === "chat") {
      const payload: any = evt.payload as any;
      const runId = typeof payload?.runId === "string" ? payload.runId : undefined;
      const sessionKey = typeof payload?.sessionKey === "string" ? payload.sessionKey : undefined;
      if (runId && sessionKey) runIdToSessionKey.set(runId, sessionKey);
      if (sessionKey) {
        server.broadcast({ kind: "statebus.event", event: "chat", sessionKey, runId, payload, seq: evt.seq, stateVersion: evt.stateVersion });
      }
      return;
    }

    if (evt.event === "agent") {
      const payload: any = evt.payload as any;
      const runId = typeof payload?.runId === "string" ? payload.runId : undefined;
      const sessionKey = runId ? runIdToSessionKey.get(runId) : undefined;
      // If we can't associate the agent event with a session yet, drop it.
      if (!sessionKey) return;
      server.broadcast({ kind: "statebus.event", event: "agent", sessionKey, runId, payload, seq: evt.seq, stateVersion: evt.stateVersion });
      return;
    }

    return;
  }
  if (evt.event === "chat") {
    publishIfChanged(reducer.onChatEvent(evt.payload as ChatEvent));
    return;
  }
  if (evt.event === "agent") {
    publishIfChanged(reducer.onAgentEvent(evt.payload as AgentEvent));
    return;
  }
}
