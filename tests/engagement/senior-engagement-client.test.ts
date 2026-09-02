import { describe, expect, it, vi } from "vitest";

import { SeniorEngagementClient } from "../../apps/voice-gateway/src/engagement/senior-engagement-client.js";

describe("SeniorEngagementClient", () => {
  it("reserves a person-scoped call sequence without sending transcript", async () => {
    let request: RequestInit | undefined;
    const client = new SeniorEngagementClient({
      apiUrl: "https://family.example/api/internal/observations",
      apiToken: "secret",
    }, {
      fetchImpl: vi.fn(async (_url, init) => {
        request = init;
        return Response.json({
          accepted: true,
          call_sequence_number: 3,
          contact_preference: "active",
        });
      }),
    });

    await expect(client.prepareCall({
      conversationId: "00000000-0000-4000-8000-000000000001",
      subject: {
        family_id: "00000000-0000-4000-8000-000000000010",
        person_id: "00000000-0000-4000-8000-000000000011",
      },
      initiatedBy: "user",
      startedAt: "2026-09-02T00:00:00.000Z",
      introPolicyVersion: "family_supported_ai_v1",
      conversationPolicyVersion: "senior_conversation_v4",
    })).resolves.toMatchObject({ call_sequence_number: 3 });

    const body = JSON.parse(String(request?.body));
    expect(body).not.toHaveProperty("transcript");
    expect(body).toMatchObject({ initiated_by: "user", person_id: expect.any(String) });
  });
});
