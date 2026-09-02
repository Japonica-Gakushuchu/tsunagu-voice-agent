import "dotenv/config";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { AnalysisStore } from "../analysis/analysis-store.js";
import { loadStorageSecurityConfig } from "../config.js";
import { SensitiveDataCipher } from "../security/sensitive-data-cipher.js";

const databasePath = resolve(process.cwd(), process.env.DATABASE_PATH ?? "data/tsunagu.db");
await mkdir(dirname(databasePath), { recursive: true });
const cipher = new SensitiveDataCipher(loadStorageSecurityConfig());
const store = new AnalysisStore(databasePath, { cipher });
store.close();
cipher.destroy();
console.log(`Database ready: ${databasePath}`);
