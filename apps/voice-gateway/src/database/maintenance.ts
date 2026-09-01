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
function cutoff(days: string): string {
  const parsed = Number(days);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error("retention days must be a positive integer");
  return new Date(Date.now() - parsed * 86_400_000).toISOString();
}

const action = process.argv[2];
const confirmation = option("--confirm");
const store = createAnalysisStoreFromEnvironment(resolve(process.cwd(), process.env.DATABASE_PATH ?? "data/tsunagu.db"));
try {
  if (action === "purge") {
    if (confirmation !== "PURGE") throw new Error("--confirm PURGE is required");
    const result = store.purgeExpiredData({
      conversationsBefore: cutoff(required("--conversation-days")),
      auditBefore: cutoff(required("--audit-days")),
      finishedJobsBefore: cutoff(required("--job-days")),
    });
    console.log(JSON.stringify(result));
  } else if (action === "reencrypt") {
    if (confirmation !== "REENCRYPT") throw new Error("--confirm REENCRYPT is required");
    console.log(`sensitive values encrypted: ${store.reencryptSensitiveData()}`);
  } else if (action === "delete-conversation") {
    if (confirmation !== "DELETE") throw new Error("--confirm DELETE is required");
    const deleted = store.deleteConversationData({
      callId: required("--call-id"), familyId: required("--family-id"), subjectId: required("--subject-id"),
    });
    console.log(`conversation deleted: ${deleted}`);
  } else if (action === "delete-subject") {
    if (confirmation !== "DELETE") throw new Error("--confirm DELETE is required");
    console.log(`subject deleted: ${store.deleteSubjectData(required("--family-id"), required("--subject-id"))}`);
  } else if (action === "delete-family") {
    if (confirmation !== "DELETE") throw new Error("--confirm DELETE is required");
    console.log(`family deleted: ${store.deleteFamilyData(required("--family-id"))}`);
  } else {
    throw new Error("action must be purge, reencrypt, delete-conversation, delete-subject, or delete-family");
  }
} finally {
  store.close();
}
