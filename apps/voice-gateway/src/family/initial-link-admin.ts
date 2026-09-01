import "dotenv/config";
import { resolve } from "node:path";
import { createAnalysisStoreFromEnvironment } from "../analysis/analysis-store.js";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}
function required(name: string): string {
  const value = option(name);
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const action = process.argv[2];
const store = createAnalysisStoreFromEnvironment(resolve(process.cwd(), process.env.DATABASE_PATH ?? "data/tsunagu.db"));
try {
  if (action === "create") {
    if (option("--confirm") !== "CREATE_POSTAL_LINK") throw new Error("--confirm CREATE_POSTAL_LINK is required");
    const result = store.createInitialFamilyLink({
      familyId: required("--family-id"), subjectId: required("--subject-id"),
      ttlDays: Number(option("--ttl-days") ?? "10"),
    });
    console.log(JSON.stringify(result));
  } else if (action === "approve" || action === "reject") {
    const expected = action === "approve" ? "PHONE_APPROVED" : "PHONE_REJECTED";
    if (option("--confirm") !== expected) throw new Error(`--confirm ${expected} is required`);
    store.decideInitialFamilyLink({ requestId: required("--request-id"), approved: action === "approve" });
    console.log(`initial link ${action}d`);
  } else {
    throw new Error("action must be create, approve, or reject");
  }
} finally {
  store.close();
}
