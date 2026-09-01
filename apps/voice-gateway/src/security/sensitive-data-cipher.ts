import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const prefix = "enc:v1";

export function decodeEncryptionKey(value: string): Buffer {
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64").replace(/=+$/, "") !== value.trim().replace(/=+$/, "")) {
    throw new Error("DATA_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  }
  return key;
}

export class SensitiveDataCipher {
  readonly #key: Buffer | undefined;
  constructor(base64Key?: string) {
    this.#key = base64Key ? decodeEncryptionKey(base64Key) : undefined;
  }

  get enabled(): boolean { return this.#key !== undefined; }

  protect(value: string): string {
    if (!this.#key) return value;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return [prefix, iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(":");
  }

  reveal(value: string): string {
    if (!value.startsWith(`${prefix}:`)) return value;
    if (!this.#key) throw new Error("encrypted data requires DATA_ENCRYPTION_KEY");
    const parts = value.split(":");
    if (parts.length !== 5) throw new Error("encrypted data is malformed");
    const iv = Buffer.from(parts[2]!, "base64");
    const tag = Buffer.from(parts[3]!, "base64");
    const encrypted = Buffer.from(parts[4]!, "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.#key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  }
}
