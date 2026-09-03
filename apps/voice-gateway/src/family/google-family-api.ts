import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AnalysisStore } from "../analysis/analysis-store.js";
import type { GoogleIdentityVerifier } from "./google-identity.js";

function bearerToken(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  return header?.startsWith("Bearer ") ? header.slice(7) : undefined;
}

export async function registerGoogleFamilyApi(app: FastifyInstance, input: {
  store: AnalysisStore;
  verifier: GoogleIdentityVerifier;
}): Promise<void> {
  app.get("/v1/google/me/families", async (request, reply) => {
    const token = bearerToken(request);
    if (!token) return reply.code(401).send({ error: "unauthorized" });
    try {
      const identity = await input.verifier.verify(token);
      return { data: input.store.listGoogleFamilyScopes(identity.subject) };
    } catch {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });
}
