import { describe, expect, it, vi } from "vitest";

import type { ConversationUxMetricsV1 } from "../../packages/contracts/src/conversation-ux-metrics-v1.js";
import { createConversationTranscriptReadyV1 } from "../../packages/contracts/src/conversation-transcript-ready-v1.js";
import {
  ObservationHandoff,
} from "../../apps/voice-gateway/src/observability/observation-handoff.js";
import type { OutboundDelivery } from "../../apps/voice-gateway/src/observability/delivery-outbox.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";

const familyShareAll = {
  general_health: "family_share",
  daily_life: "family_share",
  personal_worries: "family_share",
  family_complaints: "family_share",
  money: "family_share",
  important_safety: "family_share",
} as const;

const event: ConversationUxMetricsV1 = {
  event_id: "00000000-0000-4000-8000-000000000101",
  event_type: "conversation.ux.metrics.v1",
  occurred_at: "2026-09-01T03:00:00.000Z",
  data: {
    call_session_id: "00000000-0000-4000-8000-000000000102",
    source_transcript_event_id: "00000000-0000-4000-8000-000000000103",
    preset: "A_STANDARD",
    user_turns: 2,
    assistant_turns: 2,
    assistant_response_length: {
      average_chars: 20,
      maximum_chars: 25,
      over_80_chars_turns: 0,
    },
    questions: {
      total_questions: 1,
      average_per_assistant_turn: 0.5,
      maximum_in_one_turn: 1,
      multi_question_turns: 0,
    },
    goal_coverage: {
      meal: true,
      sleep: false,
      outing: true,
      mood: false,
      activity: false,
      health_self_report: false,
      recent_events: true,
    },
    family_care_settings_snapshot: {
      ai: {
        speaking_speed: "normal",
        personality: "good_listener",
        voice_gender: "female",
      },
      privacy: familyShareAll,
    },
  },
};

const config = {
  apiUrl: "https://family.example.test/api/internal/observations",
  ingestKey: "x".repeat(32),
  defaultIdentity: {
    family_id: "00000000-0000-4000-8000-000000000010",
    person_id: "00000000-0000-4000-8000-000000000011",
  },
};

describe("ObservationHandoff", () => {
  it("publishes engagement booleans and mechanical metrics without transcript text", async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const handoff = new ObservationHandoff(config, {
      fetchImpl: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({ url: String(url), ...(init ? { init } : {}) });
        return Response.json({ stored: true }, { status: 201 });
      }),
    });
    const transcriptEvent = createConversationTranscriptReadyV1({
      callSessionId: event.data.call_session_id,
      subject: config.defaultIdentity,
      preset: "A_STANDARD",
      startedAt: new Date("2026-09-01T02:59:00.000Z"),
      endedAt: new Date(event.occurred_at),
      completionReason: "remote_hangup",
      transcript: [{
        sequence: 1,
        speaker: "user",
        text: "外へ複製しない秘密の発話",
        observed_at: event.occurred_at,
      }],
      responseStartLatenciesMs: [],
      interruptions: 2,
      callSequenceNumber: 2,
    });

    await handoff.sendSeniorEngagementValidation({
      event: transcriptEvent,
      aiIdentitySignals: {
        askedWhoAreYou: false,
        askedIfAi: true,
        aiIdentityConfusion: false,
        aiRejection: false,
      },
      engagementSignals: {
        explicitPositive: true,
        explicitNegative: false,
        wantsToTalkAgain: true,
        wantsLongerConversation: false,
        conversationBurden: false,
        requestedStopContact: false,
      },
    });

    expect(new URL(requests[0]?.url ?? "").pathname).toBe(
      "/api/internal/senior-engagement-metrics",
    );
    const body = JSON.parse(String(requests[0]?.init?.body));
    expect(body).toMatchObject({
      call_sequence_number: 2,
      interruption_overlap_count: 2,
      ai_identity_signals: { asked_if_ai: true },
      engagement_signals: { wants_to_talk_again: true },
    });
    expect(body).not.toHaveProperty("transcript");
    expect(JSON.stringify(body)).not.toContain("秘密の発話");
  });

  it("sends only structured observed goals and never sends transcript text", async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      return new Response(null, { status: 201 });
    });
    const handoff = new ObservationHandoff(config, { fetchImpl });

    await expect(handoff.send(event)).resolves.toBe(2);
    expect(requests).toHaveLength(2);
    const bodies = requests.map((request) => JSON.parse(String(request.init?.body)));
    expect(bodies.map((body) => body.category).sort()).toEqual(["meal", "outing"]);
    expect(bodies.every(
      (body) => body.family_id === config.defaultIdentity.family_id,
    )).toBe(true);
    expect(bodies.every(
      (body) => body.person_id === config.defaultIdentity.person_id,
    )).toBe(true);
    expect(bodies.every((body) => body.source === "self_reported")).toBe(true);
    expect(bodies.every((body) => !("transcript" in body))).toBe(true);
    expect(JSON.stringify(bodies)).not.toContain("recent_events");
    expect(new Headers(requests[0]?.init?.headers).get("authorization")).toBe(
      `Bearer ${config.ingestKey}`,
    );
  });

  it("does not call the API when no supported goal was observed", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const handoff = new ObservationHandoff(config, { fetchImpl });
    const emptyEvent: ConversationUxMetricsV1 = {
      ...event,
      data: {
        ...event.data,
        goal_coverage: {
          meal: false,
          sleep: false,
          outing: false,
          mood: false,
          activity: false,
          health_self_report: false,
          recent_events: true,
        },
      },
    };

    await expect(handoff.send(emptyEvent)).resolves.toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("publishes analyzed summaries without transcript evidence", async () => {
    const requests: { init: RequestInit | undefined }[] = [];
    const handoff = new ObservationHandoff(config, {
      fetchImpl: vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        requests.push({ init });
        return new Response(null, { status: 201 });
      }),
    });
    const analysis = createAnalysisFixture();
    analysis.dailyState.meal = {
      status: "reported_state",
      summary: "昼食を食べたとの申告がありました",
      evidence: [{ speaker: "user", text: "秘密を含む元発話" }],
      conflictingEvidence: false,
    };

    await expect(handoff.sendAnalysis({
      callSessionId: event.data.call_session_id,
      occurredAt: event.occurred_at,
      analysis,
      privacy: familyShareAll,
    })).resolves.toBe(1);

    const body = JSON.parse(String(requests[0]?.init?.body));
    expect(body).toMatchObject({
      event_id: `${event.data.call_session_id}:analysis:meal`,
      category: "meal",
      summary: "昼食を食べたとの申告がありました",
      source: "self_reported",
    });
    expect(JSON.stringify(body)).not.toContain("秘密を含む元発話");
    expect(body).not.toHaveProperty("evidence");
    expect(body).not.toHaveProperty("transcript");
  });

  it("keeps ai_only and unconfirmed categories out of observations and call results", async () => {
    const deliveries: OutboundDelivery[] = [];
    const handoff = new ObservationHandoff(config, {
      delivery: {
        async deliver(outbound) {
          deliveries.push(outbound);
          return "queued";
        },
      },
    });
    const analysis = createAnalysisFixture();
    analysis.dailyState.meal = {
      status: "reported_state",
      summary: "共有してよい食事",
      evidence: [],
      conflictingEvidence: false,
    };
    analysis.dailyState.activity = {
      status: "reported_change",
      summary: "AIだけの活動",
      evidence: [],
      conflictingEvidence: false,
    };
    analysis.dailyState.mood = {
      status: "reported_change",
      summary: "確認前の気分",
      evidence: [],
      conflictingEvidence: false,
    };
    const privacy = {
      ...familyShareAll,
      daily_life: "ai_only" as const,
      personal_worries: "confirm_before_share" as const,
      important_safety: "confirm_before_share" as const,
    };

    await expect(handoff.sendAnalysis({
      callSessionId: event.data.call_session_id,
      occurredAt: event.occurred_at,
      analysis,
      privacy,
    })).resolves.toBe(1);
    await handoff.sendCallResult({
      callSessionId: event.data.call_session_id,
      startedAt: "2026-09-01T02:55:00.000Z",
      endedAt: event.occurred_at,
      analysis,
      privacy,
    });

    const serialized = JSON.stringify(deliveries);
    expect(serialized).toContain("共有してよい食事");
    expect(serialized).not.toContain("AIだけの活動");
    expect(serialized).not.toContain("確認前の気分");
    const callResult = deliveries.find((item) => item.kind === "call_result");
    expect(callResult?.payload).toMatchObject({
      overall_status: "normal",
      daily_state: { meal: "共有してよい食事", activity: null, mood: null },
    });

    await expect(handoff.sendAnalysis({
      callSessionId: "00000000-0000-4000-8000-000000000199",
      occurredAt: event.occurred_at,
      analysis,
      privacy,
      explicitlyConfirmed: new Set(["personal_worries"]),
    })).resolves.toBe(2);
    expect(JSON.stringify(deliveries)).toContain("確認前の気分");
  });

  it("fails without exposing response content", async () => {
    const handoff = new ObservationHandoff(config, {
      fetchImpl: vi.fn(async () => new Response("sensitive upstream body", { status: 503 })),
    });

    await expect(handoff.send(event)).rejects.toMatchObject({
      code: "observation_http_error",
      httpStatus: 503,
    });
  });

  it("classifies call-result failures without exposing response content", async () => {
    const restrictedBody = "restricted call-result body";
    const handoff = new ObservationHandoff(config, {
      fetchImpl: vi.fn(async () =>
        new Response(restrictedBody, { status: 409 })
      ),
    });

    const error = await handoff.sendCallResult({
      callSessionId: event.data.call_session_id,
      startedAt: "2026-09-01T02:55:00.000Z",
      endedAt: event.occurred_at,
      analysis: createAnalysisFixture(),
      privacy: familyShareAll,
    }).catch((value: unknown) => value);

    expect(error).toMatchObject({
      code: "call_result_http_error",
      httpStatus: 409,
    });
    expect(JSON.stringify(error)).not.toContain(restrictedBody);
  });

  it("sends a caller-scoped call result for immediate family home updates", async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const handoff = new ObservationHandoff(config, {
      fetchImpl: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({ url: String(url), init });
        return new Response(null, { status: 201 });
      }),
    });
    const analysis = createAnalysisFixture();
    analysis.status = "attention";
    analysis.dailyState.meal = {
      status: "reported_state",
      summary: "昼食を食べたとの申告がありました",
      evidence: [{ speaker: "user", text: "保存しない元発話" }],
      conflictingEvidence: false,
    };
    analysis.dailyState.activity = {
      status: "reported_change",
      summary: "今日は外出せず家で過ごしたとのこと",
      evidence: [{ speaker: "user", text: "保存しない別の元発話" }],
      conflictingEvidence: false,
    };
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000020",
      person_id: "00000000-0000-4000-8000-000000000021",
    };

    await expect(handoff.sendCallResult({
      callSessionId: event.data.call_session_id,
      startedAt: "2026-09-01T02:55:00.000Z",
      endedAt: event.occurred_at,
      analysis,
      subject,
      privacy: familyShareAll,
    })).resolves.toBeUndefined();

    expect(new URL(requests[0]?.url ?? "").pathname).toBe(
      "/api/internal/call-results",
    );
    const body = JSON.parse(String(requests[0]?.init?.body));
    expect(body).toMatchObject({
      event_version: "call.result.v1",
      conversation_id: event.data.call_session_id,
      family_id: subject.family_id,
      person_id: subject.person_id,
      overall_status: "attention",
      daily_state: {
        meal: "昼食を食べたとの申告がありました",
        activity: "今日は外出せず家で過ごしたとのこと",
        sleep: null,
      },
    });
    expect(JSON.stringify(body)).not.toContain("保存しない元発話");
    expect(JSON.stringify(body)).not.toContain("evidence");
    expect(JSON.stringify(body)).not.toContain("transcript");
  });

  it("sends only safe Family Context summaries to the private endpoint", async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const handoff = new ObservationHandoff(config, {
      fetchImpl: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({ url: String(url), init });
        return Response.json({ stored: 1 }, { status: 201 });
      }),
    });

    await expect(handoff.sendFamilyContextInteractions({
      callSessionId: event.data.call_session_id,
      occurredAt: event.occurred_at,
      interactions: [{
        context_id: "00000000-0000-4000-8000-000000000301",
        discussed: true,
        user_response_observed: true,
        user_declined_topic: false,
        family_shareable: true,
        summary: "お孫さんの水泳大会を楽しみにしていました。",
      }],
    })).resolves.toBe(1);

    expect(new URL(requests[0]?.url ?? "").pathname).toBe(
      "/api/internal/family-context-interactions",
    );
    const body = JSON.parse(String(requests[0]?.init?.body));
    expect(body).toMatchObject({
      event_version: "family_context.interactions.v1",
      family_id: config.defaultIdentity.family_id,
      person_id: config.defaultIdentity.person_id,
      conversation_id: event.data.call_session_id,
    });
    expect(JSON.stringify(body)).not.toMatch(/transcript|evidence|元発話/iu);
  });

  it("hands every asynchronous MIMORIA write to durable delivery", async () => {
    const deliveries: OutboundDelivery[] = [];
    const handoff = new ObservationHandoff(config, {
      delivery: {
        async deliver(outbound) {
          deliveries.push(outbound);
          return "queued";
        },
      },
    });
    const analysis = createAnalysisFixture();
    analysis.dailyState.meal = {
      status: "reported_state",
      summary: "昼食を食べたとの申告がありました",
      evidence: [],
      conflictingEvidence: false,
    };

    await expect(handoff.sendAnalysis({
      callSessionId: event.data.call_session_id,
      occurredAt: event.occurred_at,
      analysis,
      privacy: familyShareAll,
    })).resolves.toBe(1);
    await expect(handoff.sendCallResult({
      callSessionId: event.data.call_session_id,
      startedAt: "2026-09-01T02:55:00.000Z",
      endedAt: event.occurred_at,
      analysis,
      privacy: familyShareAll,
    })).resolves.toBeUndefined();
    await expect(handoff.sendFamilyContextInteractions({
      callSessionId: event.data.call_session_id,
      occurredAt: event.occurred_at,
      interactions: [{
        context_id: "00000000-0000-4000-8000-000000000301",
        discussed: true,
        user_response_observed: true,
        user_declined_topic: false,
        family_shareable: true,
        summary: "会話で話題への返答がありました。",
      }],
    })).resolves.toBe(1);

    const transcriptEvent = createConversationTranscriptReadyV1({
      callSessionId: event.data.call_session_id,
      subject: config.defaultIdentity,
      preset: "A_STANDARD",
      startedAt: new Date("2026-09-01T02:59:00.000Z"),
      endedAt: new Date(event.occurred_at),
      completionReason: "remote_hangup",
      transcript: [],
      responseStartLatenciesMs: [],
      interruptions: 0,
      callSequenceNumber: 1,
    });
    await expect(handoff.sendSeniorEngagementValidation({
      event: transcriptEvent,
      aiIdentitySignals: {
        askedWhoAreYou: false,
        askedIfAi: false,
        aiIdentityConfusion: false,
        aiRejection: false,
      },
      engagementSignals: {
        explicitPositive: false,
        explicitNegative: false,
        wantsToTalkAgain: false,
        wantsLongerConversation: false,
        conversationBurden: false,
        requestedStopContact: false,
      },
    })).resolves.toBeUndefined();

    expect(deliveries.map(({ kind, idempotencyKey }) => ({
      kind,
      idempotencyKey,
    }))).toEqual([
      {
        kind: "observation",
        idempotencyKey:
          `observation:${event.data.call_session_id}:analysis:meal`,
      },
      {
        kind: "call_result",
        idempotencyKey: `call-result:${event.data.call_session_id}`,
      },
      {
        kind: "family_context_interactions",
        idempotencyKey:
          `family-context-interactions:${event.data.call_session_id}`,
      },
      {
        kind: "senior_engagement_metrics",
        idempotencyKey:
          `senior-engagement-metrics:${event.data.call_session_id}`,
      },
    ]);
  });
});
