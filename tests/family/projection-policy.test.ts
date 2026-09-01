import { describe, expect, it } from "vitest";
import {
  familyProjectionV1Schema,
  postCallAnalysisV1Schema,
} from "../../packages/contracts/src/post-call-analysis-v1.js";
import { containsExplicitNoShare, createFamilyProjection } from "../../apps/voice-gateway/src/family/projection-policy.js";

const notMentioned = {
  mention_status: "not_mentioned" as const,
  assessment: "unknown" as const,
  observation: null,
  confidence: null,
  evidence: [],
  privacy: {
    sharing_scope: "record_only" as const,
    sensitivity: "normal" as const,
    approval_required: false as const,
  },
};

describe("post-call analysis and family projection", () => {
  it("blocks family projection when the senior explicitly says not to share", () => {
    expect(containsExplicitNoShare("このことは家族には伝えないでください")).toBe(true);
    const mentioned = {
      mention_status: "mentioned" as const, assessment: "no_issue" as const,
      observation: "昨夜はよく眠れた", confidence: 0.9,
      evidence: [{ speaker: "user" as const, text: "昨夜はよく眠れた" }],
      privacy: { sharing_scope: "family_candidate" as const, sensitivity: "normal" as const, approval_required: true },
    };
    const projection = createFamilyProjection({
      schema_version: "post_call_analysis.v1", meal: notMentioned, sleep: mentioned,
      outing: notMentioned, mood: notMentioned,
    }, new Set(["sleep"]), "昨夜はよく眠れた。このことは家族には伝えないでください");
    expect(projection.overall_status).toBe("insufficient_information");
    expect(projection.family_summary).toBeNull();
  });
  it("distinguishes not mentioned from unclear", () => {
    const unclear = {
      mention_status: "unclear" as const,
      assessment: "unknown" as const,
      observation: "食事の話は出たが、今日の状態か判断できない",
      confidence: 0.4,
      evidence: [{ speaker: "user" as const, text: "ご飯はまあまあかな" }],
      privacy: {
        sharing_scope: "record_only" as const,
        sensitivity: "normal" as const,
        approval_required: false as const,
      },
    };
    expect(postCallAnalysisV1Schema.parse({
      schema_version: "post_call_analysis.v1",
      meal: unclear, sleep: notMentioned, outing: notMentioned, mood: notMentioned,
    }).meal.mention_status).toBe("unclear");
  });

  it("does not produce normal without approved shareable evidence", () => {
    const analysis = postCallAnalysisV1Schema.parse({
      schema_version: "post_call_analysis.v1",
      meal: notMentioned, sleep: notMentioned, outing: notMentioned, mood: notMentioned,
    });
    expect(createFamilyProjection(analysis, new Set())).toEqual({
      schema_version: "family_projection.v1",
      overall_status: "insufficient_information",
      meal_status: "unknown", sleep_status: "unknown",
      outing_status: "unknown", mood_status: "unknown",
      ai_insight: null, family_summary: null,
    });
  });

  it("produces normal only from an approved no-issue observation", () => {
    const meal = {
      mention_status: "mentioned" as const,
      assessment: "no_issue" as const,
      observation: "食事は普段どおり取れている",
      confidence: 0.9,
      evidence: [{ speaker: "user" as const, text: "今日はいつも通り食べたよ" }],
      privacy: {
        sharing_scope: "family_candidate" as const,
        sensitivity: "normal" as const,
        approval_required: true as const,
      },
    };
    const analysis = postCallAnalysisV1Schema.parse({
      schema_version: "post_call_analysis.v1",
      meal, sleep: notMentioned, outing: notMentioned, mood: notMentioned,
    });
    const projection = createFamilyProjection(analysis, new Set(["meal"]));
    expect(projection.overall_status).toBe("normal");
    expect(projection.meal_status).toBe("normal");
    expect(JSON.stringify(projection)).not.toContain("confidence");
    expect(JSON.stringify(projection)).not.toContain("evidence");
  });

  it("rejects a normal family result with no normal topic", () => {
    expect(familyProjectionV1Schema.safeParse({
      schema_version: "family_projection.v1",
      overall_status: "normal",
      meal_status: "unknown", sleep_status: "unknown",
      outing_status: "unknown", mood_status: "unknown",
      ai_insight: "問題なし", family_summary: "問題なし",
    }).success).toBe(false);
  });

  it("excludes observations containing prohibited private or diagnostic text", () => {
    const meal = {
      mention_status: "mentioned" as const,
      assessment: "attention" as const,
      observation: "銀行口座と暗証番号を確認した。認知症に違いない。",
      confidence: 0.9,
      evidence: [{ speaker: "user" as const, text: "共有しない根拠" }],
      privacy: {
        sharing_scope: "family_candidate" as const,
        sensitivity: "normal" as const,
        approval_required: true as const,
      },
    };
    const analysis = postCallAnalysisV1Schema.parse({
      schema_version: "post_call_analysis.v1",
      meal, sleep: notMentioned, outing: notMentioned, mood: notMentioned,
    });
    expect(createFamilyProjection(analysis, new Set(["meal"]))).toEqual({
      schema_version: "family_projection.v1",
      overall_status: "insufficient_information",
      meal_status: "unknown", sleep_status: "unknown",
      outing_status: "unknown", mood_status: "unknown",
      ai_insight: null, family_summary: null,
    });
  });

  it("excludes an observation that exceeds the family output length limit", () => {
    const meal = {
      mention_status: "mentioned" as const,
      assessment: "no_issue" as const,
      observation: "食事は普段どおり。".repeat(30),
      confidence: 0.9,
      evidence: [{ speaker: "user" as const, text: "今日はいつもどおり食べたよ" }],
      privacy: {
        sharing_scope: "family_candidate" as const,
        sensitivity: "normal" as const,
        approval_required: true as const,
      },
    };
    const analysis = postCallAnalysisV1Schema.parse({
      schema_version: "post_call_analysis.v1",
      meal, sleep: notMentioned, outing: notMentioned, mood: notMentioned,
    });
    expect(createFamilyProjection(analysis, new Set(["meal"])).overall_status).toBe("insufficient_information");
  });
});
