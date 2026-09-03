import { describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";
describe("public trends", () => {
  it("deduplicates by family and exposes no identity or evidence", () => {
    const cipher = createPlaintextTestCipher(); const store = new AnalysisStore(":memory:", { cipher }); const now = new Date("2026-09-04T00:00:00Z");
    for (let index = 1; index <= 2; index++) {
      const familyId = `family-${index}`; const subjectId = `senior-${index}`; store.registerFamilyMember({ familyId, personId: subjectId, role: "senior" });
      const analysis = createAnalysisFixture(now.toISOString()); analysis.dailyState.meal = { status: "reported_state", summary: "食事した", evidence: [{ speaker: "user", text: "秘密の食事内容" }], conflictingEvidence: false };
      store.save({ callId: `call-${index}`, familyId, subjectId, transcript: "秘密", analysis });
    }
    const rows = store.generatePublicTrends(now, 2); expect(rows.find((row) => row.category === "meal" && row.period === "7d")?.familyCount).toBe(2);
    expect(JSON.stringify(rows)).not.toContain("family-"); expect(JSON.stringify(rows)).not.toContain("秘密"); store.close(); cipher.destroy();
  });
});
