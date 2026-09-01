import { afterEach, describe, expect, it, vi } from "vitest";

import {
  analyzeTranscript,
  TranscriptAnalysisError,
} from "../../apps/voice-gateway/src/analysis/transcript-analyzer.js";

const options = { apiKey: "test-key", model: "test-model" };

function responsePayload(text: string): object {
  return {
    output: [{
      type: "message",
      content: [{ type: "output_text", text }],
    }],
  };
}

describe("TranscriptAnalysisError classification", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("classifies API failures without retaining the provider message", async () => {
    const restrictedMessage = "restricted provider response";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: { message: restrictedMessage },
    }), { status: 429, headers: { "Content-Type": "application/json" } })));

    const error = await analyzeTranscript("user: test", options).catch(
      (value: unknown) => value,
    );

    expect(error).toBeInstanceOf(TranscriptAnalysisError);
    expect(error).toMatchObject({ code: "api_error", httpStatus: 429 });
    expect(JSON.stringify(error)).not.toContain(restrictedMessage);
    expect((error as Error).message).not.toContain(restrictedMessage);
  });

  it("classifies missing output and invalid JSON without retaining output text", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      output: [],
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    await expect(analyzeTranscript("user: test", options)).rejects.toMatchObject({
      code: "missing_output_text",
    });

    const restrictedOutput = "not-json-restricted-output";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(
      responsePayload(restrictedOutput),
    ), { status: 200, headers: { "Content-Type": "application/json" } })));
    const error = await analyzeTranscript("user: test", options).catch(
      (value: unknown) => value,
    );
    expect(error).toMatchObject({ code: "invalid_json" });
    expect(JSON.stringify(error)).not.toContain(restrictedOutput);
  });

  it("reports only schema paths for schema mismatches", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(
      responsePayload("{}"),
    ), { status: 200, headers: { "Content-Type": "application/json" } })));

    const error = await analyzeTranscript("user: test", options).catch(
      (value: unknown) => value,
    );

    expect(error).toMatchObject({ code: "schema_mismatch" });
    expect((error as TranscriptAnalysisError).issuePaths?.length).toBeGreaterThan(0);
    expect((error as Error).message).toBe(
      "Transcript analysis failed: schema_mismatch",
    );
  });

  it("classifies transport failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("restricted network details");
    }));

    await expect(analyzeTranscript("user: test", options)).rejects.toMatchObject({
      code: "request_failed",
    });
  });
});
