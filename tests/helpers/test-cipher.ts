import { SensitiveDataCipher } from "../../apps/voice-gateway/src/security/sensitive-data-cipher.js";

export function createPlaintextTestCipher(): SensitiveDataCipher {
  return new SensitiveDataCipher({
    allowPlaintextStorage: true,
    allowLegacyPlaintextRead: false,
  });
}
