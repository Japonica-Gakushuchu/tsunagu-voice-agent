import "dotenv/config";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createAnalysisStoreFromEnvironment } from "../analysis/analysis-store.js";

const databasePath = resolve(process.cwd(), process.env.DATABASE_PATH ?? "data/tsunagu.db");
await mkdir(dirname(databasePath), { recursive: true });
const store = createAnalysisStoreFromEnvironment(databasePath);
store.registerFamilyMember({ familyId: "family-demo", personId: "senior-demo", role: "senior" });
store.registerFamilyMember({ familyId: "family-demo", personId: "child-demo", role: "child" });
store.close();
console.log(`Synthetic seed ready: family-demo / senior-demo / child-demo`);
