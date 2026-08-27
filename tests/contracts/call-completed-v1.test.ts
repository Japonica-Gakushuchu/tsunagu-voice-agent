import { describe, expect, it } from "vitest";

import {
  callCompletedV1Schema,
  createCallCompletedV1,
} from "../../packages/contracts/src/call-completed-v1.js";

describe("call.completed.v1", () => {
  it("contains metadata but no provider IDs, phone numbers, audio, or transcript", () => {
    const event = createCallCompletedV1({
      callSessionId: "d4f33761-4606-4c67-9836-d8b761531628",
      direction: "inbound",
      outcome: "completed",
      startedAt: new Date("2026-08-27T00:00:00.000Z"),
      endedAt: new Date("2026-08-27T00:01:00.000Z"),
      disconnectReason: "remote_hangup",
    });

    expect(callCompletedV1Schema.parse(event).data.duration_ms).toBe(60_000);
    expect(JSON.stringify(event)).not.toMatch(
      /phone|transcript|audio|call_sid|stream_sid/i,
    );
  });

  it("rejects unknown fields", () => {
    const result = callCompletedV1Schema.safeParse({
      event_id: "d4f33761-4606-4c67-9836-d8b761531628",
      event_type: "call.completed.v1",
      occurred_at: "2026-08-27T00:00:00.000Z",
      data: {
        call_session_id: "a31219f0-5384-48e0-a2c6-e7bb9e928cd6",
        direction: "inbound",
        outcome: "completed",
        started_at: "2026-08-27T00:00:00.000Z",
        ended_at: "2026-08-27T00:01:00.000Z",
        duration_ms: 60_000,
        disconnect_reason: "remote_hangup",
        transcript: "must not be accepted",
      },
    });

    expect(result.success).toBe(false);
  });
});
