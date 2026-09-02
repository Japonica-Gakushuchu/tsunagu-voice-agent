import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

const ENVELOPE_PREFIX = "enc:v1:aes256gcm";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const BASE64_KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;

export type SensitiveDataCipherConfig = {
  encryptionKey?: string;
  allowPlaintextStorage: boolean;
  allowLegacyPlaintextRead: boolean;
};

export class SensitiveDataConfigurationError extends Error {
  constructor() {
    super("Sensitive data storage is not safely configured");
    this.name = "SensitiveDataConfigurationError";
  }
}

export class SensitiveDataIntegrityError extends Error {
  constructor() {
    super("Sensitive data authentication failed");
    this.name = "SensitiveDataIntegrityError";
  }
}

export function decodeEncryptionKey(value: string): Buffer {
  const normalized = value.trim();
  if (!BASE64_KEY_PATTERN.test(normalized)) {
    throw new SensitiveDataConfigurationError();
  }
  const key = Buffer.from(normalized, "base64");
  if (
    key.length !== KEY_BYTES
    || key.toString("base64") !== normalized
  ) {
    throw new SensitiveDataConfigurationError();
  }
  return key;
}

export function isValidEncryptionKey(value: string): boolean {
  try {
    decodeEncryptionKey(value);
    return true;
  } catch {
    return false;
  }
}

function decodeBase64Part(value: string, expectedBytes?: number) {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new SensitiveDataIntegrityError();
  }
  const decoded = Buffer.from(value, "base64");
  if (
    decoded.toString("base64") !== value
    || (expectedBytes !== undefined && decoded.length !== expectedBytes)
  ) {
    throw new SensitiveDataIntegrityError();
  }
  return decoded;
}

export class SensitiveDataCipher {
  readonly #key: Buffer | undefined;
  readonly #keyId: string | undefined;
  readonly #allowPlaintextStorage: boolean;
  readonly #allowLegacyPlaintextRead: boolean;

  constructor(config: SensitiveDataCipherConfig) {
    this.#allowPlaintextStorage = config.allowPlaintextStorage;
    this.#allowLegacyPlaintextRead = config.allowLegacyPlaintextRead;
    if (config.encryptionKey) {
      this.#key = decodeEncryptionKey(config.encryptionKey);
      this.#keyId = createHash("sha256")
        .update(this.#key)
        .digest("base64url")
        .slice(0, 12);
    } else if (!config.allowPlaintextStorage) {
      throw new SensitiveDataConfigurationError();
    }
  }

  get encryptionEnabled(): boolean {
    return this.#key !== undefined;
  }

  get acceptsLegacyPlaintext(): boolean {
    return this.#allowPlaintextStorage || this.#allowLegacyPlaintextRead;
  }

  isProtected(value: string): boolean {
    return value.startsWith(`${ENVELOPE_PREFIX}:`);
  }

  protect(value: string, context: string): string {
    this.#assertContext(context);
    if (!this.#key || !this.#keyId) {
      if (!this.#allowPlaintextStorage) {
        throw new SensitiveDataConfigurationError();
      }
      return value;
    }

    const nonce = randomBytes(NONCE_BYTES);
    const header = `${ENVELOPE_PREFIX}:${this.#keyId}`;
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
    cipher.setAAD(Buffer.from(`${header}\0${context}`, "utf8"));
    const encrypted = Buffer.concat([
      cipher.update(value, "utf8"),
      cipher.final(),
    ]);
    return [
      header,
      nonce.toString("base64"),
      cipher.getAuthTag().toString("base64"),
      encrypted.toString("base64"),
    ].join(":");
  }

  reveal(value: string, context: string): string {
    this.#assertContext(context);
    if (!value.startsWith("enc:")) {
      if (!this.acceptsLegacyPlaintext) {
        throw new SensitiveDataIntegrityError();
      }
      return value;
    }
    if (!this.isProtected(value) || !this.#key || !this.#keyId) {
      throw new SensitiveDataIntegrityError();
    }

    try {
      const parts = value.split(":");
      if (parts.length !== 7) throw new SensitiveDataIntegrityError();
      const [, version, algorithm, keyId, nonceValue, tagValue, encryptedValue] = parts;
      if (
        version !== "v1"
        || algorithm !== "aes256gcm"
        || keyId !== this.#keyId
        || nonceValue === undefined
        || tagValue === undefined
        || encryptedValue === undefined
      ) {
        throw new SensitiveDataIntegrityError();
      }
      const header = `${ENVELOPE_PREFIX}:${keyId}`;
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.#key,
        decodeBase64Part(nonceValue, NONCE_BYTES),
      );
      decipher.setAAD(Buffer.from(`${header}\0${context}`, "utf8"));
      decipher.setAuthTag(decodeBase64Part(tagValue, AUTH_TAG_BYTES));
      return Buffer.concat([
        decipher.update(decodeBase64Part(encryptedValue)),
        decipher.final(),
      ]).toString("utf8");
    } catch (error) {
      if (error instanceof SensitiveDataIntegrityError) throw error;
      throw new SensitiveDataIntegrityError();
    }
  }

  destroy(): void {
    this.#key?.fill(0);
  }

  #assertContext(context: string): void {
    if (!context.trim()) throw new SensitiveDataConfigurationError();
  }
}
