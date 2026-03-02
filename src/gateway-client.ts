import crypto from "node:crypto";
import { WebSocket } from "ws";
import {
  buildDeviceAuthPayloadV3,
  loadOrCreateIdentity,
  publicKeyRawBase64UrlFromPem,
  signDevicePayload,
  storeDeviceToken,
} from "./identity.js";
import type {
  ConnectChallengeEvent,
  GatewayEventFrame,
  GatewayRequestFrame,
  GatewayResponseFrame,
  HelloOk,
} from "./types.js";

export type GatewayClientOptions = {
  url: string;
  token?: string;
  role?: "operator";
  scopes?: string[];
  deviceFamily?: string;
  identityPath: string;
  clientId: string;
  clientVersion: string;
  mode: string;
  minProtocol: number;
  maxProtocol: number;
  onHelloOk?: (hello: HelloOk) => void;
  onEvent?: (evt: GatewayEventFrame) => void;
  onClose?: (code: number, reason: string) => void;
  onConnectError?: (err: Error) => void;
};

export class GatewayWsClient {
  private ws: WebSocket | null = null;
  private closed = false;

  private backoffMs = 1000;
  private connectNonce: string | null = null;
  private connectSent = false;

  private readonly opts: GatewayClientOptions;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>();

  constructor(opts: GatewayClientOptions) {
    this.opts = opts;
  }

  start() {
    if (this.closed) return;
    this.connectNonce = null;
    this.connectSent = false;

    this.ws = new WebSocket(this.opts.url, { maxPayload: 25 * 1024 * 1024 });

    this.ws.on("open", () => {
      // Wait for connect.challenge
    });

    this.ws.on("message", (data) => {
      const raw = typeof data === "string" ? data : data.toString("utf8");
      this.handleMessage(raw);
    });

    this.ws.on("close", (code, reasonBuf) => {
      const reason = typeof reasonBuf === "string" ? reasonBuf : reasonBuf.toString("utf8");
      this.ws = null;
      this.flushPending(new Error(`gateway closed (${code}): ${reason}`));
      this.opts.onClose?.(code, reason);
      this.scheduleReconnect();
    });

    this.ws.on("error", (err) => {
      if (!this.connectSent) this.opts.onConnectError?.(err instanceof Error ? err : new Error(String(err)));
    });
  }

  stop() {
    this.closed = true;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
    this.flushPending(new Error("gateway client stopped"));
  }

  request(method: string, params: unknown): Promise<any> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error("gateway not connected");
    const id = crypto.randomUUID();
    const frame: GatewayRequestFrame = { type: "req", id, method, params };
    const p = new Promise<any>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.ws.send(JSON.stringify(frame));
    return p;
  }

  private scheduleReconnect() {
    if (this.closed) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, 30000);
    setTimeout(() => this.start(), delay).unref();
  }

  private flushPending(err: Error) {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  private handleMessage(raw: string) {
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    if (parsed && parsed.type === "event" && typeof parsed.event === "string") {
      const evt = parsed as GatewayEventFrame;
      if (evt.event === "connect.challenge") {
        const payload = evt.payload as Partial<ConnectChallengeEvent>;
        const nonce = typeof payload?.nonce === "string" ? payload.nonce.trim() : "";
        if (!nonce) {
          this.opts.onConnectError?.(new Error("gateway connect challenge missing nonce"));
          this.ws?.close(1008, "connect challenge missing nonce");
          return;
        }
        this.connectNonce = nonce;
        this.sendConnect();
        return;
      }

      this.opts.onEvent?.(evt);
      return;
    }

    if (parsed && parsed.type === "res" && typeof parsed.id === "string") {
      const res = parsed as GatewayResponseFrame;
      const pending = this.pending.get(res.id);
      if (!pending) return;
      this.pending.delete(res.id);
      if (res.ok) pending.resolve(res.payload);
      else pending.reject(new Error(res.error?.message ?? "unknown error"));
    }
  }

  private sendConnect() {
    if (this.connectSent) return;

    const nonce = this.connectNonce?.trim() ?? "";
    if (!nonce) {
      this.opts.onConnectError?.(new Error("gateway connect challenge missing nonce"));
      this.ws?.close(1008, "connect challenge missing nonce");
      return;
    }

    this.connectSent = true;

    const identity = loadOrCreateIdentity(this.opts.identityPath);
    const role = this.opts.role ?? "operator";
    const scopes = this.opts.scopes ?? ["operator.read"];

    const explicitGatewayToken = this.opts.token?.trim() || undefined;
    const storedDeviceToken = identity.deviceToken?.trim() || undefined;
    const resolvedDeviceToken = !explicitGatewayToken ? storedDeviceToken : undefined;

    const auth = explicitGatewayToken || resolvedDeviceToken ? { token: explicitGatewayToken, deviceToken: resolvedDeviceToken } : undefined;

    const signedAtMs = Date.now();
    const payload = buildDeviceAuthPayloadV3({
      deviceId: identity.deviceId,
      clientId: this.opts.clientId,
      clientMode: this.opts.mode,
      role,
      scopes,
      signedAtMs,
      token: explicitGatewayToken ?? null,
      nonce,
      platform: process.platform,
      deviceFamily: this.opts.deviceFamily,
    });

    const signature = signDevicePayload(identity.privateKeyPem, payload);

    const params = {
      minProtocol: this.opts.minProtocol,
      maxProtocol: this.opts.maxProtocol,
      client: {
        id: this.opts.clientId,
        displayName: "clawd-paw-gateway",
        version: this.opts.clientVersion,
        platform: process.platform,
        deviceFamily: this.opts.deviceFamily,
        mode: this.opts.mode,
      },
      role,
      scopes,
      caps: ["tool-events"],
      auth,
      device: {
        id: identity.deviceId,
        publicKey: publicKeyRawBase64UrlFromPem(identity.publicKeyPem),
        signature,
        signedAt: signedAtMs,
        nonce,
      },
    };

    this.request("connect", params)
      .then((helloOk: HelloOk) => {
        const deviceToken = helloOk?.auth?.deviceToken;
        if (deviceToken) storeDeviceToken(this.opts.identityPath, deviceToken);
        this.backoffMs = 1000;
        this.opts.onHelloOk?.(helloOk);
      })
      .catch((err) => {
        this.opts.onConnectError?.(err instanceof Error ? err : new Error(String(err)));
        this.ws?.close(1008, "connect failed");
      });
  }
}
