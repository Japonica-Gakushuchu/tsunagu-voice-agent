import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { EvaluationArtifactWriter } from "../../apps/voice-gateway/src/observability/evaluation-artifact-writer.js";
import { createConversationTranscriptReadyV1 } from "../../packages/contracts/src/conversation-transcript-ready-v1.js";
import { createConversationUxMetricsV1 } from "../../packages/contracts/src/conversation-ux-metrics-v1.js";

describe("EvaluationArtifactWriter", () => {
  it("writes the restricted transcript contract without provider identifiers", () => {
    const directory = mkdtempSync(join(tmpdir(), "tsunagu-evaluation-"));
    const writer = new EvaluationArtifactWriter(directory);
    const event = createConversationTranscriptReadyV1({
      callSessionId: "b2d7d940-4fa8-4fc5-8f3c-84957a14f3d4",
      preset: "B_SLOW_PATIENT",
      startedAt: new Date("2026-08-29T00:00:00.000Z"),
      endedAt: new Date("2026-08-29T00:03:00.000Z"),
      completionReason: "remote_hangup",
      transcript: [
        {
          sequence: 1,
          speaker: "user",
          text: "今日はスーパーに行ったよ",
          observed_at: "2026-08-29T00:00:10.000Z",
        },
      ],
      responseStartLatenciesMs: [450],
      interruptions: 0,
    });

    writer.write(event);

    const files = readdirSync(directory);
    expect(files).toHaveLength(1);
    const artifact = JSON.parse(
      readFileSync(join(directory, files[0] ?? ""), "utf8"),
    ) as unknown;
    expect(artifact).toEqual(event);
    const serialized = JSON.stringify(artifact);
    expect(serialized).not.toContain("twilio");
    expect(serialized).not.toContain("stream_sid");
    expect(serialized).not.toContain("api_key");
    expect(serialized).not.toContain("phone_number");
  });

  it("writes a transcript-free UX metrics sidecar", () => {
    const directory = mkdtempSync(join(tmpdir(), "tsunagu-ux-metrics-"));
    const writer = new EvaluationArtifactWriter(directory);
    const transcriptEvent = createConversationTranscriptReadyV1({
      callSessionId: "b2d7d940-4fa8-4fc5-8f3c-84957a14f3d4",
      preset: "A_STANDARD",
      startedAt: new Date("2026-08-29T00:00:00.000Z"),
      endedAt: new Date("2026-08-29T00:03:00.000Z"),
      completionReason: "remote_hangup",
      transcript: [
        {
          sequence: 1,
          speaker: "user",
          text: "今日はスーパーに行ったよ",
          observed_at: "2026-08-29T00:00:10.000Z",
        },
      ],
      responseStartLatenciesMs: [],
      interruptions: 0,
    });
    const event = createConversationUxMetricsV1({
      transcriptEvent,
      goalCoverage: {
        meal: false,
        sleep: false,
        outing: true,
        mood: false,
        activity: true,
        health_self_report: false,
        recent_events: true,
      },
    });

    writer.write(event);

    const files = readdirSync(directory);
    expect(files).toHaveLength(1);
    const serialized = readFileSync(join(directory, files[0] ?? ""), "utf8");
    expect(JSON.parse(serialized)).toEqual(event);
    expect(serialized).not.toContain("今日はスーパーに行ったよ");
  });
});
