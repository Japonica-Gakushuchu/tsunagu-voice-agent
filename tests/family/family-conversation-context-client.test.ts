import { describe, expect, it, vi } from "vitest";

import {
  FamilyContextFetchError,
  FamilyConversationContextClient,
} from "../../apps/voice-gateway/src/family/family-conversation-context-client.js";

const subjectA = {
  family_id: "00000000-0000-4000-8000-000000000010",
  person_id: "00000000-0000-4000-8000-000000000011",
};

function context(index: number) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    content: `家族の共有情報${index}`,
    status: "active",
    usage_mode: index % 2 === 0 ? "ongoing" : "one_time",
    expires_at: null,
    last_discussed_at: index === 2 ? "2026-09-01T06:00:00.000Z" : null,
  };
}

describe("FamilyConversationContextClient", () => {
  it("uses the authenticated subject-scoped endpoint and caps active items at five", async () => {
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    const fetchImpl = vi.fn(async (
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      capturedUrl = String(input);
      capturedInit = init;
      return Response.json({
        items: Array.from({ length: 6 }, (_, index) => context(index + 1)),
      });
    });
    const client = new FamilyConversationContextClient({
      apiUrl: "https://family.example.test/api/internal/family-conversation-context",
      apiToken: "test-server-token",
    }, { fetchImpl });

    const items = await client.fetchActive(subjectA);

    expect(items).toHaveLength(5);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(capturedUrl).toBe(
      "https://family.example.test/api/internal/family-conversation-context",
    );
    expect(new URL(capturedUrl ?? "https://invalid.test").search).toBe("");
    expect(capturedInit?.method).toBe("POST");
    expect(new Headers(capturedInit?.headers).get("authorization")).toBe(
      "Bearer test-server-token",
    );
    expect(JSON.parse(String(capturedInit?.body))).toEqual(subjectA);
    expect(items[1]).toMatchObject({
      usage_mode: "ongoing",
      last_discussed_at: "2026-09-01T06:00:00.000Z",
    });
  });

  it("returns an empty list without failing the call", async () => {
    const client = new FamilyConversationContextClient({
      apiUrl: "https://family.example.test/api/internal/family-conversation-context",
      apiToken: "test-server-token",
    }, { fetchImpl: async () => Response.json({ items: [] }) });

    await expect(client.fetchActive(subjectA)).resolves.toEqual([]);
  });

  it("classifies timeout without retrying", async () => {
    const error = new Error("timed out");
    error.name = "TimeoutError";
    const fetchImpl = vi.fn(async () => Promise.reject(error));
    const client = new FamilyConversationContextClient({
      apiUrl: "https://family.example.test/api/internal/family-conversation-context",
      apiToken: "test-server-token",
    }, { fetchImpl });

    await expect(client.fetchActive(subjectA)).rejects.toMatchObject({
      reason: "timeout",
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("classifies a Family API 500 without reading or logging its body", async () => {
    const client = new FamilyConversationContextClient({
      apiUrl: "https://family.example.test/api/internal/family-conversation-context",
      apiToken: "test-server-token",
    }, { fetchImpl: async () => new Response("private details", { status: 500 }) });

    await expect(client.fetchActive(subjectA)).rejects.toMatchObject({
      reason: "http_error",
      httpStatus: 500,
    });
  });

  it.each([
    { items: [{ ...context(1), id: "not-a-uuid" }] },
    { items: [{ ...context(1), status: "archived" }] },
    { items: [{ ...context(1), content: "" }] },
    { items: [{ ...context(1), usage_mode: "forever" }] },
    { items: [{ ...context(1), expires_at: "not-a-date" }] },
    { unexpected: [] },
  ])("rejects malformed data without returning partial context", async (body) => {
    const client = new FamilyConversationContextClient({
      apiUrl: "https://family.example.test/api/internal/family-conversation-context",
      apiToken: "test-server-token",
    }, { fetchImpl: async () => Response.json(body) });

    await expect(client.fetchActive(subjectA)).rejects.toBeInstanceOf(
      FamilyContextFetchError,
    );
    await expect(client.fetchActive(subjectA)).rejects.toMatchObject({
      reason: "malformed_response",
    });
  });
});
