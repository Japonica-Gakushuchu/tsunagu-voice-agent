import { randomUUID } from "node:crypto";

import { CallStateMachine } from "./state-machine.js";
import type { SubjectIdentityV1 } from "../../../../packages/contracts/src/subject-identity-v1.js";

export interface CallSession {
  id: string;
  direction: "inbound" | "outbound";
  startedAt: Date;
  stateMachine: CallStateMachine;
  claimed: boolean;
  subject?: SubjectIdentityV1;
}

export class CallSessionRegistry {
  readonly #sessions = new Map<string, CallSession>();

  get size(): number {
    return this.#sessions.size;
  }

  createInbound(subject?: SubjectIdentityV1): CallSession {
    return this.#create("inbound", subject);
  }

  createOutbound(subject?: SubjectIdentityV1): CallSession {
    return this.#create("outbound", subject);
  }

  #create(
    direction: CallSession["direction"],
    subject?: SubjectIdentityV1,
  ): CallSession {
    const session: CallSession = {
      id: randomUUID(),
      direction,
      startedAt: new Date(),
      stateMachine: new CallStateMachine(),
      claimed: false,
      ...(subject ? { subject } : {}),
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
