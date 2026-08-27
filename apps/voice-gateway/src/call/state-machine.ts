export const CALL_STATES = [
  "created",
  "webhook_validated",
  "stream_requested",
  "stream_connected",
  "realtime_connecting",
  "active",
  "ending",
  "completed",
  "failed",
] as const;

export type CallState = (typeof CALL_STATES)[number];

export const CALL_TRANSITION_EVENTS = [
  "validate_webhook",
  "request_stream",
  "connect_stream",
  "connect_realtime",
  "activate",
  "request_end",
  "stream_stopped",
  "fail",
] as const;

export type CallTransitionEvent = (typeof CALL_TRANSITION_EVENTS)[number];

const transitions: Readonly<
  Partial<Record<CallState, Partial<Record<CallTransitionEvent, CallState>>>>
> = {
  created: {
    validate_webhook: "webhook_validated",
    fail: "failed",
  },
  webhook_validated: {
    request_stream: "stream_requested",
    fail: "failed",
  },
  stream_requested: {
    connect_stream: "stream_connected",
    request_end: "ending",
    stream_stopped: "completed",
    fail: "failed",
  },
  stream_connected: {
    connect_realtime: "realtime_connecting",
    request_end: "ending",
    stream_stopped: "completed",
    fail: "failed",
  },
  realtime_connecting: {
    activate: "active",
    request_end: "ending",
    stream_stopped: "completed",
    fail: "failed",
  },
  active: {
    request_end: "ending",
    stream_stopped: "completed",
    fail: "failed",
  },
  ending: {
    stream_stopped: "completed",
    fail: "failed",
  },
};

export class InvalidCallTransitionError extends Error {
  constructor(state: CallState, event: CallTransitionEvent) {
    super(`Call transition ${event} is not allowed from ${state}`);
    this.name = "InvalidCallTransitionError";
  }
}

export class CallStateMachine {
  #state: CallState = "created";

  get state(): CallState {
    return this.#state;
  }

  transition(event: CallTransitionEvent): CallState {
    const nextState = transitions[this.#state]?.[event];
    if (nextState === undefined) {
      throw new InvalidCallTransitionError(this.#state, event);
    }

    this.#state = nextState;
    return this.#state;
  }
}
