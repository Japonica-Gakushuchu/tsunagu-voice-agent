import { createHmac } from "node:crypto";

const e164Pattern = /^\+[1-9]\d{7,14}$/;

export function createPhoneLookupHash(phoneNumber: string, secret: string): string {
  const normalized = phoneNumber.trim();
  if (!e164Pattern.test(normalized)) throw new Error("phone number must be E.164 format");
  if (secret.length < 32) throw new Error("phone identity HMAC secret must be at least 32 characters");
  return createHmac("sha256", secret).update(`twilio:${normalized}`, "utf8").digest("hex");
}
