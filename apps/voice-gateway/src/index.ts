import "dotenv/config";

import { loadVoiceGatewayConfig } from "./config.js";
import { ConsoleSafeLogger } from "./observability/safe-logger.js";
import { ObservationHandoff } from "./observability/observation-handoff.js";
import { buildVoiceGateway } from "./server.js";

async function main(): Promise<void> {
  const config = loadVoiceGatewayConfig();
  const logger = new ConsoleSafeLogger();
  const observationHandoff = config.observationHandoff
    ? new ObservationHandoff(config.observationHandoff)
    : undefined;
  const app = await buildVoiceGateway(config, {
    logger,
    onConversationUxMetrics: (event) => {
      if (!observationHandoff) return;
      void observationHandoff.send(event).then((observationCount) => {
        logger.info("observation_handoff_succeeded", {
          callSessionId: event.data.call_session_id,
          observationCount,
        });
      }).catch(() => {
        logger.error("observation_handoff_failed", {
          callSessionId: event.data.call_session_id,
        });
      });
    },
  });
  await app.listen({ host: config.host, port: config.port });
  logger.info("gateway_started");
}

main().catch(() => {
  console.error("Voice Gateway failed to start. Check required configuration.");
  process.exitCode = 1;
});
