import { z } from "zod";

import type { SubjectIdentityV1 } from "../../../../packages/contracts/src/subject-identity-v1.js";

export const MAX_ACTIVE_FAMILY_CONTEXTS = 5;
export const MAX_FAMILY_CONTEXT_CHARACTERS = 160;
export const FAMILY_CONTEXT_FETCH_TIMEOUT_MS = 1_500;

const MAX_RESPONSE_CHARACTERS = 16_384;

const familyContextItemSchema = z.object({
  id: z.string().uuid(),
  content: z.string().trim().min(1).refine(
    (value) => [...value].length <= MAX_FAMILY_CONTEXT_CHARACTERS,
    "family context content is too long",
  ),
  status: z.literal("active"),
  usage_mode: z.enum(["one_time", "ongoing"]).default("one_time"),
  expires_at: z.string().datetime({ offset: true }).nullable().default(null),
  last_discussed_at: z.string().datetime({ offset: true }).nullable().default(null),
}).strict();

const familyContextResponseSchema = z.object({
  items: z.array(familyContextItemSchema).max(100),
}).strict();

export type FamilyConversationContext = z.infer<typeof familyContextItemSchema>;

export type FamilyContextFetchFailureReason =
  | "timeout"
  | "network_error"
  | "http_error"
  | "malformed_response";

export class FamilyContextFetchError extends Error {
  readonly reason: FamilyContextFetchFailureReason;
  readonly httpStatus: number | undefined;

  constructor(
    reason: FamilyContextFetchFailureReason,
    options: { httpStatus?: number } = {},
  ) {
    super(`Family context fetch failed: ${reason}`);
    this.name = "FamilyContextFetchError";
    this.reason = reason;
    this.httpStatus = options.httpStatus;
  }
}

export interface FamilyConversationContextReader {
  fetchActive(
    subject: SubjectIdentityV1,
  ): Promise<readonly FamilyConversationContext[]>;
}

export class FamilyConversationContextClient
  implements FamilyConversationContextReader {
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
    this.#timeoutMs = config.timeoutMs ?? FAMILY_CONTEXT_FETCH_TIMEOUT_MS;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async fetchActive(
    subject: SubjectIdentityV1,
  ): Promise<readonly FamilyConversationContext[]> {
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
      throw new FamilyContextFetchError(
        this.#isTimeout(error) ? "timeout" : "network_error",
      );
    }

    if (!response.ok) {
      throw new FamilyContextFetchError("http_error", {
        httpStatus: response.status,
      });
    }

    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new FamilyContextFetchError("network_error");
    }
    if ([...text].length > MAX_RESPONSE_CHARACTERS) {
      throw new FamilyContextFetchError("malformed_response");
    }

    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new FamilyContextFetchError("malformed_response");
    }
    const parsed = familyContextResponseSchema.safeParse(value);
    if (!parsed.success) {
      throw new FamilyContextFetchError("malformed_response");
    }

    return parsed.data.items
      .slice(0, MAX_ACTIVE_FAMILY_CONTEXTS)
      .map((item) => ({
        ...item,
        content: item.content.replace(/\s+/gu, " "),
      }));
  }

  #isTimeout(error: unknown): boolean {
    return error instanceof Error
      && (error.name === "TimeoutError" || error.name === "AbortError");
  }
}
