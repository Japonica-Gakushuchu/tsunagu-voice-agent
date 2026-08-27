import { describe, expect, it } from "vitest";

import { PhoneNumberAllowlist } from "../../apps/voice-gateway/src/security/phone-allowlist.js";

describe("PhoneNumberAllowlist", () => {
  const allowlist = new PhoneNumberAllowlist(new Set(["+815000000001"]));

  it("allows an exact E.164 match", () => {
    expect(allowlist.allows("+815000000001")).toBe(true);
  });

  it("rejects a number outside the allowlist", () => {
    expect(allowlist.allows("+815000000002")).toBe(false);
  });

  it("rejects a missing number", () => {
    expect(allowlist.allows(undefined)).toBe(false);
  });
});
