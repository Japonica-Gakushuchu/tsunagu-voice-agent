import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";

import {
  conversationTranscriptReadyV1Schema,
  type ConversationTranscriptReadyV1,
} from "../../contracts/src/conversation-transcript-ready-v1.js";

const RESTRICTED_KEY_PATTERN =
  /phone|twilio|stream.?sid|api.?key|authorization|auth.?token/i;
const RESTRICTED_VALUE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/,
  /\b(?:AC|CA|MZ|SM|MM|NO)[A-Fa-f0-9]{32}\b/,
  /\+[0-9][0-9 ()-]{7,}[0-9]/,
  /(?:^|[^0-9])0(?:50|70|80|90)[- ]?[0-9]{4}[- ]?[0-9]{4}(?:[^0-9]|$)/,
] as const;

export class TranscriptHandoffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptHandoffError";
  }
}

export interface TranscriptHandoffResult {
  sourcePath: string;
  outputPath: string;
  occurredAt: string;
  preset: ConversationTranscriptReadyV1["data"]["preset"];
  completionReason: ConversationTranscriptReadyV1["data"]["completion_reason"];
  transcriptTurns: number;
}

function hasRestrictedData(value: unknown): boolean {
  if (typeof value === "string") {
    return RESTRICTED_VALUE_PATTERNS.some((pattern) => pattern.test(value));
  }
  if (Array.isArray(value)) {
    return value.some((entry) => hasRestrictedData(entry));
  }
  if (typeof value !== "object" || value === null) return false;

  return Object.entries(value).some(
    ([key, entry]) =>
      RESTRICTED_KEY_PATTERN.test(key) || hasRestrictedData(entry),
  );
}

function readTranscriptArtifact(
  path: string,
): ConversationTranscriptReadyV1 | undefined {
  try {
    return conversationTranscriptReadyV1Schema.parse(
      JSON.parse(readFileSync(path, "utf8")),
    );
  } catch {
    return undefined;
  }
}

export function exportLatestCompletedTranscript(input: {
  sourceDirectory: string;
  outputDirectory: string;
}): TranscriptHandoffResult {
  const sourceDirectory = resolve(input.sourceDirectory);
  const outputDirectory = resolve(input.outputDirectory);
  let filenames: string[];
  try {
    filenames = readdirSync(sourceDirectory).filter((filename) =>
      filename.endsWith(".json"),
    );
  } catch {
    throw new TranscriptHandoffError("Transcript artifact directory is unavailable");
  }

  const candidates = filenames
    .map((filename) => {
      const path = resolve(sourceDirectory, filename);
      if (!statSync(path).isFile()) return undefined;
      const event = readTranscriptArtifact(path);
      return event === undefined ? undefined : { path, event };
    })
    .filter(
      (
        candidate,
      ): candidate is {
        path: string;
        event: ConversationTranscriptReadyV1;
      } =>
        candidate !== undefined &&
        candidate.event.data.completion_reason === "remote_hangup",
    )
    .sort(
      (left, right) =>
        Date.parse(right.event.data.ended_at) -
        Date.parse(left.event.data.ended_at),
    );

  const latest = candidates[0];
  if (latest === undefined) {
    throw new TranscriptHandoffError(
      "No normally completed transcript artifact was found",
    );
  }
  if (hasRestrictedData(latest.event)) {
    throw new TranscriptHandoffError(
      "Latest transcript contains restricted-looking data",
    );
  }

  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  const outputPath = resolve(outputDirectory, basename(latest.path));
  const serialized = `${JSON.stringify(latest.event, null, 2)}\n`;
  try {
    writeFileSync(outputPath, serialized, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
  } catch {
    let existing: string;
    try {
      existing = readFileSync(outputPath, "utf8");
    } catch {
      throw new TranscriptHandoffError("Unable to write transcript handoff");
    }
    if (existing !== serialized) {
      throw new TranscriptHandoffError(
        "Transcript handoff destination already contains different data",
      );
    }
  }

  return {
    sourcePath: latest.path,
    outputPath,
    occurredAt: latest.event.occurred_at,
    preset: latest.event.data.preset,
    completionReason: latest.event.data.completion_reason,
    transcriptTurns: latest.event.data.transcript.length,
  };
}
