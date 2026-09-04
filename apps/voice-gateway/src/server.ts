import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";

import type { CallCompletedV1 } from "../../../packages/contracts/src/call-completed-v1.js";
import type { ConversationTranscriptReadyV1 } from "../../../packages/contracts/src/conversation-transcript-ready-v1.js";
import type { ConversationUxMetricsV1 } from "../../../packages/contracts/src/conversation-ux-metrics-v1.js";
import { getConversationPreset } from "../../../packages/conversation/src/tsunagu-conversation.js";
import { AnalysisStore } from "./analysis/analysis-store.js";
import { BrowserRealtimeBridge } from "./browser/browser-realtime-bridge.js";
import { createBrowserVoicePage } from "./browser/browser-page.js";
import type { ConversationFollowUpReader } from "./analysis/follow-up-context-reader.js";
import { CallSessionRegistry } from "./call/session-registry.js";
import type { VoiceGatewayConfig } from "./config.js";
import { validateDeviceAuthorization } from "./device/device-auth.js";
import { DeviceOpenAiBridge } from "./device/device-openai-bridge.js";
import { DEVICE_MEDIA_STREAM_PATH } from "./device/device-messages.js";
import { registerFamilyApi } from "./family/family-api.js";
import { registerGoogleFamilyApi } from "./family/google-family-api.js";
import { registerIdentitySyncApi } from "./family/identity-sync-api.js";
import { GoogleIdTokenVerifier, type GoogleIdentityVerifier } from "./family/google-identity.js";
import { registerTestControlApi } from "./testing/test-control-api.js";
import {
  FamilyConversationContextClient,
  type FamilyConversationContextReader,
} from "./family/family-conversation-context-client.js";
import {
  applyCareSettingsToPreset,
  FamilyCareSettingsClient,
  SAFE_FAMILY_CARE_SETTINGS,
  selectRealtimeVoice,
  type FamilyCareSettingsReader,
} from "./family/family-care-settings-client.js";
import {
  SeniorEngagementClient,
  type SeniorEngagementCallStarter,
} from "./engagement/senior-engagement-client.js";
import { TwilioOpenAiBridge } from "./media/twilio-openai-bridge.js";
import { EvaluationArtifactWriter } from "./observability/evaluation-artifact-writer.js";
import { ConsoleSafeLogger, type SafeLogger } from "./observability/safe-logger.js";
import { OpenAiRealtimeProvider } from "./providers/openai-realtime-provider.js";
import type {
  ManualTurnRealtimeProviderFactory,
  RealtimeProviderFactory,
} from "./providers/realtime-provider.js";
import { registerConfidentialErrorHandling } from "./security/confidential-error-handler.js";
import { validateTwilioSignature } from "./security/twilio-signature.js";
import { SensitiveDataCipher } from "./security/sensitive-data-cipher.js";
import {
  createTwilioMediaStreamUrl,
  TWILIO_MEDIA_STREAM_PATH,
} from "./twilio/media-stream-url.js";
import { registerTwilioVoiceWebhook } from "./twilio/voice-webhook.js";
import { OutboundCallService, type TwilioCallsApi } from "./twilio/outbound-call-service.js";
import { registerInternalOutboundCallTrigger } from "./twilio/outbound-trigger.js";
import { registerOutboundStatusWebhook } from "./twilio/outbound-status-webhook.js";
import { ProductionTwilioCallsApi } from "./twilio/twilio-calls-api.js";

export interface VoiceGatewayOptions {
  sessions?: CallSessionRegistry;
  providerFactory?: RealtimeProviderFactory;
  deviceProviderFactory?: ManualTurnRealtimeProviderFactory;
  logger?: SafeLogger;
  onCallCompleted?(event: CallCompletedV1): void;
  onTranscriptReady?(event: ConversationTranscriptReadyV1): void;
  onConversationUxMetrics?(event: ConversationUxMetricsV1): void;
  analysisStore?: AnalysisStore;
  familyContextClient?: FamilyConversationContextReader;
  familyCareSettingsClient?: FamilyCareSettingsReader;
  seniorEngagementClient?: SeniorEngagementCallStarter;
  followUpContextReader?: ConversationFollowUpReader;
  googleIdentityVerifier?: GoogleIdentityVerifier;
  twilioCallsApi?: TwilioCallsApi;
}

export async function buildVoiceGateway(
  config: VoiceGatewayConfig,
  options: VoiceGatewayOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const sessions = options.sessions ?? new CallSessionRegistry();
  const logger = options.logger ?? new ConsoleSafeLogger();
  registerConfidentialErrorHandling(app, logger);
  const conversationPreset = getConversationPreset(
    config.conversationPresetName,
  );
  const evaluationArtifactWriter = config.writeEvaluationArtifacts
    ? new EvaluationArtifactWriter(config.evaluationArtifactDirectory)
    : undefined;
  const systemErrorAudioBase64 = config.systemErrorAudioPath ? (await readFile(resolve(process.cwd(), config.systemErrorAudioPath))).toString("base64") : undefined;
  const providerFactory =
    options.providerFactory ??
    ((initialization) => {
      const careSettings = initialization?.careSettings
        ?? SAFE_FAMILY_CARE_SETTINGS;
      return new OpenAiRealtimeProvider({
        apiKey: config.openAiApiKey,
        model: config.openAiRealtimeModel,
        voice: initialization?.careSettings
          ? selectRealtimeVoice(careSettings)
          : config.openAiRealtimeVoice,
        preset: initialization?.careSettings
          ? applyCareSettingsToPreset(conversationPreset, careSettings)
          : conversationPreset,
        memory: config.mockMemory,
        familyContext: initialization?.familyContext ?? [],
        followUpTopics: initialization?.followUpTopics ?? [],
        callSequenceNumber: initialization?.callSequenceNumber ?? 1,
        debugRealtimeEventLogs: config.debugRealtimeEventLogs,
        debugServerVad: config.debugServerVad,
        debugSimplePrompt: config.debugSimplePrompt,
      });
    });
  const familyContextClient = options.familyContextClient
    ?? (config.familyContextApi
      ? new FamilyConversationContextClient(config.familyContextApi)
      : undefined);
  const familyCareSettingsClient = options.familyCareSettingsClient
    ?? (config.familyCareSettingsApi
      ? new FamilyCareSettingsClient(config.familyCareSettingsApi)
      : undefined);
  const seniorEngagementClient = options.seniorEngagementClient
    ?? (config.observationHandoff
      ? new SeniorEngagementClient({
          apiUrl: config.observationHandoff.apiUrl,
          apiToken: config.observationHandoff.ingestKey,
        })
      : undefined);

  let ownedStore: AnalysisStore | undefined;
  let ownedStoreCipher: SensitiveDataCipher | undefined;
  let apiStore = options.analysisStore;
  if ((config.familyApiToken || config.googleClientIds.length > 0 || config.testControl || config.identitySyncToken || config.outboundCalling) && !apiStore) {
    const databasePath = resolve(process.cwd(), config.databasePath);
    await mkdir(dirname(databasePath), { recursive: true });
    const cipher = new SensitiveDataCipher(config.storageSecurity);
    ownedStoreCipher = cipher;
    try {
      apiStore = new AnalysisStore(databasePath, { cipher });
      ownedStore = apiStore;
    } catch (error) {
      cipher.destroy();
      throw error;
    }
  }

  await app.register(formbody);
  await app.register(websocket, { options: { maxPayload: 1_000_000 } });
  await registerTwilioVoiceWebhook(app, {
    config,
    sessions,
    ...(apiStore ? { subjectResolver: apiStore } : {}),
  });
  if (config.outboundCalling && apiStore) {
    const outbound = new OutboundCallService({
      store: apiStore, sessions,
      twilio: options.twilioCallsApi ?? new ProductionTwilioCallsApi(config.outboundCalling.accountSid, config.twilioAuthToken),
      config: { enabled: true, publicBaseUrl: config.publicBaseUrl, fromNumber: config.outboundCalling.fromNumber, maxConcurrent: config.outboundCalling.maxConcurrent, maxAttempts: config.outboundCalling.maxAttempts, timezone: config.outboundCalling.timezone, allowedStartHour: config.outboundCalling.allowedStartHour, allowedEndHour: config.outboundCalling.allowedEndHour },
    });
    await registerInternalOutboundCallTrigger(app, { token: config.outboundCalling.triggerToken, service: outbound });
    await registerOutboundStatusWebhook(app, { config, store: apiStore });
  }

  if (config.familyApiToken && apiStore) {
    await registerFamilyApi(app, { store: apiStore, apiToken: config.familyApiToken });
  }
  if (config.googleClientIds.length > 0 && apiStore) {
    await registerGoogleFamilyApi(app, {
      store: apiStore,
      verifier: options.googleIdentityVerifier
        ?? new GoogleIdTokenVerifier(config.googleClientIds),
    });
  }
  if (config.testControl && apiStore) {
    await registerTestControlApi(app, {
      store: apiStore,
      apiToken: config.testControl.apiToken,
    });
  }
  if (config.identitySyncToken && apiStore) {
    await registerIdentitySyncApi(app, {
      store: apiStore,
      apiToken: config.identitySyncToken,
    });
  }
  if (ownedStore) {
    app.addHook("onClose", async () => {
      ownedStore?.close();
      ownedStoreCipher?.destroy();
    });
  }

  app.get("/health", async () => ({ status: "ok" }));
  app.get("/browser", async (_request, reply) => reply.type("text/html; charset=utf-8").header("content-security-policy", "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' ws: wss:; media-src 'self'").send(createBrowserVoicePage()));
  app.get("/v1/trends", async (request, reply) => {
    if (!apiStore) return reply.code(503).send({ error: "unavailable" });
    const parsed = z.object({ period: z.enum(["7d", "30d"]).default("7d") }).safeParse(request.query); if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    apiStore.generatePublicTrends(new Date(), 10); return { data: apiStore.listPublicTrends(parsed.data.period) };
  });
  app.get("/v1/browser/realtime", { websocket: true, preValidation: async (request, reply) => {
    const valid = validateDeviceAuthorization({ expectedToken: config.deviceAuthToken, authorization: request.headers.authorization, websocketProtocol: request.headers["sec-websocket-protocol"] });
    if (!valid) return reply.code(401).send("Unauthorized");
  } }, (socket) => {
    const provider = providerFactory({ familyContext: [], followUpTopics: [], callSequenceNumber: 1 });
    const bridge = new BrowserRealtimeBridge(socket, provider, config.maxCallDurationMs);
    socket.on("message", (data) => bridge.handle(data.toString())); socket.on("close", () => bridge.close()); socket.on("error", () => bridge.close(1011));
    void bridge.connect();
  });
  app.get(
    DEVICE_MEDIA_STREAM_PATH,
    {
      websocket: true,
      preValidation: async (request, reply) => {
        const valid = validateDeviceAuthorization({
          expectedToken: config.deviceAuthToken,
          authorization: request.headers.authorization,
          websocketProtocol: request.headers["sec-websocket-protocol"],
        });
        if (!valid) {
          logger.error("device_stream_rejected", { reason: "invalid_token" });
          return reply.code(401).type("text/plain").send("Unauthorized");
        }
      },
    },
    (socket) => {
      const provider = options.deviceProviderFactory?.()
        ?? new OpenAiRealtimeProvider({
          apiKey: config.openAiApiKey,
          model: config.openAiRealtimeModel,
          voice: config.openAiRealtimeVoice,
          preset: conversationPreset,
          memory: config.mockMemory,
          familyContext: [],
          followUpTopics: [],
          callSequenceNumber: 1,
          debugRealtimeEventLogs: config.debugRealtimeEventLogs,
          debugServerVad: false,
          debugSimplePrompt: config.debugSimplePrompt,
          audioFormat: "pcm24",
          manualTurnDetection: true,
        });
      const bridge = new DeviceOpenAiBridge(socket, provider, logger);
      socket.on("message", (data, isBinary) =>
        bridge.handleMessage(data, isBinary)
      );
      socket.on("close", () => bridge.close());
      socket.on("error", () => bridge.close());
      void bridge.connect();
    },
  );
  app.get(
    TWILIO_MEDIA_STREAM_PATH,
    {
      websocket: true,
      preValidation: async (request, reply) => {
        const signatureHeader = request.headers["x-twilio-signature"];
        const signature =
          typeof signatureHeader === "string" ? signatureHeader : undefined;
        const valid = validateTwilioSignature({
          authToken: config.twilioAuthToken,
          signature,
          url: createTwilioMediaStreamUrl(config.publicBaseUrl),
          parameters: {},
        });
        if (!valid) {
          logger.error("media_stream_rejected", { reason: "invalid_signature" });
          return reply.code(401).type("text/plain").send("Unauthorized");
        }
      },
    },
    (socket) => {
      const bridge = new TwilioOpenAiBridge({
        socket,
        sessions,
        providerFactory,
        ...(familyContextClient ? { familyContextClient } : {}),
        ...(familyCareSettingsClient ? { familyCareSettingsClient } : {}),
        ...(seniorEngagementClient ? { seniorEngagementClient } : {}),
        ...(options.followUpContextReader
          ? { followUpContextReader: options.followUpContextReader }
          : {}),
        logger,
        conversationPresetName: conversationPreset.name,
        debugRealtimeEventLogs: config.debugRealtimeEventLogs,
        debugDisableBargeIn: config.debugDisableBargeIn,
        debugSimplePrompt: config.debugSimplePrompt,
        closingCueMs: conversationPreset.closingCueMs,
        maxCallDurationMs: config.maxCallDurationMs,
        onCompleted: options.onCallCompleted ?? (() => undefined),
        ...(systemErrorAudioBase64 ? { systemErrorAudioBase64 } : {}),
        onTranscriptReady: (event) => {
          if (evaluationArtifactWriter !== undefined) {
            try {
              evaluationArtifactWriter.write(event);
              logger.info("evaluation_artifact_written", {
                callSessionId: event.data.call_session_id,
                preset: event.data.preset,
              });
            } catch {
              logger.error("evaluation_artifact_failed", {
                callSessionId: event.data.call_session_id,
                preset: event.data.preset,
              });
            }
          }
          options.onTranscriptReady?.(event);
        },
        onUxMetrics: (event) => {
          if (evaluationArtifactWriter !== undefined) {
            try {
              evaluationArtifactWriter.write(event);
              logger.info("evaluation_artifact_written", {
                callSessionId: event.data.call_session_id,
                preset: event.data.preset,
              });
            } catch {
              logger.error("evaluation_artifact_failed", {
                callSessionId: event.data.call_session_id,
                preset: event.data.preset,
              });
            }
          }
          options.onConversationUxMetrics?.(event);
        },
      });
      socket.on("message", (data) => {
        void bridge.handleMessage(data.toString());
      });
      socket.on("close", () => bridge.handleSocketClosed());
      socket.on("error", () => bridge.handleSocketClosed());
    },
  );

  return app;
}
