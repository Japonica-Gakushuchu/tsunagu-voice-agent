import { describe, expect, it } from "vitest";
import { createBrowserVoicePage } from "../../apps/voice-gateway/src/browser/browser-page.js";
describe("browser voice page", () => {
  it("contains authenticated microphone controls without embedded credentials", () => { const html=createBrowserVoicePage(); expect(html).toContain("getUserMedia"); expect(html).toContain("tsunagu-device-v1"); expect(html).toContain("auth."); expect(html).toContain('type="password"'); expect(html).not.toContain("OPENAI_API_KEY"); });
});
