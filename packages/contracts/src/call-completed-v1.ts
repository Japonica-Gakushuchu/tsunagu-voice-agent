import { randomUUID } from "node:crypto";

import { z } from "zod";

export const callCompletedV1Schema = z
  .object({
    event_id: z.string().uuid(),
    event_type: z.literal("call.completed.v1"),
    occurred_at: z.string().datetime({ offset: true }),
    data: z
      .object({
        call_session_id: z.string().uuid(),
        subject_id: z.string().min(1).max(128).optional(),
        direction: z.enum(["inbound", "outbound"]),
        outcome: z.enum(["completed", "failed", "incomplete"]),
        started_at: z.string().datetime({ offset: true }),
        ended_at: z.string().datetime({ offset: true }),
        duration_ms: z.number().int().nonnegative(),
        disconnect_reason: z.enum([
          "remote_hangup",
          "media_stream_disconnected",
          "realtime_provider_error",
          "natural_conversation_end",
          "maximum_duration_reached",
          "gateway_shutdown",
          "unknown",
        ]),
      })
      .strict(),
  })
  .strict();

export type CallCompletedV1 = z.infer<typeof callCompletedV1Schema>;
export type CallDisconnectReason = CallCompletedV1["data"]["disconnect_reason"];

export interface CreateCallCompletedV1Input {
  callSessionId: string;
  direction: CallCompletedV1["data"]["direction"];
  outcome: CallCompletedV1["data"]["outcome"];
  startedAt: Date;
  endedAt: Date;
  disconnectReason: CallDisconnectReason;
  subjectId?: string;
}

export function createCallCompletedV1(
  input: CreateCallCompletedV1Input,
): CallCompletedV1 {
  const data = {
    call_session_id: input.callSessionId,
    direction: input.direction,
    outcome: input.outcome,
    started_at: input.startedAt.toISOString(),
    ended_at: input.endedAt.toISOString(),
    duration_ms: Math.max(0, input.endedAt.getTime() - input.startedAt.getTime()),
    disconnect_reason: input.disconnectReason,
    ...(input.subjectId === undefined ? {} : { subject_id: input.subjectId }),
  };

  return callCompletedV1Schema.parse({
    event_id: randomUUID(),
    event_type: "call.completed.v1",
    occurred_at: input.endedAt.toISOString(),
    data,
  });
}
