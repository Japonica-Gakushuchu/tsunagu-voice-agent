import { describe, expect, it, vi } from "vitest";
import { BrowserRealtimeBridge } from "../../apps/voice-gateway/src/browser/browser-realtime-bridge.js";
import type { RealtimeProviderEvent, RealtimeProviderEventListener, RealtimeProviderSession } from "../../apps/voice-gateway/src/providers/realtime-provider.js";
class Provider implements RealtimeProviderSession {
  listener?: RealtimeProviderEventListener; connect = vi.fn(async () => undefined); startConversation = vi.fn(); requestResponse = vi.fn(() => true); requestBackchannel = vi.fn(() => true); activateClosing = vi.fn(); resumeConversation = vi.fn(); appendInputAudio = vi.fn(() => true); cancelResponse = vi.fn(); close = vi.fn(); onEvent(listener: RealtimeProviderEventListener) { this.listener = listener; return () => { delete this.listener; }; } emit(event: RealtimeProviderEvent) { this.listener?.(event); }
}
describe("browser realtime bridge", () => {
  it("uses current transcript events and forwards audio", async () => {
    const sent: string[] = []; const socket = { readyState: 1, send: (data: string) => sent.push(data), close: vi.fn() }; const provider = new Provider(); const bridge = new BrowserRealtimeBridge(socket, provider, 60_000);
    await bridge.connect(); bridge.handle(JSON.stringify({ type: "audio", audio: "AA==" })); provider.emit({ type: "user_transcript", text: "こんにちは" }); provider.emit({ type: "assistant_transcript", text: "こんにちは" });
    expect(provider.startConversation).toHaveBeenCalledOnce(); expect(provider.appendInputAudio).toHaveBeenCalledWith("AA=="); expect(sent.some((value) => value.includes('"speaker":"user"'))).toBe(true); bridge.close();
  });
});
