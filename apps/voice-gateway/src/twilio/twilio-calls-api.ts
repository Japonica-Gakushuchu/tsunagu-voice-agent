import twilio from "twilio";
import type { TwilioCallsApi } from "./outbound-call-service.js";

export class ProductionTwilioCallsApi implements TwilioCallsApi {
  readonly #client: { calls: { create(input: Parameters<TwilioCallsApi["create"]>[0]): Promise<{ sid: string }> } };
  constructor(accountSid: string, authToken: string) { this.#client = twilio(accountSid, authToken) as unknown as { calls: { create(input: Parameters<TwilioCallsApi["create"]>[0]): Promise<{ sid: string }> } }; }
  async create(input: Parameters<TwilioCallsApi["create"]>[0]): Promise<{ sid: string }> { return this.#client.calls.create(input); }
}
