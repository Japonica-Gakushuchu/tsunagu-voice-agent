import { randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AnalysisStore } from "../analysis/analysis-store.js";

const e164PhoneNumber = z.string().regex(/^\+[1-9]\d{7,14}$/);
const fixtureSchema = z.object({
  google_subject: z.string().min(1).max(255),
  count: z.number().int().min(1).max(10).default(1),
  base_date: z.iso.datetime().optional(),
  phone_numbers: z.array(e164PhoneNumber).max(10).default([]),
}).strict();
const clockSchema = z.object({ now: z.iso.datetime() }).strict();

function authorized(request: FastifyRequest, token: string): boolean {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export class TestClock {
  #now: Date;
  constructor(now = new Date()) { this.#now = now; }
  now(): Date { return new Date(this.#now); }
  set(value: string): Date { this.#now = new Date(value); return this.now(); }
}

export async function registerTestControlApi(app: FastifyInstance, input: {
  store: AnalysisStore;
  apiToken: string;
  clock?: TestClock;
}): Promise<TestClock> {
  const clock = input.clock ?? new TestClock();
  app.addHook("onRequest", async (request, reply) => {
    if (request.url.startsWith("/v1/test/") && !authorized(request, input.apiToken)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });
  app.get("/v1/test/clock", async () => ({ now: clock.now().toISOString() }));
  app.put("/v1/test/clock", async (request, reply) => {
    const body = clockSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_request" });
    return { now: clock.set(body.data.now).toISOString() };
  });
  app.post("/v1/test/fixtures/families", async (request, reply) => {
    const body = fixtureSchema.safeParse(request.body);
    if (!body.success || body.data.phone_numbers.length > body.data.count) {
      return reply.code(400).send({ error: "invalid_request" });
    }
    if (body.data.base_date) clock.set(body.data.base_date);
    const families = Array.from({ length: body.data.count }, (_, index) => {
      const familyId = randomUUID();
      const viewerPersonId = randomUUID();
      const subjectPersonId = randomUUID();
      input.store.registerFamilyMember({ familyId, personId: viewerPersonId, role: "child" });
      input.store.registerFamilyMember({ familyId, personId: subjectPersonId, role: "senior" });
      input.store.linkGoogleUser({
        googleSubject: body.data.google_subject,
        familyId,
        viewerPersonId,
      });
      const phoneNumber = body.data.phone_numbers[index];
      if (phoneNumber) input.store.registerPhoneSubject({ phoneNumber, familyId, subjectPersonId });
      return { familyId, viewerPersonId, subjectPersonId, phoneNumber: phoneNumber ?? null };
    });
    return reply.code(201).send({ now: clock.now().toISOString(), families });
  });
  return clock;
}
