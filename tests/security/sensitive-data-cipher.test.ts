import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SensitiveDataCipher, decodeEncryptionKey } from "../../apps/voice-gateway/src/security/sensitive-data-cipher.js";

describe("SensitiveDataCipher", () => {
  const key = randomBytes(32).toString("base64");

  it("encrypts with authenticated random nonces and decrypts correctly", () => {
    const cipher = new SensitiveDataCipher(key);
    const first = cipher.protect("private transcript");
    const second = cipher.protect("private transcript");
    expect(first).toMatch(/^enc:v1:/);
    expect(first).not.toContain("private transcript");
    expect(first).not.toBe(second);
    expect(cipher.reveal(first)).toBe("private transcript");
  });

  it("rejects a wrong key and malformed key material", () => {
    const encrypted = new SensitiveDataCipher(key).protect("private");
    expect(() => new SensitiveDataCipher(randomBytes(32).toString("base64")).reveal(encrypted)).toThrow();
    expect(() => decodeEncryptionKey("short")).toThrow("base64-encoded 32-byte key");
  });

  it("keeps legacy plaintext readable during migration", () => {
    expect(new SensitiveDataCipher(key).reveal("legacy plaintext")).toBe("legacy plaintext");
  });
});
