import "dotenv/config";
import { resolve } from "node:path";
import { createAnalysisStoreFromEnvironment } from "../analysis/analysis-store.js";
import type { FamilyTopic } from "./projection-policy.js";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

const familyId = option("--family-id");
const subjectId = option("--subject-id");
const topic = option("--topic");
const action = option("--action");
const allowed = new Set<FamilyTopic>(["meal", "sleep", "outing", "mood"]);
if (!familyId || !subjectId || !topic || !allowed.has(topic as FamilyTopic) || !["grant", "revoke"].includes(action ?? "")) {
  throw new Error("--family-id, --subject-id, --topic meal|sleep|outing|mood, --action grant|revoke are required");
}
const store = createAnalysisStoreFromEnvironment(resolve(process.cwd(), process.env.DATABASE_PATH ?? "data/tsunagu.db"));
try {
  store.setFamilyTopicConsent({
    familyId, subjectId, topic: topic as FamilyTopic,
    granted: action === "grant", policyVersion: "family-sharing.v1",
  });
} finally {
  store.close();
}
console.log(`${topic}: ${action}`);
