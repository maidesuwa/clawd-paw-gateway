import { WebSocketServer, WebSocket } from "ws";
import type { AgentState } from "./types.js";

export type StateBusServerOptions = {
  bind: string;
  port: number;
  apiKey?: string;
  getState: () => AgentState;
};

export class StateBusServer {
  private readonly wss: WebSocketServer;
  private readonly apiKey?: string;
  private readonly clients = new Set<WebSocket>();
  private readonly getState: () => AgentState;

  constructor(opts: StateBusServerOptions) {
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.getState = opts.getState;

    this.wss = new WebSocketServer({ host: opts.bind, port: opts.port, path: "/state" });

    this.wss.on("connection", (ws, req) => {
      if (this.apiKey) {
        const key = String(req.headers["x-api-key"] ?? "");
        if (key !== this.apiKey) {
          try {
            ws.close(1008, "unauthorized");
          } catch {
            // ignore
          }
          return;
        }
      }

      this.clients.add(ws);

      ws.send(JSON.stringify(this.getState()));

      ws.on("close", () => {
        this.clients.delete(ws);
      });
    });
  }

  broadcast(state: AgentState) {
    const payload = JSON.stringify(state);
    for (const ws of this.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(payload);
      } catch {
        // ignore
      }
    }
  }
}
