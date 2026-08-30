import { randomUUID } from "node:crypto";

import { CallStateMachine } from "./state-machine.js";

export interface CallSession {
  id: string;
  direction: "inbound" | "outbound";
  startedAt: Date;
  stateMachine: CallStateMachine;
  claimed: boolean;
}

export class CallSessionRegistry {
  readonly #sessions = new Map<string, CallSession>();

  get size(): number {
    return this.#sessions.size;
  }

  createInbound(): CallSession {
    return this.#create("inbound");
  }

  createOutbound(): CallSession {
    return this.#create("outbound");
  }

  #create(direction: CallSession["direction"]): CallSession {
    const session: CallSession = {
      id: randomUUID(),
      direction,
      startedAt: new Date(),
      stateMachine: new CallStateMachine(),
      claimed: false,
    };
    this.#sessions.set(session.id, session);
    return session;
  }

  claim(id: string): CallSession | undefined {
    const session = this.#sessions.get(id);
    if (session === undefined || session.claimed) {
      return undefined;
    }
    session.claimed = true;
    return session;
  }

  delete(id: string): void {
    this.#sessions.delete(id);
  }
}
