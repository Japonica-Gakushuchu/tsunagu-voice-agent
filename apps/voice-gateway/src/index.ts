import "dotenv/config";

import { loadBrowserRealtimeConfig } from "./config.js";
import { ConsoleSafeLogger } from "./observability/safe-logger.js";
import { buildVoiceGateway } from "./server.js";

async function main(): Promise<void> {
  const config = loadBrowserRealtimeConfig();
  const logger = new ConsoleSafeLogger();
  const app = await buildVoiceGateway(config, { logger });
  await app.listen({ host: config.host, port: config.port });
  logger.info("gateway_started");
}

main().catch((error) => {
  if (error instanceof Error) {
    console.error("Voice Gateway failed to start.");
    console.error(error.message);
  } else {
    console.error("Voice Gateway failed to start. Check required configuration.");
  }
  process.exitCode = 1;
});
