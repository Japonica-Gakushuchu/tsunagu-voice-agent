import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createConversationTranscriptReadyV1 } from "../../packages/contracts/src/conversation-transcript-ready-v1.js";
import {
  TranscriptHandoffError,
  exportLatestCompletedTranscript,
} from "../../packages/handoff/src/transcript-handoff.js";

function createArtifact(input: {
  endedAt: string;
  completionReason?: "remote_hangup" | "realtime_provider_error";
  text?: string;
}) {
  const endedAt = new Date(input.endedAt);
  return createConversationTranscriptReadyV1({
    callSessionId: randomUUID(),
    preset: "DEBUG_A_LOW_EAGERNESS",
    startedAt: new Date(endedAt.getTime() - 60_000),
    endedAt,
    completionReason: input.completionReason ?? "remote_hangup",
    transcript: [
      {
        sequence: 1,
        speaker: "user",
        text: input.text ?? "今日は買い物へ行きました",
        observed_at: endedAt.toISOString(),
      },
    ],
    responseStartLatenciesMs: [500],
    interruptions: 0,
  });
}

function writeArtifact(directory: string, filename: string, event: object): void {
  writeFileSync(join(directory, filename), `${JSON.stringify(event)}\n`, "utf8");
}

describe("Transcript analysis handoff", () => {
  it("exports only the latest normally completed validated transcript", () => {
    const root = mkdtempSync(join(tmpdir(), "tsunagu-handoff-"));
    const sourceDirectory = join(root, "source");
    const outputDirectory = join(root, "output");
    mkdirSync(sourceDirectory);
    const older = createArtifact({ endedAt: "2026-08-30T00:01:00.000Z" });
    const failed = createArtifact({
      endedAt: "2026-08-30T00:02:00.000Z",
      completionReason: "realtime_provider_error",
    });
    const latest = createArtifact({ endedAt: "2026-08-30T00:03:00.000Z" });
    writeArtifact(sourceDirectory, "older.json", older);
    writeArtifact(sourceDirectory, "failed.json", failed);
    writeArtifact(sourceDirectory, "latest.json", latest);
    writeArtifact(sourceDirectory, "invalid.json", { event_type: "other" });

    const result = exportLatestCompletedTranscript({
      sourceDirectory,
      outputDirectory,
    });

    expect(result.occurredAt).toBe(latest.occurred_at);
    expect(result.completionReason).toBe("remote_hangup");
    expect(
      JSON.parse(readFileSync(result.outputPath, "utf8")) as unknown,
    ).toEqual(latest);
  });

  it("fails closed when transcript text looks like restricted data", () => {
    const root = mkdtempSync(join(tmpdir(), "tsunagu-handoff-"));
    const sourceDirectory = join(root, "source");
    mkdirSync(sourceDirectory);
    writeArtifact(
      sourceDirectory,
      "restricted.json",
      createArtifact({
        endedAt: "2026-08-30T00:01:00.000Z",
        text: "連絡先は+815012345678です",
      }),
    );

    expect(() =>
      exportLatestCompletedTranscript({
        sourceDirectory,
        outputDirectory: join(root, "output"),
      }),
    ).toThrowError(TranscriptHandoffError);
  });

  it("is idempotent for the same handoff artifact", () => {
    const root = mkdtempSync(join(tmpdir(), "tsunagu-handoff-"));
    const sourceDirectory = join(root, "source");
    const outputDirectory = join(root, "output");
    mkdirSync(sourceDirectory);
    writeArtifact(
      sourceDirectory,
      "latest.json",
      createArtifact({ endedAt: "2026-08-30T00:01:00.000Z" }),
    );

    const first = exportLatestCompletedTranscript({
      sourceDirectory,
      outputDirectory,
    });
    const second = exportLatestCompletedTranscript({
      sourceDirectory,
      outputDirectory,
    });

    expect(second.outputPath).toBe(first.outputPath);
  });
});
