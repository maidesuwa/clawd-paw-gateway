# clawd-paw-gateway

A tiny **Gateway event subscriber** that reduces OpenClaw realtime events into a single `AgentState` stream and broadcasts it over a LAN WebSocket.

## Requirements
- Node.js 20+
- OpenClaw Gateway running on the same host (connects to loopback WS)

## Install
```bash
git clone https://github.com/maidesuwa/clawd-paw-gateway.git
cd clawd-paw-gateway
npm install
```

## Configure
Create `.env`:
```bash
# Which OpenClaw session to track
# - agent:main:main (default) => reduce to AgentState
# - * => forward session-related chat/agent events for ALL sessions
STATEBUS_SESSION_KEY=agent:main:main

# Output WS server (LAN)
STATEBUS_BIND=0.0.0.0
STATEBUS_PORT=8790
STATEBUS_API_KEY=change-me

# Gateway WS (loopback)
OPENCLAW_GATEWAY_URL=ws://127.0.0.1:1877

# If your gateway requires it
OPENCLAW_GATEWAY_TOKEN=

# Optional: where to store device identity + device token
# STATEBUS_IDENTITY_PATH=~/.openclaw/identity/clawd-paw-gateway.json
```

## Run
Dev:
```bash
npm run dev
```

Prod:
```bash
npm run build
npm start
```

## Consume the state stream
Connect from any client on your LAN:
```bash
# Example with wscat
npx wscat -c ws://<gateway-host-ip>:8790/state -H "x-api-key: change-me"
```

In normal mode (`STATEBUS_SESSION_KEY=agent:main:main`), each message is a JSON `AgentState`:
```json
{"sessionKey":"agent:main:main","state":"IDLE","ts":0}
```

## TODO
- Upgrade output server to WSS (TLS)
- Device pairing / better auth for state clients
- Multi-session subscriptions


### Multi-session (session events) mode
Set `STATEBUS_SESSION_KEY=*` to forward *session-related* events (chat/agent) for all sessions to clients.
Messages look like:
```json
{"kind":"statebus.event","event":"chat","sessionKey":"agent:main:main","payload":{...}}
```
Note: non-session events (connect/tick/etc.) are not forwarded; agent events are forwarded only after we can map runId -> sessionKey.


## Spec
See [SPEC.md](./SPEC.md).

## PRD
See [PRD.md](./PRD.md).
