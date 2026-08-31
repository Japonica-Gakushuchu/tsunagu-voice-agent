import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ConversationTranscriptReadyV1 } from "../../../../packages/contracts/src/conversation-transcript-ready-v1.js";
import type { ConversationUxMetricsV1 } from "../../../../packages/contracts/src/conversation-ux-metrics-v1.js";

type EvaluationArtifact =
  | ConversationTranscriptReadyV1
  | ConversationUxMetricsV1;

export class EvaluationArtifactWriter {
  readonly #directory: string;

  constructor(directory: string) {
    this.#directory = resolve(directory);
  }

  write(event: EvaluationArtifact): void {
    mkdirSync(this.#directory, { recursive: true, mode: 0o700 });
    const timestamp = event.occurred_at.replaceAll(":", "-");
    const filename = `${timestamp}-${event.event_id}.json`;
    writeFileSync(
      resolve(this.#directory, filename),
      `${JSON.stringify(event, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600, flag: "wx" },
    );
  }
}
