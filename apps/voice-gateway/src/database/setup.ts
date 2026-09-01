import "dotenv/config";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createAnalysisStoreFromEnvironment } from "../analysis/analysis-store.js";

const databasePath = resolve(process.cwd(), process.env.DATABASE_PATH ?? "data/tsunagu.db");
await mkdir(dirname(databasePath), { recursive: true });
const store = createAnalysisStoreFromEnvironment(databasePath);
store.close();
console.log(`Database ready: ${databasePath}`);
