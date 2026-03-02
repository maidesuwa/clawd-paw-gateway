import { WebSocketServer, WebSocket } from "ws";

export type StateBusServerOptions = {
  bind: string;
  port: number;
  apiKey?: string;
  getInitial: () => unknown;
};

export class StateBusServer {
  private readonly wss: WebSocketServer;
  private readonly apiKey?: string;
  private readonly clients = new Set<WebSocket>();
  private readonly getInitial: () => unknown;

  constructor(opts: StateBusServerOptions) {
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.getInitial = opts.getInitial;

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

      ws.send(JSON.stringify(this.getInitial()));

      ws.on("close", () => {
        this.clients.delete(ws);
      });
    });
  }

  broadcast(message: unknown) {
    const payload = JSON.stringify(message);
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
