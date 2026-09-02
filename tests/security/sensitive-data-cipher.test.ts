import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  SensitiveDataCipher,
  SensitiveDataConfigurationError,
  SensitiveDataIntegrityError,
  decodeEncryptionKey,
} from "../../apps/voice-gateway/src/security/sensitive-data-cipher.js";

function encryptedCipher(key = randomBytes(32).toString("base64")) {
  return new SensitiveDataCipher({
    encryptionKey: key,
    allowPlaintextStorage: false,
    allowLegacyPlaintextRead: false,
  });
}

describe("SensitiveDataCipher", () => {
  it("round-trips AES-256-GCM values with a different nonce each time", () => {
    const cipher = encryptedCipher();
    const context = "conversation_analyses.transcript:call-1";
    const first = cipher.protect("秘密の会話本文", context);
    const second = cipher.protect("秘密の会話本文", context);

    expect(first).toMatch(/^enc:v1:aes256gcm:/);
    expect(first).not.toContain("秘密の会話本文");
    expect(first).not.toBe(second);
    expect(cipher.reveal(first, context)).toBe("秘密の会話本文");
    expect(cipher.reveal(second, context)).toBe("秘密の会話本文");
  });

  it("detects ciphertext tampering and context swapping", () => {
    const cipher = encryptedCipher();
    const context = "delivery_outbox.payload_json:event-1";
    const protectedValue = cipher.protect("restricted payload", context);
    const last = protectedValue.at(-1);
    const tampered = `${protectedValue.slice(0, -1)}${last === "A" ? "B" : "A"}`;

    expect(() => cipher.reveal(tampered, context))
      .toThrow(SensitiveDataIntegrityError);
    expect(() => cipher.reveal(
      protectedValue,
      "delivery_outbox.payload_json:event-2",
    )).toThrow(SensitiveDataIntegrityError);
  });

  it("rejects the wrong key, malformed keys, and unknown envelope versions", () => {
    const first = encryptedCipher();
    const protectedValue = first.protect("private", "table.column:row");
    const second = encryptedCipher();

    expect(() => second.reveal(protectedValue, "table.column:row"))
      .toThrow(SensitiveDataIntegrityError);
    for (const malformed of ["short", randomBytes(31).toString("base64"), "A".repeat(44)]) {
      expect(() => decodeEncryptionKey(malformed))
        .toThrow(SensitiveDataConfigurationError);
    }
    expect(() => first.reveal(
      protectedValue.replace("enc:v1:", "enc:v2:"),
      "table.column:row",
    )).toThrow(SensitiveDataIntegrityError);
  });

  it("permits plaintext writes and legacy reads only through explicit policy", () => {
    expect(() => new SensitiveDataCipher({
      allowPlaintextStorage: false,
      allowLegacyPlaintextRead: false,
    })).toThrow(SensitiveDataConfigurationError);

    const development = new SensitiveDataCipher({
      allowPlaintextStorage: true,
      allowLegacyPlaintextRead: false,
    });
    expect(development.protect("synthetic", "test.value:1")).toBe("synthetic");
    expect(development.reveal("synthetic", "test.value:1")).toBe("synthetic");

    const migration = new SensitiveDataCipher({
      encryptionKey: randomBytes(32).toString("base64"),
      allowPlaintextStorage: false,
      allowLegacyPlaintextRead: true,
    });
    expect(migration.reveal("legacy plaintext", "test.value:legacy"))
      .toBe("legacy plaintext");

    const strict = encryptedCipher();
    expect(() => strict.reveal("legacy plaintext", "test.value:legacy"))
      .toThrow(SensitiveDataIntegrityError);
  });
});
