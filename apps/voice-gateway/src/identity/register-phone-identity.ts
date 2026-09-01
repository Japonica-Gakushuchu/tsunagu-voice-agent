import "dotenv/config";
import { resolve } from "node:path";
import { createAnalysisStoreFromEnvironment } from "../analysis/analysis-store.js";
import { createPhoneLookupHash } from "./phone-identity.js";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

const familyId = option("--family-id");
const subjectId = option("--subject-id");
const phoneNumber = option("--phone");
const secret = process.env.PHONE_IDENTITY_HMAC_SECRET;
if (!familyId || !subjectId || !phoneNumber) {
  throw new Error("--family-id, --subject-id and --phone are required");
}
if (!secret) throw new Error("PHONE_IDENTITY_HMAC_SECRET is required");

const lookupHash = createPhoneLookupHash(phoneNumber, secret);
const store = createAnalysisStoreFromEnvironment(resolve(process.cwd(), process.env.DATABASE_PATH ?? "data/tsunagu.db"));
try {
  store.registerInboundIdentity({ provider: "twilio", lookupHash, familyId, subjectId });
} finally {
  store.close();
}
console.log(`Inbound identity registered: ${familyId} / ${subjectId}`);
