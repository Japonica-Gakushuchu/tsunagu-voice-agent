import { z } from "zod";

import type { SubjectIdentityV1 } from "../../../../packages/contracts/src/subject-identity-v1.js";

const REQUEST_TIMEOUT_MS = 5_000;

const callStartResponseSchema = z.object({
  accepted: z.boolean(),
  call_sequence_number: z.number().int().positive(),
  contact_preference: z.enum(["active", "paused_by_user"]),
}).strict();

export type SeniorEngagementCallStart = z.infer<typeof callStartResponseSchema>;

export interface SeniorEngagementCallStarter {
  prepareCall(input: {
    conversationId: string;
    subject: SubjectIdentityV1;
    initiatedBy: "mimoria" | "user";
    startedAt: string;
    introPolicyVersion: string;
    conversationPolicyVersion: string;
  }): Promise<SeniorEngagementCallStart>;
}

export class SeniorEngagementClientError extends Error {
  readonly reason: "network_error" | "http_error" | "invalid_response";
  readonly httpStatus: number | undefined;

  constructor(
    reason: SeniorEngagementClientError["reason"],
    httpStatus?: number,
  ) {
    super(`Senior engagement call preparation failed: ${reason}`);
    this.name = "SeniorEngagementClientError";
    this.reason = reason;
    this.httpStatus = httpStatus;
  }
}

export class SeniorEngagementClient implements SeniorEngagementCallStarter {
  readonly #apiUrl: string;
  readonly #apiToken: string;
  readonly #fetch: typeof fetch;

  constructor(
    config: { apiUrl: string; apiToken: string },
    options: { fetchImpl?: typeof fetch } = {},
  ) {
    const url = new URL(config.apiUrl);
    url.pathname = "/api/internal/senior-engagement-call-start";
    this.#apiUrl = url.toString();
    this.#apiToken = config.apiToken;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async prepareCall(
    input: Parameters<SeniorEngagementCallStarter["prepareCall"]>[0],
  ): Promise<SeniorEngagementCallStart> {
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
          event_version: "senior_engagement.call_started.v1",
          conversation_id: input.conversationId,
          family_id: input.subject.family_id,
          person_id: input.subject.person_id,
          initiated_by: input.initiatedBy,
          started_at: input.startedAt,
          intro_policy_version: input.introPolicyVersion,
          conversation_policy_version: input.conversationPolicyVersion,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new SeniorEngagementClientError("network_error");
    }
    if (!response.ok) {
      throw new SeniorEngagementClientError("http_error", response.status);
    }
    let value: unknown;
    try {
      value = await response.json() as unknown;
    } catch {
      throw new SeniorEngagementClientError("invalid_response");
    }
    const parsed = callStartResponseSchema.safeParse(value);
    if (!parsed.success) {
      throw new SeniorEngagementClientError("invalid_response");
    }
    return parsed.data;
  }
}
