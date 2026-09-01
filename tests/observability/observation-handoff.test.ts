import { describe, expect, it, vi } from "vitest";

import type { ConversationUxMetricsV1 } from "../../packages/contracts/src/conversation-ux-metrics-v1.js";
import {
  ObservationHandoff,
} from "../../apps/voice-gateway/src/observability/observation-handoff.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";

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
});
