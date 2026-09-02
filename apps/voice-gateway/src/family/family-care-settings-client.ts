import { z } from "zod";

import type { SubjectIdentityV1 } from "../../../../packages/contracts/src/subject-identity-v1.js";
import type { ConversationPreset } from "../../../../packages/conversation/src/tsunagu-conversation.js";

export const FAMILY_CARE_SETTINGS_FETCH_TIMEOUT_MS = 1_500;
const MAX_RESPONSE_CHARACTERS = 8_192;

const shareLevelSchema = z.enum([
  "family_share",
  "ai_only",
  "confirm_before_share",
]);

export const familyCareSettingsSchema = z.object({
  call: z.object({
    frequency: z.enum(["毎日", "週5回", "週3回", "週1回"]),
    time_window: z.enum(["9:00〜11:00", "13:00〜15:00", "17:00〜19:00"]),
    duration_minutes: z.union([z.literal(3), z.literal(5), z.literal(10)]),
    no_answer_action: z.enum([
      "10分後に再発信",
      "その日は再発信しない",
      "家族へ近況として通知",
    ]),
  }).strict(),
  ai: z.object({
    speaking_speed: z.enum(["slow", "normal", "fast"]),
    personality: z.enum([
      "family_supporter",
      "good_listener",
      "calm_male",
      "friendly_female",
    ]),
    voice_gender: z.enum(["female", "male"]),
  }).strict(),
  privacy: z.object({
    general_health: shareLevelSchema,
    daily_life: shareLevelSchema,
    personal_worries: shareLevelSchema,
    family_complaints: shareLevelSchema,
    money: shareLevelSchema,
    important_safety: shareLevelSchema,
  }).strict(),
}).strict();

export type FamilyCareSettings = z.infer<typeof familyCareSettingsSchema>;
export type FamilyPrivacySettings = FamilyCareSettings["privacy"];
export type PrivacyCategory = keyof FamilyPrivacySettings;

/**
 * Fetch/configuration failure must never widen family sharing. Conversation can
 * continue with a neutral style, while all content stays private until settings
 * can be verified again.
 */
export const SAFE_FAMILY_CARE_SETTINGS: FamilyCareSettings = {
  call: {
    frequency: "週3回",
    time_window: "9:00〜11:00",
    duration_minutes: 5,
    no_answer_action: "その日は再発信しない",
  },
  ai: {
    speaking_speed: "normal",
    personality: "good_listener",
    voice_gender: "female",
  },
  privacy: {
    general_health: "confirm_before_share",
    daily_life: "confirm_before_share",
    personal_worries: "confirm_before_share",
    family_complaints: "confirm_before_share",
    money: "confirm_before_share",
    important_safety: "confirm_before_share",
  },
};

const PERSONALITY_RULES: Readonly<Record<FamilyCareSettings["ai"]["personality"], string>> = {
  family_supporter: "家族とのつながりを大切にしつつ、本人の今の話題と意思を最優先する。",
  good_listener: "聞き手に回り、相手の言葉を遮らず、助言より短い共感を優先する。",
  calm_male: "穏やかで落ち着いた調子を保ち、急かさず短い言葉で応じる。",
  friendly_female: "明るく親しみのある調子を保ち、軽すぎない自然な相槌を使う。",
};

const SPEAKING_SPEEDS: Readonly<Record<FamilyCareSettings["ai"]["speaking_speed"], number>> = {
  slow: 0.9,
  normal: 1,
  fast: 1.1,
};

const REALTIME_VOICES: Readonly<Record<FamilyCareSettings["ai"]["voice_gender"], "marin" | "cedar">> = {
  female: "marin",
  male: "cedar",
};

export function applyCareSettingsToPreset(
  preset: ConversationPreset,
  settings: FamilyCareSettings,
): ConversationPreset {
  return {
    ...preset,
    audioOutputSpeed: SPEAKING_SPEEDS[settings.ai.speaking_speed],
    promptRules: [...preset.promptRules, PERSONALITY_RULES[settings.ai.personality]],
  };
}

export function selectRealtimeVoice(settings: FamilyCareSettings): "marin" | "cedar" {
  return REALTIME_VOICES[settings.ai.voice_gender];
}

export type FamilyCareSettingsFetchFailureReason =
  | "timeout"
  | "network_error"
  | "http_error"
  | "malformed_response";

export class FamilyCareSettingsFetchError extends Error {
  readonly reason: FamilyCareSettingsFetchFailureReason;
  readonly httpStatus: number | undefined;

  constructor(
    reason: FamilyCareSettingsFetchFailureReason,
    options: { httpStatus?: number } = {},
  ) {
    super(`Family care settings fetch failed: ${reason}`);
    this.name = "FamilyCareSettingsFetchError";
    this.reason = reason;
    this.httpStatus = options.httpStatus;
  }
}

export interface FamilyCareSettingsReader {
  fetchForSubject(subject: SubjectIdentityV1): Promise<FamilyCareSettings>;
}

export class FamilyCareSettingsClient implements FamilyCareSettingsReader {
  readonly #apiUrl: string;
  readonly #apiToken: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(
    config: { apiUrl: string; apiToken: string; timeoutMs?: number },
    options: { fetchImpl?: typeof fetch } = {},
  ) {
    this.#apiUrl = config.apiUrl;
    this.#apiToken = config.apiToken;
    this.#timeoutMs = config.timeoutMs ?? FAMILY_CARE_SETTINGS_FETCH_TIMEOUT_MS;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async fetchForSubject(subject: SubjectIdentityV1): Promise<FamilyCareSettings> {
    let response: Response;
    try {
      response = await this.#fetch(this.#apiUrl, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.#apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          family_id: subject.family_id,
          person_id: subject.person_id,
        }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw new FamilyCareSettingsFetchError(
        error instanceof Error
            && (error.name === "TimeoutError" || error.name === "AbortError")
          ? "timeout"
          : "network_error",
      );
    }
    if (!response.ok) {
      throw new FamilyCareSettingsFetchError("http_error", {
        httpStatus: response.status,
      });
    }

    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new FamilyCareSettingsFetchError("network_error");
    }
    if ([...text].length > MAX_RESPONSE_CHARACTERS) {
      throw new FamilyCareSettingsFetchError("malformed_response");
    }
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new FamilyCareSettingsFetchError("malformed_response");
    }
    const parsed = familyCareSettingsSchema.safeParse(value);
    if (!parsed.success) {
      throw new FamilyCareSettingsFetchError("malformed_response");
    }
    return parsed.data;
  }
}
