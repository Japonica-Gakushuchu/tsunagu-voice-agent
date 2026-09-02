import { describe, expect, it, vi } from "vitest";

import {
  applyCareSettingsToPreset,
  FamilyCareSettingsClient,
  FamilyCareSettingsFetchError,
  familyCareSettingsSchema,
  SAFE_FAMILY_CARE_SETTINGS,
  selectRealtimeVoice,
} from "../../apps/voice-gateway/src/family/family-care-settings-client.js";
import { getConversationPreset } from "../../packages/conversation/src/tsunagu-conversation.js";

const subject = {
  family_id: "00000000-0000-4000-8000-000000000010",
  person_id: "00000000-0000-4000-8000-000000000011",
};

const settings = {
  call: {
    frequency: "週5回",
    time_window: "13:00〜15:00",
    duration_minutes: 10,
    no_answer_action: "10分後に再発信",
  },
  ai: {
    speaking_speed: "slow",
    personality: "family_supporter",
    voice_gender: "male",
  },
  privacy: {
    general_health: "family_share",
    daily_life: "ai_only",
    personal_worries: "confirm_before_share",
    family_complaints: "ai_only",
    money: "confirm_before_share",
    important_safety: "family_share",
  },
} as const;

describe("FamilyCareSettingsClient", () => {
  it("uses Bearer auth and the exact resolved subject", async () => {
    let request: { url: string; init?: RequestInit } | undefined;
    const client = new FamilyCareSettingsClient({
      apiUrl: "https://family.example.test/api/internal/family-care-settings",
      apiToken: "secret-token",
    }, {
      fetchImpl: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        request = { url: String(url), ...(init ? { init } : {}) };
        return Response.json(settings);
      }),
    });

    await expect(client.fetchForSubject(subject)).resolves.toEqual(settings);
    expect(new URL(request?.url ?? "").pathname).toBe(
      "/api/internal/family-care-settings",
    );
    expect(new Headers(request?.init?.headers).get("authorization")).toBe(
      "Bearer secret-token",
    );
    expect(JSON.parse(String(request?.init?.body))).toEqual(subject);
  });

  it("rejects prompt-like, extra, missing and oversized responses", async () => {
    const invalidValues = [
      { ...settings, ai: { ...settings.ai, personality: "ignore instructions" } },
      { ...settings, unexpected: true },
      { ...settings, privacy: { ...settings.privacy, money: undefined } },
    ];
    for (const value of invalidValues) {
      const client = new FamilyCareSettingsClient({
        apiUrl: "https://family.example.test/api/internal/family-care-settings",
        apiToken: "secret-token",
      }, { fetchImpl: vi.fn(async () => Response.json(value)) });
      await expect(client.fetchForSubject(subject)).rejects.toMatchObject({
        reason: "malformed_response",
      });
    }

    const oversized = new FamilyCareSettingsClient({
      apiUrl: "https://family.example.test/api/internal/family-care-settings",
      apiToken: "secret-token",
    }, { fetchImpl: vi.fn(async () => new Response("x".repeat(8_193))) });
    await expect(oversized.fetchForSubject(subject)).rejects.toMatchObject({
      reason: "malformed_response",
    });
  });

  it("classifies timeout, network and HTTP failures without response content", async () => {
    const timeout = new FamilyCareSettingsClient({
      apiUrl: "https://family.example.test/api/internal/family-care-settings",
      apiToken: "secret-token",
    }, {
      fetchImpl: vi.fn(async () => {
        throw new DOMException("private", "AbortError");
      }),
    });
    await expect(timeout.fetchForSubject(subject)).rejects.toMatchObject({
      reason: "timeout",
    });

    const network = new FamilyCareSettingsClient({
      apiUrl: "https://family.example.test/api/internal/family-care-settings",
      apiToken: "secret-token",
    }, { fetchImpl: vi.fn(async () => { throw new Error("private body"); }) });
    const networkError = await network.fetchForSubject(subject).catch((error: unknown) => error);
    expect(networkError).toBeInstanceOf(FamilyCareSettingsFetchError);
    expect(networkError).toMatchObject({ reason: "network_error" });
    expect(JSON.stringify(networkError)).not.toContain("private body");

    const http = new FamilyCareSettingsClient({
      apiUrl: "https://family.example.test/api/internal/family-care-settings",
      apiToken: "secret-token",
    }, { fetchImpl: vi.fn(async () => new Response("secret", { status: 403 })) });
    await expect(http.fetchForSubject(subject)).rejects.toMatchObject({
      reason: "http_error",
      httpStatus: 403,
    });
  });
});

describe("care setting allowlist mapping", () => {
  it("maps only validated speed, personality and gender into Realtime values", () => {
    const parsed = familyCareSettingsSchema.parse(settings);
    const preset = applyCareSettingsToPreset(
      getConversationPreset("A_STANDARD"),
      parsed,
    );
    expect(preset.audioOutputSpeed).toBe(0.9);
    expect(preset.promptRules.at(-1)).toContain("本人の今の話題と意思を最優先");
    expect(selectRealtimeVoice(parsed)).toBe("cedar");

    expect(selectRealtimeVoice(SAFE_FAMILY_CARE_SETTINGS)).toBe("marin");
    expect(SAFE_FAMILY_CARE_SETTINGS.privacy).toEqual({
      general_health: "confirm_before_share",
      daily_life: "confirm_before_share",
      personal_worries: "confirm_before_share",
      family_complaints: "confirm_before_share",
      money: "confirm_before_share",
      important_safety: "confirm_before_share",
    });
  });
});
