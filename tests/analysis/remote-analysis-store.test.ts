import { describe, expect, it, vi } from "vitest";

import { RemoteAnalysisStore } from "../../apps/voice-gateway/src/analysis/remote-analysis-store.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";

describe("RemoteAnalysisStore", () => {
  it("loads validated history and sends an idempotent call analysis payload", async () => {
    const analysis = createAnalysisFixture();
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("analysis-history")) {
        return new Response(JSON.stringify({ items: [{
          call_id: "call-1",
          transcript: "user: hello",
          analysis,
          analyzed_at: analysis.analysisMetadata.analyzedAt,
        }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        call_id: "call-2",
        family_id: "family-1",
        person_id: "person-1",
      });
      return new Response(null, { status: 204 });
    });
    const store = new RemoteAnalysisStore({
      baseUrl: "https://data.example.test",
      apiKey: "k".repeat(32),
    }, { fetchImpl });

    const history = await store.findHistory({
      familyId: "family-1",
      subjectId: "person-1",
      before: "2026-09-02T00:00:00.000Z",
      maxAgeDays: 30,
      limit: 30,
    });
    expect(history).toEqual([analysis]);
    await store.save({
      callId: "call-2",
      familyId: "family-1",
      subjectId: "person-1",
      transcript: "user: updated",
      analysis,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
