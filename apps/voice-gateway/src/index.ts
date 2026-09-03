import "dotenv/config";

import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { AnalysisStore } from "./analysis/analysis-store.js";
import type { AnalysisStorePort } from "./analysis/analysis-store-port.js";
import { AnalysisFollowUpReader } from "./analysis/follow-up-context-reader.js";
import { PostCallAnalysisCoordinator } from "./analysis/post-call-analysis-coordinator.js";
import { RemoteAnalysisStore } from "./analysis/remote-analysis-store.js";
import { TranscriptAnalysisError } from "./analysis/transcript-analyzer.js";
import { loadVoiceGatewayConfig } from "./config.js";
import { DataRetentionManager } from "./database/data-retention.js";
import { ConsoleSafeLogger } from "./observability/safe-logger.js";
import {
  ObservationHandoff,
  ObservationHandoffError,
} from "./observability/observation-handoff.js";
import {
  HandoffHttpTransport,
  PersistentDeliveryOutbox,
} from "./observability/delivery-outbox.js";
import { buildVoiceGateway } from "./server.js";
import { SensitiveDataCipher } from "./security/sensitive-data-cipher.js";

async function main(): Promise<void> {
  const config = loadVoiceGatewayConfig();
  const logger = new ConsoleSafeLogger();
  const databasePath = resolve(process.cwd(), config.databasePath);
  await mkdir(dirname(databasePath), { recursive: true });
  const sensitiveDataCipher = new SensitiveDataCipher(config.storageSecurity);
  let deliveryOutbox: PersistentDeliveryOutbox | undefined;
  if (config.observationHandoff) {
    deliveryOutbox = new PersistentDeliveryOutbox({
      databasePath,
      ...config.deliveryOutbox,
    }, {
      transport: new HandoffHttpTransport(config.observationHandoff),
      logger,
      cipher: sensitiveDataCipher,
    });
  }
  const observationHandoff = config.observationHandoff
    ? new ObservationHandoff(config.observationHandoff, {
        ...(deliveryOutbox ? { delivery: deliveryOutbox } : {}),
      })
    : undefined;
  let analysisStore: AnalysisStore | undefined;
  let postCallStore: AnalysisStorePort | undefined;
  let postCallAnalysis: PostCallAnalysisCoordinator | undefined;
  if (
    config.postCallAnalysisEnabled
    && config.observationHandoff
    && observationHandoff
  ) {
    if (config.dataService) {
      postCallStore = new RemoteAnalysisStore(config.dataService);
    } else {
      analysisStore = new AnalysisStore(databasePath, {
        cipher: sensitiveDataCipher,
      });
      postCallStore = analysisStore;
    }
    postCallAnalysis = new PostCallAnalysisCoordinator({
      apiKey: config.openAiApiKey,
      model: config.openAiAnalysisModel,
      ...(config.observationHandoff.defaultIdentity
        ? { defaultIdentity: config.observationHandoff.defaultIdentity }
        : {}),
    }, {
      store: postCallStore,
      publisher: observationHandoff,
    });
  }
  const app = await buildVoiceGateway(config, {
    logger,
    ...(analysisStore ? { analysisStore } : {}),
    ...(postCallStore
      ? { followUpContextReader: new AnalysisFollowUpReader(postCallStore) }
      : {}),
    onTranscriptReady: (event) => {
      if (!postCallAnalysis) return;
      void postCallAnalysis.handle(event).then((result) => {
        if (result.familyContextInteractionCount > 0) {
          logger.info("family_context_interaction_detected", {
            callSessionId: event.data.call_session_id,
            familyContextInteractionCount:
              result.familyContextInteractionCount,
          });
        }
        if (result.familyContextInteractionSavedCount > 0) {
          logger.info("family_context_interaction_saved", {
            callSessionId: event.data.call_session_id,
            familyContextInteractionCount:
              result.familyContextInteractionSavedCount,
          });
        }
        if (result.familyContextAnalysisStatus === "failed") {
          logger.error("family_context_analysis_failed", {
            callSessionId: event.data.call_session_id,
            ...(result.familyContextFailureStage
              ? {
                  familyContextAnalysisFailureStage:
                    result.familyContextFailureStage,
                }
              : {}),
          });
        }
        if (result.seniorEngagementMetricsStatus === "failed") {
          logger.error("senior_engagement_metrics_failed", {
            callSessionId: event.data.call_session_id,
          });
        }
        logger.info("post_call_analysis_succeeded", {
          callSessionId: event.data.call_session_id,
          observationCount: result.observationCount,
          analysisStatus: result.status,
        });
      }).catch((error: unknown) => {
        logger.error("post_call_analysis_failed", {
          callSessionId: event.data.call_session_id,
          analysisErrorCode: error instanceof TranscriptAnalysisError
            ? error.code
            : "unknown",
          ...(error instanceof TranscriptAnalysisError
              && error.httpStatus !== undefined
            ? { analysisHttpStatus: error.httpStatus }
            : {}),
          ...(error instanceof TranscriptAnalysisError
              && error.issuePaths !== undefined
            ? { analysisIssuePaths: error.issuePaths }
            : {}),
          ...(error instanceof ObservationHandoffError
            ? { handoffErrorCode: error.code }
            : {}),
          ...(error instanceof ObservationHandoffError
              && error.httpStatus !== undefined
            ? { handoffHttpStatus: error.httpStatus }
            : {}),
        });
      });
    },
    onConversationUxMetrics: (event) => {
      if (!observationHandoff || postCallAnalysis) return;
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
  const retentionManager = new DataRetentionManager({
    databasePath,
    conversationDays: config.retention.conversationDays,
    deadLetterDays: config.retention.deadLetterDays,
    sweepIntervalMs: config.retention.sweepIntervalMs,
  }, { logger });
  await app.listen({ host: config.host, port: config.port });
  deliveryOutbox?.start();
  retentionManager.start();
  let shutdownStarted = false;
  const shutdown = (): void => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    void app.close()
      .catch(() => undefined)
      .then(async () => {
        try {
          retentionManager.stop();
        } finally {
          try {
            await deliveryOutbox?.stop();
          } finally {
            analysisStore?.close();
            sensitiveDataCipher.destroy();
          }
        }
      })
      .catch(() => {
        console.error("Voice Gateway graceful shutdown failed.");
        process.exitCode = 1;
      });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  logger.info("gateway_started");
}

main().catch(() => {
  console.error("Voice Gateway failed to start. Check required configuration.");
  process.exitCode = 1;
});
