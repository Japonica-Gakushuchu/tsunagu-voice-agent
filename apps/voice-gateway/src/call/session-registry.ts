import { randomUUID } from "node:crypto";

import { CallStateMachine } from "./state-machine.js";

export interface CallSession {
  id: string;
  direction: "inbound";
  startedAt: Date;
  stateMachine: CallStateMachine;
  claimed: boolean;
  familyId?: string;
  subjectId?: string;
}

export class CallSessionRegistry {
  readonly #sessions = new Map<string, CallSession>();

  get size(): number {
    return this.#sessions.size;
  }

  createInbound(identity?: { familyId: string; subjectId: string }): CallSession {
    const session: CallSession = {
      id: randomUUID(),
      direction: "inbound",
      startedAt: new Date(),
      stateMachine: new CallStateMachine(),
      claimed: false,
      ...(identity ? { familyId: identity.familyId, subjectId: identity.subjectId } : {}),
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
