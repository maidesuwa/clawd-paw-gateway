import type { AgentEvent, AgentState, AgentStateKind, ChatEvent } from "./types.js";

const TOOL_PHASE_START = new Set(["start"]);
const TOOL_PHASE_END = new Set(["result"]);

export type ReducerConfig = {
  sessionKey: string;
  errorHoldMs: number;
};

export class StateReducer {
  private readonly sessionKey: string;
  private readonly errorHoldMs: number;

  private runIdToSessionKey = new Map<string, string>();
  private currentRunId: string | null = null;

  private activeToolById = new Map<string, string>();
  private errorTimer: NodeJS.Timeout | null = null;

  private state: AgentState;

  constructor(cfg: ReducerConfig) {
    this.sessionKey = cfg.sessionKey;
    this.errorHoldMs = cfg.errorHoldMs;

    this.state = {
      sessionKey: this.sessionKey,
      state: "OFFLINE",
      ts: Date.now(),
    };
  }

  getState(): AgentState {
    return this.state;
  }

  setOffline(note?: string): AgentState | null {
    return this.setState({
      sessionKey: this.sessionKey,
      state: "OFFLINE",
      ts: Date.now(),
      note,
    });
  }

  setOnlineIdle(): AgentState | null {
    return this.setState({
      sessionKey: this.sessionKey,
      state: "IDLE",
      ts: Date.now(),
    });
  }

  onChatEvent(evt: ChatEvent): AgentState | null {
    this.runIdToSessionKey.set(evt.runId, evt.sessionKey);
    if (evt.sessionKey !== this.sessionKey) return null;

    if (evt.state === "delta") {
      this.currentRunId = evt.runId;
      return this.updateActiveState();
    }

    if (evt.state === "final") {
      this.clearRun();
      return this.setOnlineIdle();
    }

    if (evt.state === "aborted" || evt.state === "error") {
      this.currentRunId = evt.runId;
      const changed = this.setState({
        sessionKey: this.sessionKey,
        state: "ERROR",
        runId: evt.runId,
        ts: Date.now(),
        note: evt.errorMessage || evt.stopReason,
      });
      this.scheduleErrorRecovery();
      return changed;
    }

    return null;
  }

  onAgentEvent(evt: AgentEvent): AgentState | null {
    const mappedSessionKey = this.runIdToSessionKey.get(evt.runId);
    if (mappedSessionKey && mappedSessionKey !== this.sessionKey) return null;

    // If we haven't seen a chat event yet, only act when this run becomes current.
    if (!mappedSessionKey && this.currentRunId && evt.runId !== this.currentRunId) return null;

    if (evt.stream !== "tool") return null;

    const phase = String(evt.data?.phase ?? "");
    const name = String(evt.data?.name ?? "").trim();
    const toolCallId = String(evt.data?.toolCallId ?? "").trim();

    if (!name || !toolCallId) return null;

    if (TOOL_PHASE_START.has(phase)) {
      this.activeToolById.set(toolCallId, name);
      if (this.currentRunId === null) this.currentRunId = evt.runId;
      return this.updateActiveState();
    }

    if (TOOL_PHASE_END.has(phase)) {
      this.activeToolById.delete(toolCallId);
      return this.updateActiveState();
    }

    return null;
  }

  private clearRun() {
    this.currentRunId = null;
    this.activeToolById.clear();
    if (this.errorTimer) {
      clearTimeout(this.errorTimer);
      this.errorTimer = null;
    }
  }

  private scheduleErrorRecovery() {
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => {
      this.clearRun();
      this.setOnlineIdle();
    }, this.errorHoldMs);
  }

  private updateActiveState(): AgentState | null {
    if (!this.currentRunId) return this.setOnlineIdle();

    const latestTool = [...this.activeToolById.values()].at(-1);
    if (latestTool) {
      return this.setState({
        sessionKey: this.sessionKey,
        state: "TOOLING",
        runId: this.currentRunId,
        tool: latestTool,
        ts: Date.now(),
      });
    }

    return this.setState({
      sessionKey: this.sessionKey,
      state: "THINKING",
      runId: this.currentRunId,
      ts: Date.now(),
    });
  }

  private setState(next: AgentState): AgentState | null {
    if (sameState(this.state, next)) return null;
    this.state = next;
    return next;
  }
}

function sameState(a: AgentState, b: AgentState): boolean {
  return (
    a.sessionKey === b.sessionKey &&
    a.state === b.state &&
    a.runId === b.runId &&
    a.tool === b.tool &&
    (a.note ?? "") === (b.note ?? "")
  );
}
