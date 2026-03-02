# PRD: Nomi MVP (Clawd Paw Dashboard)

## 0. One-liner
**Nomi** 是一个桌面小机器人屏（ESP32-S3-BOX-3B），用极低打扰的方式展示 OpenClaw 当前“运行态”（是否在跑，是否在调用工具，是否出错）。

---

## 1) WHY（为什么做）

### 1.1 Problem
- OpenClaw 在跑任务时，“现在在想还是卡了、在用啥工具、是否报错”通常要打开终端/日志/聊天窗口确认，很打断。
- 你需要一个**物理世界的一眼状态**，像服务器状态灯一样：抬头就知道。

### 1.2 Why now
- 轮询（HTTP `/status`）只能做到秒级，且不稳定，很难达到「像实时一样」的体验。
- Gateway 已经有 WS 事件流（push），用它才能把延迟压到 200ms 量级。

### 1.3 Principles / constraints
- **安全边界优先**：OpenClaw Gateway 保持 loopback，不暴露到 LAN。
- **MVP 先纯展示**：不做输入，不做机器人交互。
- **协议稳定**：上游事件可能变化，但下游设备需要稳定的状态模型。

---

## 2) WHAT（做什么）

### 2.1 MVP scope
Nomi MVP 展示以下信息：

#### A. 核心运行态（必须）
状态集合（定死）：
- `OFFLINE`
- `IDLE`
- `THINKING`
- `TOOLING`（显示 tool 名）
- `ERROR`（显示 2 秒后自动回到 `IDLE`）

#### B. 目标 session（必须）
- 默认目标 session：**main session**（通常是 `agent:main:main`）
- 允许配置成任意 `sessionKey`

#### C. 延迟目标（必须）
- **200ms 内响应状态变化**（以 statebus 收到事件到客户端 UI 更新为准）

### 2.2 Non-goals
- 不做输入（按钮/触摸/语音）。
- 不做聊天内容展示。
- 不暴露 Gateway 到 LAN。
- 不做 TLS（先 `ws://` + `x-api-key`）；TLS 作为后续版本。

### 2.3 User stories
1. **作为用户**，我发起一个任务后，Nomi 能在 200ms 量级显示 `THINKING`，当进入工具调用时显示 `TOOLING + tool 名`。
2. **作为用户**，当任务结束，Nomi 立即回 `IDLE`。
3. **作为用户**，当 run aborted/error，Nomi 显示 `ERROR` 2 秒，之后回 `IDLE`（避免长期红屏影响可读性）。
4. **作为用户**，当 Gateway/订阅器断线或长时间无事件，Nomi 显示 `OFFLINE`。

### 2.4 Success criteria (acceptance)
- ✅ state 切换可观察到明显“实时性”：工具 start → TOOLING；tool result → THINKING；run final → IDLE。
- ✅ WS 断线或 10s 无事件：进入 OFFLINE。
- ✅ ERROR 进入后 2s 自动回 IDLE。
- ✅ 稳定运行 8 小时无内存暴涨、无死循环重连。

---

## 3) HOW（怎么做）

### 3.1 Architecture (MVP)

```
OpenClaw Gateway (loopback WS)
        |
        | ws://127.0.0.1:1877
        v
clawd-paw-gateway (subscriber + reducer)
  - consumes Gateway WS events
  - reduces -> AgentState
  - exposes LAN WS statebus
        |
        | ws://0.0.0.0:8790/state  (x-api-key optional)
        v
Nomi device (ESP32-S3-BOX-3B)
  - WS client updates State/Tool in UI
```

关键结论（必须遵守）：
- **实时必须吃 Gateway WS 事件流，不要轮询 status。**

> 注：HTTP bridge `/status` 可用于“健康点/版本/渠道 presence”等慢信息，但**不参与运行态**。

### 3.2 Real-time signal sources (from Gateway)
MVP 只需要两类事件：

1) `event: "chat"`
- `payload.runId`
- `payload.sessionKey`
- `payload.state`: `delta | final | aborted | error`

它是 run 生命周期的权威来源（开始/结束/失败）。

2) `event: "agent"`
- `payload.runId`
- `payload.stream`
- 当 `stream:"tool"` 时，关注 `data.phase` / `data.name`（以及 toolCallId）

它是“正在用什么工具”的来源。

### 3.3 State model (stable output)
下游稳定模型：

```ts
export type AgentStateKind = "OFFLINE" | "IDLE" | "THINKING" | "TOOLING" | "ERROR";

export type AgentState = {
  sessionKey: string;
  state: AgentStateKind;
  runId?: string;
  tool?: string;
  ts: number;      // unix ms
  note?: string;
};
```

### 3.4 State machine rules (定死)
对“选中的 sessionKey”，维护：
- `currentRunId`
- `activeToolName`（或 active tool set）

规则：
- `OFFLINE`：订阅器与 Gateway WS 断开，或超过阈值未收到任何 event
- `IDLE`：没有 `currentRunId`
- `THINKING`：有 `currentRunId` 且没有 `activeToolName`
- `TOOLING`：收到 `agent(stream=tool, phase=start, name=...)`
- `ERROR`：收到 `chat.state in (aborted|error)`；保持 2s 后回 `IDLE`

### 3.5 Output protocol (statebus)
- Endpoint: `ws://<host>:8790/state`
- Auth (optional): `x-api-key: <STATEBUS_API_KEY>`

Normal mode（单 session）：
- 直接推 `AgentState` JSON
- 仅在状态变化时 broadcast（减少噪声）

Multi-session mode（可选能力）：
- `STATEBUS_SESSION_KEY=*`
- 推 `chat/agent` 的 session 事件（带 `sessionKey`），客户端筛选

### 3.6 Config
- `STATEBUS_SESSION_KEY`：默认 `agent:main:main`（main session），可改任意 sessionKey
- `STATEBUS_PORT`：默认 `8790`
- `STATEBUS_API_KEY`：可选
- `STATEBUS_ERROR_HOLD_MS`：默认 `2000`
- `OPENCLAW_GATEWAY_URL`：默认 `ws://127.0.0.1:1877`

### 3.7 Security
- Gateway loopback only。
- LAN 输出用 `x-api-key`。
- 后续迭代：WSS + 设备配对 + 密钥轮换。

---

## 4) UX / UI (Nomi MVP)

### 4.1 On-screen copy
- Title: `OpenClaw Runtime` / `Nomi`（任选其一，MVP 可先 OpenClaw Runtime）
- Line 1: `State: <STATE>`
- Line 2: `Tool: <tool>`（仅 TOOLING 时显示，其它状态隐藏）

### 4.2 Offline behavior
- WS disconnect：立即 OFFLINE。
- WS connected 但 10s 无任何消息：OFFLINE（避免“假在线”）。

---

## 5) Rollout plan
1) 在 Gateway host 上启动 `clawd-paw-gateway`。
2) Nomi 设备改为连 statebus WS 更新 State/Tool。
3) 观察 1-2 天稳定性，记录：重连次数、断线原因、tool phase 字段稳定性。

---

## 6) Open questions
- “main session”的精确定义：目前默认 `agent:main:main`，是否需要自动跟随“最近活跃 session”？
- tool 名是否需要映射（人话化/白名单）？
- ERROR 是否需要展示错误原因/简短 note？

---

## Appendix: Related docs
- [SPEC.md](./SPEC.md): engineering spec (protocol + reducer details)
