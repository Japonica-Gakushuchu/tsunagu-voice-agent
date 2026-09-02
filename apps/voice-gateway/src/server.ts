import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { CallCompletedV1 } from "../../../packages/contracts/src/call-completed-v1.js";
import { AnalysisStore } from "./analysis/analysis-store.js";
import { AnalysisJobRunner } from "./analysis/analysis-job-runner.js";
import type { StructuredTranscriptAnalyzer } from "./analysis/post-call-pipeline.js";
import { CallSessionRegistry } from "./call/session-registry.js";
import type { VoiceGatewayConfig } from "./config.js";
import { registerFamilyApi } from "./family/family-api.js";
import { createPhoneLookupHash } from "./identity/phone-identity.js";
import { TwilioOpenAiBridge, type CallTranscript } from "./media/twilio-openai-bridge.js";
import { ConsoleSafeLogger, type SafeLogger } from "./observability/safe-logger.js";
import { OpenAiRealtimeProvider } from "./providers/openai-realtime-provider.js";
import type { RealtimeProviderFactory } from "./providers/realtime-provider.js";
import { registerConfidentialErrorHandling } from "./security/confidential-error-handler.js";
import { validateTwilioSignature } from "./security/twilio-signature.js";
import {
  createTwilioMediaStreamUrl,
  TWILIO_MEDIA_STREAM_PATH,
} from "./twilio/media-stream-url.js";
import { registerTwilioVoiceWebhook } from "./twilio/voice-webhook.js";

export interface VoiceGatewayOptions {
  sessions?: CallSessionRegistry;
  providerFactory?: RealtimeProviderFactory;
  logger?: SafeLogger;
  onCallCompleted?(event: CallCompletedV1): void;
  onTranscriptReady?(transcript: CallTranscript): void;
  analysisStore?: AnalysisStore;
  identityResolver?: (phoneNumber: string) => { familyId: string; subjectId: string } | undefined;
  structuredAnalyzer?: StructuredTranscriptAnalyzer;
  onSystemFailure?(event: { callSessionId: string; reason: "realtime_provider_error" | "media_stream_disconnected" }): void;
}

export async function buildVoiceGateway(
  config: VoiceGatewayConfig,
  options: VoiceGatewayOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const sessions = options.sessions ?? new CallSessionRegistry();
  const logger = options.logger ?? new ConsoleSafeLogger();
  registerConfidentialErrorHandling(app, logger);
  const safeFallbackAudioBase64 = config.safeFallbackAudioPath
    ? (await readFile(resolve(process.cwd(), config.safeFallbackAudioPath))).toString("base64")
    : undefined;
  const emergencyGuidanceAudioBase64 = config.emergencyGuidanceAudioPath
    ? (await readFile(resolve(process.cwd(), config.emergencyGuidanceAudioPath))).toString("base64")
    : undefined;
  const systemErrorAudioBase64 = config.systemErrorAudioPath
    ? (await readFile(resolve(process.cwd(), config.systemErrorAudioPath))).toString("base64")
    : undefined;

  let ownedStore: AnalysisStore | undefined;
  let store = options.analysisStore;
  if (!store && (config.familyJwtSecret || config.familyJwtPublicKey || config.phoneIdentityHmacSecret || config.autoAnalyzeTranscripts)) {
    const databasePath = resolve(process.cwd(), config.databasePath);
    await mkdir(dirname(databasePath), { recursive: true });
    store = new AnalysisStore(databasePath, {
      ...(config.dataEncryptionKey ? { encryptionKey: config.dataEncryptionKey } : {}),
    });
    ownedStore = store;
  }
  const identitySecret = config.phoneIdentityHmacSecret;
  const identityResolver = options.identityResolver ?? (
    identitySecret && store
      ? (phoneNumber: string) => store?.resolveInboundIdentity(
        "twilio", createPhoneLookupHash(phoneNumber, identitySecret),
      )
      : undefined
  );
  const providerFactory = options.providerFactory ?? ((context?: { familyId?: string; subjectId?: string }) => {
    const conversationContext = context?.familyId && context.subjectId && store
      ? store.buildNextCallContext(context.familyId, context.subjectId, 5)
      : undefined;
    return new OpenAiRealtimeProvider({
      apiKey: config.openAiApiKey, model: config.openAiRealtimeModel,
      voice: config.openAiRealtimeVoice, transcriptionModel: config.openAiTranscriptionModel,
      ...(conversationContext ? { conversationContext } : {}),
    });
  });
  if (config.autoAnalyzeTranscripts && (!store || !identityResolver)) {
    throw new Error("automatic transcript analysis requires a database and phone identity mapping");
  }
  const jobRunner = config.autoAnalyzeTranscripts && store
    ? new AnalysisJobRunner({
      store, apiKey: config.openAiApiKey, model: config.openAiAnalysisModel,
      ...(options.structuredAnalyzer ? { analyzer: options.structuredAnalyzer } : {}),
    })
    : undefined;
  jobRunner?.start();
  const transcriptHandler = (transcript: CallTranscript): void => {
    options.onTranscriptReady?.(transcript);
    if (!config.autoAnalyzeTranscripts || !store) return;
    if (!transcript.familyId || !transcript.subjectId) {
      logger.error("call_analysis_failed", { callSessionId: transcript.callSessionId });
      return;
    }
    store.enqueueAnalysisJob({
      callId: transcript.callSessionId, familyId: transcript.familyId,
      subjectId: transcript.subjectId, transcript: transcript.text,
    });
    void jobRunner?.runOnce();
  };

  await app.register(formbody);
  await app.register(websocket, { options: { maxPayload: 1_000_000 } });
  await registerTwilioVoiceWebhook(app, {
    config, sessions,
    ...(identityResolver ? { identityResolver } : {}),
  });

  if ((config.familyJwtPublicKey || config.familyJwtSecret) && store) {
    await registerFamilyApi(app, {
      store,
      jwt: {
        issuer: config.familyJwtIssuer,
        audience: config.familyJwtAudience,
        ...(config.familyJwtPublicKey
          ? { publicKey: config.familyJwtPublicKey }
          : { secret: config.familyJwtSecret! }),
      },
    });
  }
  app.addHook("onClose", async () => {
    await jobRunner?.stop();
    ownedStore?.close();
  });

  app.get("/health", async () => ({ status: "ok" }));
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
        logger,
        maxCallDurationMs: config.maxCallDurationMs,
        onCompleted: options.onCallCompleted ?? (() => undefined),
        onTranscriptReady: transcriptHandler,
        ...(safeFallbackAudioBase64 ? { safeFallbackAudioBase64 } : {}),
        ...(emergencyGuidanceAudioBase64 ? { emergencyGuidanceAudioBase64 } : {}),
        ...(systemErrorAudioBase64 ? { systemErrorAudioBase64 } : {}),
        ...(options.onSystemFailure ? { onSystemFailure: options.onSystemFailure } : {}),
        ...(store ? { onSafetyAlert: (alert: { callSessionId: string; familyId?: string; subjectId?: string; flag: { category: string; evidence_text: string } }) => {
          if (!alert.familyId || !alert.subjectId) return;
          store?.recordHumanReviewCase({
            callId: alert.callSessionId, familyId: alert.familyId, subjectId: alert.subjectId,
            category: alert.flag.category, evidence: alert.flag.evidence_text,
          });
        } } : {}),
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
