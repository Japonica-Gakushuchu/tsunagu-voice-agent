import assert from "node:assert/strict";

import { PostCallAnalysisCoordinator } from "../apps/voice-gateway/src/analysis/post-call-analysis-coordinator.js";
import { ObservationHandoff } from "../apps/voice-gateway/src/observability/observation-handoff.js";
import type { ConversationTranscriptReadyV1 } from "../packages/contracts/src/conversation-transcript-ready-v1.js";
import { createAnalysisFixture } from "../tests/helpers/analysis-fixture.js";
import { POST as ingestCallResult } from "../tsunagu-mimamori/app/api/internal/call-results/route.js";
import { POST as ingestFamilyContextInteractions } from "../tsunagu-mimamori/app/api/internal/family-context-interactions/route.js";
import { POST as ingestSeniorEngagementMetrics } from "../tsunagu-mimamori/app/api/internal/senior-engagement-metrics/route.js";
import { GET as listFamilyContext } from "../tsunagu-mimamori/app/api/family/conversation-context/route.js";

const familyId = "00000000-0000-4000-8000-000000000010";
const personId = "00000000-0000-4000-8000-000000000011";
const conversationId = "00000000-0000-4000-8000-000000000012";
const contextId = "00000000-0000-4000-8000-000000000013";
const authUserId = "00000000-0000-4000-8000-000000000014";
const expectedSummary =
  "お孫さんの水泳大会を楽しみにしており、写真も見たいと話していました。";
const syntheticIngestKey = "synthetic-ingest-key-at-least-32-characters";

const event: ConversationTranscriptReadyV1 = {
  event_id: "00000000-0000-4000-8000-000000000015",
  event_type: "conversation.transcript.ready.v1",
  occurred_at: "2026-09-02T06:00:00.000Z",
  data: {
    call_session_id: conversationId,
    subject: { family_id: familyId, person_id: personId },
    preset: "A_STANDARD",
    started_at: "2026-09-02T05:55:00.000Z",
    ended_at: "2026-09-02T06:00:00.000Z",
    duration_ms: 300_000,
    completion_reason: "remote_hangup",
    senior_engagement: {
      initiated_by: "user",
      call_sequence_number: 2,
      intro_policy_version: "family_supported_ai_v1",
      conversation_policy_version: "senior_conversation_v4",
      family_context_available_count: 1,
      repeat_request_count: 0,
      explicit_goodbye_observed: true,
      ended_after_explicit_goodbye: true,
      abrupt_ending: false,
    },
    family_context_snapshot: [{
      context_id: contextId,
      content: "今週末、孫の水泳大会があります",
    }],
    transcript: [
      {
        sequence: 1,
        speaker: "assistant",
        text: "今週末はお孫さんの水泳大会なんですね",
        observed_at: "2026-09-02T05:58:00.000Z",
      },
      {
        sequence: 2,
        speaker: "user",
        text: "そうなの、すごく楽しみ。写真も送ってほしいわ。",
        observed_at: "2026-09-02T05:58:03.000Z",
      },
    ],
    metrics: {
      user_turns: 1,
      assistant_turns: 1,
      average_assistant_response_length_chars: 21,
      response_start_latency: { sample_count: 1, average_ms: 400 },
      interruptions: 0,
    },
  },
};

const originalFetch = globalThis.fetch;
const originalEnvironment = {
  supabaseUrl: process.env.SUPABASE_URL,
  supabaseSecretKey: process.env.SUPABASE_SECRET_KEY,
  publicSupabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  publicSupabaseKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  ingestKey: process.env.OBSERVATION_INGEST_KEY,
};

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function main(): Promise<void> {
  let storedSummary: string | undefined;
  let contextStatus: "active" | "archived" = "active";
  let lastDiscussedAt: string | null = null;
  let storedEngagement: Record<string, unknown> | undefined;
  process.env.SUPABASE_URL = "https://supabase.synthetic";
  process.env.SUPABASE_SECRET_KEY = "synthetic-secret";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.synthetic";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "synthetic-public-key";
  process.env.OBSERVATION_INGEST_KEY = syntheticIngestKey;

  globalThis.fetch = async (input, init) => {
    const url = input instanceof URL ? input : new URL(String(input));
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: authUserId, email: "synthetic@example.test" });
    }
    if (url.pathname.endsWith("/rpc/ingest_call_result")) {
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/rpc/ingest_family_context_interactions")) {
      const body = JSON.parse(String(init?.body)) as {
        target_conversation_at: string;
        target_interactions: Array<{
          discussed: boolean;
          user_response_observed: boolean;
          user_declined_topic: boolean;
          summary: string;
        }>;
      };
      const interaction = body.target_interactions[0];
      storedSummary = interaction?.summary;
      lastDiscussedAt = body.target_conversation_at;
      if (
        interaction?.discussed
        && (interaction.user_response_observed || interaction.user_declined_topic)
      ) {
        contextStatus = "archived";
      }
      return Response.json(body.target_interactions.length);
    }
    if (url.pathname.endsWith("/rpc/ingest_senior_engagement_call_metrics")) {
      storedEngagement = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json(2);
    }
    if (url.pathname.endsWith("/rpc/list_active_family_conversation_context")) {
      if (contextStatus === "archived") return Response.json([]);
      return Response.json([{
        id: contextId,
        content: "今週末、孫の水泳大会があります",
        status: "active",
        usage_mode: "one_time",
        expires_at: "2026-09-06T14:59:59.999Z",
        last_discussed_at: lastDiscussedAt,
        created_at: "2026-09-02T05:00:00.000Z",
        updated_at: "2026-09-02T05:00:00.000Z",
        latest_response_summary: storedSummary ?? null,
        latest_response_conversation_at: storedSummary ? event.occurred_at : null,
      }]);
    }
    if (url.pathname.endsWith("/rpc/list_recent_family_conversation_context_responses")) {
      if (contextStatus !== "archived" || !storedSummary) return Response.json([]);
      return Response.json([{
        id: contextId,
        content: "今週末、孫の水泳大会があります",
        status: "archived",
        archived_at: event.occurred_at,
        latest_response_summary: storedSummary,
        latest_response_conversation_at: event.occurred_at,
      }]);
    }
    return new Response(null, { status: 201 });
  };

  const familyApiFetch: typeof fetch = async (input, init) => {
    const request = input instanceof Request
      ? input
      : new Request(input, init);
    const pathname = new URL(request.url).pathname;
    if (pathname === "/api/internal/call-results") {
      return ingestCallResult(request);
    }
    if (pathname === "/api/internal/family-context-interactions") {
      return ingestFamilyContextInteractions(request);
    }
    if (pathname === "/api/internal/senior-engagement-metrics") {
      return ingestSeniorEngagementMetrics(request);
    }
    return new Response(null, { status: 201 });
  };

  const handoff = new ObservationHandoff({
    apiUrl: "https://family.synthetic/api/internal/observations",
    ingestKey: syntheticIngestKey,
  }, { fetchImpl: familyApiFetch });
  const analysis = createAnalysisFixture(event.occurred_at);
  analysis.engagementSignals.explicitPositive = true;
  analysis.engagementSignals.wantsToTalkAgain = true;
  const coordinator = new PostCallAnalysisCoordinator({
    apiKey: "synthetic-openai-key",
    model: "synthetic-model",
  }, {
    store: {
      registerFamilyMember: () => undefined,
      findLatest: () => undefined,
      findHistory: () => [],
      save: () => undefined,
    },
    publisher: handoff,
    analyze: async () => analysis,
    analyzeFamilyContext: async () => [{
      context_id: contextId,
      discussed: true,
      user_response_observed: true,
      user_declined_topic: false,
      family_shareable: true,
      summary: expectedSummary,
    }],
  });

  const result = await coordinator.handle(event);
  assert.equal(result.familyContextAnalysisStatus, "succeeded");
  assert.equal(result.familyContextInteractionSavedCount, 1);

  const contextResponse = await listFamilyContext(new Request(
    "https://family.synthetic/api/family/conversation-context",
    { headers: { Authorization: "Bearer synthetic-session" } },
  ));
  assert.equal(contextResponse.status, 200);
  const payload = await contextResponse.json() as {
    items: Array<{ latest_response: { summary: string } | null }>;
    recent_responses: Array<{ latest_response: { summary: string } }>;
  };
  assert.deepEqual(payload.items, []);
  assert.equal(payload.recent_responses[0]?.latest_response.summary, expectedSummary);
  assert.equal(storedSummary, expectedSummary);
  assert.equal(storedEngagement?.target_wants_to_talk_again, true);
  assert.equal(storedEngagement?.target_explicit_positive, true);
  assert.equal("transcript" in (storedEngagement ?? {}), false);

  console.info(JSON.stringify({
    syntheticFamilyContextLoop: "passed",
    interactionsDetected: result.familyContextInteractionCount,
    interactionsSaved: result.familyContextInteractionSavedCount,
    oneTimeContextArchived: contextStatus === "archived",
    archivedResponseVisibleToFamily:
      payload.recent_responses[0]?.latest_response.summary === expectedSummary,
    interactionHistoryRetained: storedSummary === expectedSummary,
    engagementMetricsStoredWithoutTranscript:
      storedEngagement?.target_wants_to_talk_again === true,
  }));
}

main().finally(() => {
  globalThis.fetch = originalFetch;
  restoreEnvironment("SUPABASE_URL", originalEnvironment.supabaseUrl);
  restoreEnvironment("SUPABASE_SECRET_KEY", originalEnvironment.supabaseSecretKey);
  restoreEnvironment("NEXT_PUBLIC_SUPABASE_URL", originalEnvironment.publicSupabaseUrl);
  restoreEnvironment(
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    originalEnvironment.publicSupabaseKey,
  );
  restoreEnvironment("OBSERVATION_INGEST_KEY", originalEnvironment.ingestKey);
}).catch(() => {
  console.error("Synthetic Family Context loop failed");
  process.exitCode = 1;
});
