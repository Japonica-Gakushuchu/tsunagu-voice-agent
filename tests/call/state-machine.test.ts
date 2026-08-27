import { describe, expect, it } from "vitest";

import {
  CallStateMachine,
  InvalidCallTransitionError,
} from "../../apps/voice-gateway/src/call/state-machine.js";

describe("CallStateMachine", () => {
  it("allows the normal inbound call lifecycle", () => {
    const machine = new CallStateMachine();

    expect(machine.transition("validate_webhook")).toBe("webhook_validated");
    expect(machine.transition("request_stream")).toBe("stream_requested");
    expect(machine.transition("connect_stream")).toBe("stream_connected");
    expect(machine.transition("connect_realtime")).toBe("realtime_connecting");
    expect(machine.transition("activate")).toBe("active");
    expect(machine.transition("stream_stopped")).toBe("completed");
  });

  it("rejects a transition that skips webhook validation", () => {
    const machine = new CallStateMachine();

    expect(() => machine.transition("request_stream")).toThrow(
      InvalidCallTransitionError,
    );
    expect(machine.state).toBe("created");
  });

  it("does not allow a completed call to restart", () => {
    const machine = new CallStateMachine();
    machine.transition("validate_webhook");
    machine.transition("request_stream");
    machine.transition("stream_stopped");

    expect(() => machine.transition("connect_stream")).toThrow(
      InvalidCallTransitionError,
    );
  });
});
