import "dotenv/config";

import { exportLatestCompletedTranscript } from "../packages/handoff/src/transcript-handoff.js";

try {
  const result = exportLatestCompletedTranscript({
    sourceDirectory:
      process.env.TSUNAGU_EVALUATION_ARTIFACT_DIR ??
      "artifacts/realtime-evaluations",
    outputDirectory:
      process.env.TSUNAGU_ANALYSIS_HANDOFF_DIR ?? "artifacts/okano",
  });
  console.log(
    JSON.stringify({
      event: "analysis_handoff_exported",
      outputPath: result.outputPath,
      occurredAt: result.occurredAt,
      preset: result.preset,
      completionReason: result.completionReason,
      transcriptTurns: result.transcriptTurns,
    }),
  );
} catch {
  console.error(
    "Analysis handoff export failed. Check transcript artifacts and restricted-data validation.",
  );
  process.exitCode = 1;
}
