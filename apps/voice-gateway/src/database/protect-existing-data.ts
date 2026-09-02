import "dotenv/config";

import { access } from "node:fs/promises";
import { resolve } from "node:path";

import { AnalysisStore } from "../analysis/analysis-store.js";
import { loadStorageSecurityConfig } from "../config.js";
import type {
  DeliveryTransport,
  PersistentDeliveryOutbox as PersistentDeliveryOutboxType,
} from "../observability/delivery-outbox.js";
import { PersistentDeliveryOutbox } from "../observability/delivery-outbox.js";
import type { SafeLogger } from "../observability/safe-logger.js";
import { SensitiveDataCipher } from "../security/sensitive-data-cipher.js";

const CONFIRMATION = "ENCRYPT_EXISTING_DATA";
const databasePath = resolve(
  process.cwd(),
  process.env.DATABASE_PATH ?? "data/tsunagu.db",
);

if (process.env.TSUNAGU_CONFIRM_DATA_MIGRATION !== CONFIRMATION) {
  throw new Error(
    `Set TSUNAGU_CONFIRM_DATA_MIGRATION=${CONFIRMATION} to run this offline migration`,
  );
}

await access(databasePath);
const security = loadStorageSecurityConfig();
if (
  !security.encryptionKey
  || security.allowPlaintextStorage
  || !security.allowLegacyPlaintextRead
) {
  throw new Error(
    "Migration requires DATA_ENCRYPTION_KEY, plaintext writes disabled, and legacy plaintext reads enabled",
  );
}

const logger: SafeLogger = {
  info() {},
  error() {},
};
const unusedTransport: DeliveryTransport = {
  async send() {
    return { ok: true };
  },
};
const outboxConfig = {
  databasePath,
  maxAttempts: 1,
  baseDelayMs: 100,
  maxDelayMs: 1_000,
  pollIntervalMs: 60_000,
  batchSize: 1,
};

let store: AnalysisStore | undefined;
let outbox: PersistentDeliveryOutboxType | undefined;
const cipher = new SensitiveDataCipher(security);
try {
  store = new AnalysisStore(databasePath, { cipher });
  outbox = new PersistentDeliveryOutbox(outboxConfig, {
    transport: unusedTransport,
    logger,
    cipher,
  });
  const analysisValuesEncrypted = store.reencryptSensitiveData();
  const outboxPayloadsEncrypted = outbox.reencryptSensitiveData();
  const remainingUnprotected = store.countUnprotectedSensitiveValues()
    + outbox.countUnprotectedPayloads();
  if (remainingUnprotected !== 0) {
    throw new Error("Sensitive data migration verification failed");
  }
  console.info(JSON.stringify({
    analysisValuesEncrypted,
    outboxPayloadsEncrypted,
    remainingUnprotected,
  }));
} finally {
  await outbox?.stop();
  store?.close();
  cipher.destroy();
}
