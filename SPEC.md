# clawd-paw-gateway Spec (v0)

> 目标：把 OpenClaw Gateway 的实时事件流（WS）压缩成稳定的 **AgentState**，并以局域网 WebSocket 形式推送给 UI 客户端（ESP32 / Web / iOS / Android 等）。

## 1. Goals

### 1.1 Dashboard MVP (display-only)
- ESP32-S3-BOX-3B 设备只做**显示**，不做输入。
- 展示的核心是 OpenClaw 的“运行态”（运行中/工具中/空闲/离线/错误）。

### 1.2 Secure topology
- **OpenClaw Gateway 不暴露到 LAN**，保持 loopback（如 `ws://127.0.0.1:1877`）。
- 本服务部署在 Gateway 同机，负责：
  - 向 Gateway 建立 WS 连接并订阅事件。
  - 对外（LAN）提供一个轻量 WS 输出（statebus）。

### 1.3 Latency
- 下一代目标：端到端更新延迟 ~200ms（靠 WS push，不靠轮询）。

## 2. Non-goals
- 不做 OpenClaw channel 集成（Slack/Telegram/Voice pipeline 等）。
- 不做 Rive / GPU 动画。
- 不把 Gateway 直接开放给 ESP 或其它 LAN 客户端（避免 challenge/token/身份复杂度和安全风险）。

## 3. Data model

### 3.1 AgentState (normal mode)
用于 ESP/小 UI 的稳定模型：

```ts
type AgentStateKind = "OFFLINE" | "IDLE" | "THINKING" | "TOOLING" | "ERROR";

type AgentState = {
  sessionKey: string;
  state: AgentStateKind;
  runId?: string;
  tool?: string;
  ts: number;        // unix ms
  note?: string;     // optional error note
};
```

### 3.2 MVP 状态语义
- `OFFLINE`：无法连接 gateway / WS 断开 / 长时间无事件。
- `IDLE`：连接正常但没有 run。
- `THINKING`：run 进行中但未进入工具阶段。
- `TOOLING`：正在执行 tool，携带 `tool` 名。
- `ERROR`：run 失败/aborted/error；显示一小段时间后回到 `IDLE`。

默认 `ERROR` 保持 2s（可配置）。

## 4. Inputs (from OpenClaw Gateway)

通过 Gateway WS 接收 `type:"event"` 帧，主要关注：
- `event: "chat"`：包含 run 生命周期和 sessionKey（用于建立 runId -> sessionKey 映射，判断是否是目标 session）。
- `event: "agent"`：包含 tool 流（`stream:"tool"`），用于 TOOLING 细粒度显示。

> 事件完整枚举不是 spec 的目标，最小只依赖 chat/agent 即可。

## 5. Reducer rules (chat/agent -> AgentState)

### 5.1 chat event
- `state=delta`：进入运行中。
- `state=final`：回到 `IDLE`，清理 run/tool 状态。
- `state=aborted|error`：进入 `ERROR`，2s 后回到 `IDLE`。

### 5.2 agent tool stream
当 `stream === "tool"` 且包含：
- `data.phase`（期望：`start` / `result`）
- `data.name`（tool 名）
- `data.toolCallId`

规则：
- `phase=start`：把该 toolCallId 标记为 active，状态变为 `TOOLING`。
- `phase=result`：移除 active 标记，若没有其它 active tool 则回到 `THINKING`。

> 如果上游字段变化（例如 phase 名字不同），需要在 reducer 里做一次映射。

## 6. Outputs (statebus WS)

### 6.1 WS server
- `ws://0.0.0.0:${STATEBUS_PORT}/state`
- 可选鉴权：header `x-api-key: <STATEBUS_API_KEY>`

### 6.2 Normal mode (single session)
当 `STATEBUS_SESSION_KEY=agent:main:main`（或其它具体 sessionKey）：
- statebus 每条消息就是一个 `AgentState` JSON。
- 只在 state 改变时广播（减少无意义刷新）。

### 6.3 Multi-session mode (session events feed)
当 `STATEBUS_SESSION_KEY=*`：
- 不做 reducer，不输出 AgentState。
- 只转发 **session 相关事件**（chat/agent），并附带 `sessionKey` 方便客户端筛选。

示例：
```json
{"kind":"statebus.event","event":"chat","sessionKey":"agent:main:main","payload":{...}}
```

连接状态消息：
```json
{"kind":"statebus.status","ok":true,"sessionKey":"*","ts":123}
```

## 7. Gateway WS handshake / identity

本项目实现了最小 Gateway WS client：
- 等待服务端 `event:"connect.challenge"`（包含 nonce）
- 发送 `req method:"connect"`，带 device 认证 payload + signature
- 会把 `hello-ok.auth.deviceToken` 持久化到 `STATEBUS_IDENTITY_PATH`，用于下次免 token

关键点：
- `client.id` 需要是 Gateway 允许的常量（当前使用 `gateway-client`）。
- `caps` 请求了 `tool-events`，否则可能拿不到 tool 流。

## 8. Configuration

| Env | Default | Notes |
|---|---:|---|
| `OPENCLAW_GATEWAY_URL` | `ws://127.0.0.1:1877` | Gateway WS（推荐 loopback） |
| `OPENCLAW_GATEWAY_TOKEN` | (empty) | 若 Gateway 要求 token 才填 |
| `STATEBUS_SESSION_KEY` | `agent:main:main` | `*` 表示多 session 事件 feed |
| `STATEBUS_BIND` | `0.0.0.0` | statebus 监听地址 |
| `STATEBUS_PORT` | `8790` | statebus 端口 |
| `STATEBUS_API_KEY` | (empty) | 开启后客户端必须带 header |
| `STATEBUS_ERROR_HOLD_MS` | `2000` | ERROR 状态停留时间 |
| `STATEBUS_IDENTITY_PATH` | `~/.openclaw/identity/clawd-paw-gateway.json` | 存储 device key + deviceToken |

## 9. Security notes / TODO
- 目前 LAN 输出是 `ws://` + `x-api-key`，后续升级：
  - `wss://`
  - TLS fingerprint pinning
  - 更好的配对/密钥轮换
- 输出端支持多客户端，但未做 backpressure / resume。

## 10. Compatibility notes
- ESP-IDF 侧目前也实现了 statebus WS client（`esp_websocket_client`），用于显示 State/Tool。
- 如后续 Gateway 原生提供稳定的 `agent.state` / `state.subscribe` API，本项目只需替换 Input adapter，保持 Output 不变。
