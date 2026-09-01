import "dotenv/config";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createAnalysisStoreFromEnvironment } from "./analysis-store.js";
import { analyzeStructuredTranscript } from "./structured-output-analyzer.js";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

const transcriptPath = option("--transcript");
const callId = option("--call-id");
const familyId = option("--family-id");
const subjectId = option("--subject-id");
if (!transcriptPath || !callId || !familyId || !subjectId) {
  throw new Error("--transcript, --call-id, --family-id and --subject-id are required");
}
const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) throw new Error("OPENAI_API_KEY is required");
const transcript = await readFile(resolve(process.cwd(), transcriptPath), "utf8");
const analysis = await analyzeStructuredTranscript({
  transcript,
  apiKey,
  ...(process.env.OPENAI_ANALYSIS_MODEL ? { model: process.env.OPENAI_ANALYSIS_MODEL } : {}),
});
const databasePath = resolve(process.cwd(), process.env.DATABASE_PATH ?? "data/tsunagu.db");
await mkdir(dirname(databasePath), { recursive: true });
const store = createAnalysisStoreFromEnvironment(databasePath);
try {
  store.registerFamilyMember({ familyId, personId: subjectId, role: "senior" });
  store.saveStructured({ callId, familyId, subjectId, transcript, analysis });
} finally {
  store.close();
}
console.log(JSON.stringify(analysis, null, 2));
console.log(`DB保存先: ${databasePath}`);
