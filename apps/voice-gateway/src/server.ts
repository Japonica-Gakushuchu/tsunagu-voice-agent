import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdir } from "node:fs/promises";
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
import { BrowserRealtimeBridge } from "./browser/browser-realtime-bridge.js";
import { OpenAiRealtimeProvider } from "./providers/openai-realtime-provider.js";
import type { RealtimeProviderFactory } from "./providers/realtime-provider.js";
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
}

export async function buildVoiceGateway(
  config: VoiceGatewayConfig,
  options: VoiceGatewayOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const sessions = options.sessions ?? new CallSessionRegistry();
  const logger = options.logger ?? new ConsoleSafeLogger();
  const providerFactory =
    options.providerFactory ??
    (() =>
      new OpenAiRealtimeProvider({
        apiKey: config.openAiApiKey,
        model: config.openAiRealtimeModel,
        voice: config.openAiRealtimeVoice,
        transcriptionModel: config.openAiTranscriptionModel,
      }));

  let ownedStore: AnalysisStore | undefined;
  let store = options.analysisStore;
  if (!store && (config.familyJwtSecret || config.phoneIdentityHmacSecret || config.autoAnalyzeTranscripts)) {
    const databasePath = resolve(process.cwd(), config.databasePath);
    await mkdir(dirname(databasePath), { recursive: true });
    store = new AnalysisStore(databasePath);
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

  app.get("/browser", async (_, reply) => {
    const html = [
      "<!doctype html>",
      "<html lang=\"ja\">",
      "  <head>",
      "    <meta charset=\"utf-8\" />",
      "    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />",
      "    <title>MIMORIA Browser Test</title>",
      "    <style>",
      "      :root { color-scheme: light; }",
      "      * { box-sizing: border-box; }",
      "      body { font-family: sans-serif; margin: 0; background: #f4f6fb; color: #1d2433; }",
      "      .panel { max-width: 760px; margin: 32px auto; background: #ffffff; border-radius: 18px; padding: 24px 24px 18px; box-shadow: 0 10px 24px rgba(22, 34, 71, 0.08); }",
      "      h1 { margin: 0 0 8px; font-size: 1.8rem; }",
      "      p { margin: 0; color: #485467; line-height: 1.5; }",
      "      .row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-top: 18px; }",
      "      button { padding: 12px 18px; border: none; border-radius: 999px; background: #2b5ce7; color: white; font-size: 16px; cursor: pointer; transition: opacity 0.2s ease; }",
      "      button.secondary { background: #64748b; }",
      "      button:disabled { opacity: 0.55; cursor: not-allowed; }",
      "      .status-row { margin-top: 18px; display: flex; align-items: center; gap: 10px; font-weight: 700; }",
      "      .status-pill { display: inline-flex; align-items: center; padding: 6px 12px; border-radius: 999px; font-size: 0.85rem; background: #e8edf9; color: #1d2433; }",
      "      .status-pill.error { background: #fde7e7; color: #a23131; }",
      "      .status-pill.connected { background: #e5f7ee; color: #166534; }",
      "      .status-pill.ended { background: #eef2f7; color: #44506b; }",
      "      #error { margin-top: 10px; min-height: 22px; color: #b42318; font-weight: 600; }",
      "      #transcript { margin-top: 18px; background: #f8f9fd; border-radius: 12px; padding: 14px 16px; max-height: 360px; overflow-y: auto; border: 1px solid #e3e8f0; }",
      "      .turn { display: flex; gap: 8px; margin: 8px 0; line-height: 1.5; }",
      "      .turn .label { min-width: 72px; font-weight: 700; }",
      "      .turn.user .label { color: #1d4ed8; }",
      "      .turn.assistant .label { color: #0f766e; }",
      "      .turn.system .label { color: #475569; }",
      "      .turn .text { flex: 1; white-space: pre-wrap; word-break: break-word; }",
      "      .turn .text.loading { color: #64748b; font-style: italic; }",
      "    </style>",
      "  </head>",
      "  <body>",
      "    <div class=\"panel\">",
      "      <h1>MIMORIA ブラウザ音声検証</h1>",
      "      <p>マイク許可後に音声で話しかけてください。連続発話や環境音で接続が落ちないように、入力の状態を確認しながら検証できます。</p>",
      "      <div class=\"row\">",
      "        <button id=\"startButton\">会話をはじめる</button>",
      "        <button id=\"endButton\" class=\"secondary\" disabled>会話を終了</button>",
      "      </div>",
      "      <div class=\"status-row\">",
      "        <span class=\"status-pill ended\" id=\"statusPill\">未接続</span>",
      "        <span id=\"statusText\">未接続</span>",
      "      </div>",
      "      <div id=\"error\"></div>",
      "      <div id=\"transcript\" aria-live=\"polite\"></div>",
      "    </div>",
      "",
      "    <script type=\"module\">",
      "      const startButton = document.getElementById(\"startButton\");",
      "      const endButton = document.getElementById(\"endButton\");",
      "      const statusText = document.getElementById(\"statusText\");",
      "      const statusPill = document.getElementById(\"statusPill\");",
      "      const errorBox = document.getElementById(\"error\");",
      "      const transcriptBox = document.getElementById(\"transcript\");",
      "      const socketUrl = (location.protocol === \"https:\" ? \"wss\" : \"ws\") + \"://\" + location.host + \"/v1/browser/realtime\";",
      "",
      "      let socket = null;",
      "      let mediaStream = null;",
      "      let audioContext = null;",
      "      let scriptNode = null;",
      "      let sourceNode = null;",
      "      let silentMonitorNode = null;",
      "      let isConnected = false;",
      "      let isAssistantSpeaking = false;",
      "      let audioQueue = [];",
      "      let currentOutputSource = null;",
      "      let activeAssistantTranscriptTextNode = null;",
      "      let pendingUserTranscriptTextNodes = [];",
      "      let listeningUserTranscriptTextNode = null;",
      "      let assistantResponseFinished = false;",
      "      let assistantProducedAudio = false;",
      "      let micDebugStats = { seen: 0, dropped: 0, sent: 0 };",
      "",
      "      function setStatus(message, state = \"ended\") {",
      "        statusText.textContent = message;",
      "        statusPill.textContent = message;",
      "        statusPill.className = \"status-pill \" + (state === \"connected\" ? \"connected\" : state === \"error\" ? \"error\" : \"ended\");",
      "      }",
      "",
      "      function setError(message) {",
      "        errorBox.textContent = message || \"\";",
      "      }",
      "",
      "      function shouldAutoScroll() {",
      "        const threshold = 80;",
      "        const distanceFromBottom = transcriptBox.scrollHeight - transcriptBox.scrollTop - transcriptBox.clientHeight;",
      "        return distanceFromBottom <= threshold;",
      "      }",
      "",
      "      function logTranscript(label, text) {",
      "        const row = document.createElement(\"div\");",
      "        row.className = \"turn \" + (label === \"ユーザー\" ? \"user\" : label === \"MIMORIA\" ? \"assistant\" : \"system\");",
      "        const labelNode = document.createElement(\"span\");",
      "        labelNode.className = \"label\";",
      "        labelNode.textContent = label + \"\";",
      "        const textNode = document.createElement(\"span\");",
      "        textNode.className = \"text\";",
      "        textNode.textContent = text;",
      "        row.append(labelNode, textNode);",
      "        transcriptBox.appendChild(row);",
      "        if (shouldAutoScroll()) {",
      "          transcriptBox.scrollTop = transcriptBox.scrollHeight;",
      "        }",
      "        return textNode;",
      "      }",
      "",
      "      function showUserListeningState() {",
      "        if (listeningUserTranscriptTextNode || pendingUserTranscriptTextNodes.length > 0) return;",
      "        listeningUserTranscriptTextNode = logTranscript(\"ユーザー\", \"🎙️ お話を聞いています…\");",
      "        listeningUserTranscriptTextNode.classList.add(\"loading\");",
      "      }",
      "",
      "      function showUserListeningStateWhenPlaybackEnds() {",
      "        if (assistantResponseFinished && assistantProducedAudio && !currentOutputSource && audioQueue.length === 0) {",
      "          showUserListeningState();",
      "        }",
      "      }",
      "",
      "      function emitMicDebugSnapshot() {",
      "        if (micDebugStats.seen === 0) return;",
      "        console.info(JSON.stringify({",
      "          event: \"browser_mic_debug\",",
      "          seen: micDebugStats.seen,",
      "          dropped: micDebugStats.dropped,",
      "          sent: micDebugStats.sent,",
      "          readyState: socket ? socket.readyState : null,",
      "        }));",
      "      }",
      "",
      "      function ensureAudioContext() {",
      "        if (!audioContext) {",
      "          audioContext = new AudioContext({ sampleRate: 24000 });",
      "        }",
      "        if (audioContext.state === \"suspended\") {",
      "          void audioContext.resume();",
      "        }",
      "      }",
      "",
      "      function base64FromInt16Array(values) {",
      "        let binary = \"\";",
      "        const bytes = new Uint8Array(values.buffer);",
      "        for (let i = 0; i < bytes.length; i += 1) {",
      "          binary += String.fromCharCode(bytes[i]);",
      "        }",
      "        return btoa(binary);",
      "      }",
      "",
      "      function getAudioMetrics(channel) {",
      "        if (!channel || channel.length === 0) {",
      "          return { rms: 0, peak: 0 };",
      "        }",
      "        let sum = 0;",
      "        let peak = 0;",
      "        for (let i = 0; i < channel.length; i += 1) {",
      "          const magnitude = Math.abs(channel[i]);",
      "          peak = Math.max(peak, magnitude);",
      "          sum += channel[i] * channel[i];",
      "        }",
      "        return { rms: Math.sqrt(sum / channel.length), peak };",
      "      }",
      "",
      "      function shouldTransmitAudioChunk(channel) {",
      "        if (!channel || channel.length === 0) return false;",
      "        return true;",
      "      }",
      "",
      "      function int16ArrayFromBase64(base64) {",
      "        const binary = atob(base64);",
      "        const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));",
      "        return new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));",
      "      }",
      "",
      "      function playNextOutputAudio() {",
      "        if (currentOutputSource || audioQueue.length === 0) return;",
      "        const pcm16 = audioQueue.shift();",
      "        const audioBuffer = new AudioBuffer({ length: pcm16.length, sampleRate: 24000, numberOfChannels: 1 });",
      "        const samples = new Float32Array(pcm16.length);",
      "        for (let i = 0; i < pcm16.length; i += 1) { samples[i] = pcm16[i] / 0x8000; }",
      "        audioBuffer.copyToChannel(samples, 0);",
      "        const source = audioContext.createBufferSource();",
      "        currentOutputSource = source;",
      "        isAssistantSpeaking = true;",
      "        source.buffer = audioBuffer;",
      "        source.connect(audioContext.destination);",
      "        source.onended = () => {",
      "          if (currentOutputSource !== source) return;",
      "          currentOutputSource = null;",
      "          console.info(JSON.stringify({ event: \"audio_playback_end\", queuedChunks: audioQueue.length }));",
      "          if (audioQueue.length === 0) isAssistantSpeaking = false;",
      "          playNextOutputAudio();",
      "          showUserListeningStateWhenPlaybackEnds();",
      "        };",
      "        console.info(JSON.stringify({ event: \"audio_playback_start\", samples: pcm16.length, queuedChunks: audioQueue.length }));",
      "        source.start();",
      "      }",
      "",
      "      function stopOutputAudio() {",
      "        audioQueue = [];",
      "        if (currentOutputSource) {",
      "          currentOutputSource.onended = null;",
      "          currentOutputSource.stop();",
      "          currentOutputSource = null;",
      "        }",
      "        isAssistantSpeaking = false;",
      "        assistantResponseFinished = false;",
      "        assistantProducedAudio = false;",
      "      }",
      "",
      "      function connectSocket() {",
      "        if (socket && socket.readyState === WebSocket.OPEN) {",
      "          return;",
      "        }",
      "",
      "        socket = new WebSocket(socketUrl);",
      "        socket.addEventListener(\"open\", () => {",
      "          isConnected = true;",
      "          setStatus(\"接続中\", \"connected\");",
      "          startButton.disabled = true;",
      "          endButton.disabled = false;",
      "          setError(\"\");",
      "          socket.send(JSON.stringify({ type: \"ready\" }));",
      "        });",
      "",
      "        socket.addEventListener(\"message\", (event) => {",
      "          const message = JSON.parse(event.data);",
      "          if (message.type === \"status\") {",
      "            isConnected = message.state === \"connected\";",
      "            setStatus(message.state === \"connected\" ? \"接続中\" : message.state === \"ended\" ? \"終了しました\" : message.state, message.state === \"connected\" ? \"connected\" : \"ended\");",
      "            return;",
      "          }",
      "          if (message.type === \"error\") {",
      "            setError(message.message || \"接続エラーが発生しました\");",
      "            setStatus(\"エラー\", \"error\");",
      "            return;",
      "          }",
      "          if (message.type === \"user_speech_started\") {",
      "            if (listeningUserTranscriptTextNode) {",
      "              const pendingUserTranscriptTextNode = listeningUserTranscriptTextNode;",
      "              listeningUserTranscriptTextNode = null;",
      "              pendingUserTranscriptTextNode.textContent = \"🎙️ 発言を読み取り中…\";",
      "              pendingUserTranscriptTextNode.classList.add(\"loading\");",
      "              pendingUserTranscriptTextNodes.push(pendingUserTranscriptTextNode);",
      "              return;",
      "            }",
      "            const pendingUserTranscriptTextNode = logTranscript(\"ユーザー\", \"🎙️ 発言を読み取り中…\");",
      "            pendingUserTranscriptTextNode.classList.add(\"loading\");",
      "            pendingUserTranscriptTextNodes.push(pendingUserTranscriptTextNode);",
      "            return;",
      "          }",
      "          if (message.type === \"user_transcript_unavailable\") {",
      "            const pendingUserTranscriptTextNode = pendingUserTranscriptTextNodes.shift();",
      "            pendingUserTranscriptTextNode?.parentElement?.remove();",
      "            return;",
      "          }",
      "          if (message.type === \"assistant_response_finished\") {",
      "            assistantResponseFinished = true;",
      "            showUserListeningStateWhenPlaybackEnds();",
      "            return;",
      "          }",
      "          if (message.type === \"assistant_transcript_delta\") {",
      "            if (!message.text) return;",
      "            if (!activeAssistantTranscriptTextNode) {",
      "              activeAssistantTranscriptTextNode = logTranscript(\"MIMORIA\", \"\");",
      "            }",
      "            activeAssistantTranscriptTextNode.textContent += message.text;",
      "            if (shouldAutoScroll()) {",
      "              transcriptBox.scrollTop = transcriptBox.scrollHeight;",
      "            }",
      "            return;",
      "          }",
      "          if (message.type === \"transcript_turn\") {",
      "            if (message.speaker === \"user\") {",
      "              setError(\"\");",
      "            }",
      "            if (message.speaker === \"user\" && pendingUserTranscriptTextNodes.length > 0) {",
      "              const pendingUserTranscriptTextNode = pendingUserTranscriptTextNodes.shift();",
      "              pendingUserTranscriptTextNode.textContent = message.text;",
      "              pendingUserTranscriptTextNode.classList.remove(\"loading\");",
      "              if (shouldAutoScroll()) {",
      "                transcriptBox.scrollTop = transcriptBox.scrollHeight;",
      "              }",
      "              return;",
      "            }",
      "            if (message.speaker === \"assistant\" && activeAssistantTranscriptTextNode) {",
      "              activeAssistantTranscriptTextNode.textContent = message.text;",
      "              activeAssistantTranscriptTextNode = null;",
      "              if (shouldAutoScroll()) {",
      "                transcriptBox.scrollTop = transcriptBox.scrollHeight;",
      "              }",
      "              return;",
      "            }",
      "            logTranscript(message.speaker === \"user\" ? \"ユーザー\" : \"MIMORIA\", message.text);",
      "            return;",
      "          }",
      "          if (message.type === \"output_audio\") {",
      "            if (audioContext.state === \"suspended\") {",
      "              void audioContext.resume();",
      "            }",
      "            console.info(JSON.stringify({ event: \"browser_output_audio_received\", bytes: String(message.audio || \"\").length }));",
      "            assistantResponseFinished = false;",
      "            assistantProducedAudio = true;",
      "            const pcm16 = int16ArrayFromBase64(message.audio);",
      "            audioQueue.push(pcm16);",
      "            console.info(JSON.stringify({ event: \"audio_playback_enqueued\", queuedChunks: audioQueue.length }));",
      "            playNextOutputAudio();",
      "            return;",
      "          }",
      "        });",
      "",
      "        socket.addEventListener(\"close\", () => {",
      "          isConnected = false;",
      "          stopOutputAudio();",
      "          startButton.disabled = false;",
      "          endButton.disabled = true;",
      "          setStatus(\"接続終了\", \"ended\");",
      "          if (mediaStream) {",
      "            mediaStream.getTracks().forEach((track) => track.stop());",
      "            mediaStream = null;",
      "          }",
      "          if (scriptNode) {",
      "            scriptNode.disconnect();",
      "            scriptNode = null;",
      "          }",
      "          if (silentMonitorNode) {",
      "            silentMonitorNode.disconnect();",
      "            silentMonitorNode = null;",
      "          }",
      "          if (sourceNode) {",
      "            sourceNode.disconnect();",
      "            sourceNode = null;",
      "          }",
      "        });",
      "",
      "        socket.addEventListener(\"error\", () => {",
      "          setError(\"WebSocket接続に失敗しました\");",
      "          setStatus(\"エラー\", \"error\");",
      "        });",
      "      }",
      "",
      "      async function startConversation() {",
      "        try {",
      "          ensureAudioContext();",
      "          mediaStream = await navigator.mediaDevices.getUserMedia({",
      "            audio: {",
      "              echoCancellation: true,",
      "              noiseSuppression: true,",
      "              autoGainControl: true,",
      "              channelCount: 1,",
      "              sampleRate: 24000,",
      "            },",
      "          });",
      "          connectSocket();",
      "          const source = audioContext.createMediaStreamSource(mediaStream);",
      "          sourceNode = source;",
      "          scriptNode = audioContext.createScriptProcessor(4096, 1, 1);",
      "          silentMonitorNode = audioContext.createGain();",
      "          silentMonitorNode.gain.value = 0;",
      "          scriptNode.onaudioprocess = (event) => {",
      "            if (!socket || socket.readyState !== WebSocket.OPEN || !isConnected || isAssistantSpeaking) return;",
      "            const channel = event.inputBuffer.getChannelData(0);",
      "            const metrics = getAudioMetrics(channel);",
      "            micDebugStats.seen += 1;",
      "            if (!shouldTransmitAudioChunk(channel)) {",
      "              micDebugStats.dropped += 1;",
      "              return;",
      "            }",
      "            micDebugStats.sent += 1;",
      "            const pcm16 = new Int16Array(channel.length);",
      "            for (let i = 0; i < channel.length; i += 1) {",
      "              const clamped = Math.max(-1, Math.min(1, channel[i]));",
      "              pcm16[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;",
      "            }",
      "            const payload = base64FromInt16Array(pcm16);",
      "            console.info(JSON.stringify({ event: \"browser_audio_forwarded\", chunkCount: micDebugStats.sent, readyState: socket.readyState, rms: Number(metrics.rms.toFixed(6)), peak: Number(metrics.peak.toFixed(6)), payloadBytes: payload.length }));",
      "            socket.send(JSON.stringify({ type: \"audio\", audio: payload }));",
      "            if (micDebugStats.seen % 60 === 0) { emitMicDebugSnapshot(); }",
      "          };",
      "          sourceNode.connect(scriptNode);",
      "          scriptNode.connect(silentMonitorNode);",
      "          silentMonitorNode.connect(audioContext.destination);",
      "          setStatus(\"マイクを待機中\", \"connected\");",
      "        } catch (error) {",
      "          console.error(error);",
      "          setError(\"マイクの許可が必要です\");",
      "          setStatus(\"エラー\", \"error\");",
      "        }",
      "      }",
      "",
      "      function endConversation() {",
      "        stopOutputAudio();",
      "        if (socket && socket.readyState === WebSocket.OPEN) {",
      "          socket.send(JSON.stringify({ type: \"end\" }));",
      "        }",
      "        if (mediaStream) {",
      "          mediaStream.getTracks().forEach((track) => track.stop());",
      "          mediaStream = null;",
      "        }",
      "        if (scriptNode) {",
      "          scriptNode.disconnect();",
      "          scriptNode = null;",
      "        }",
      "        if (silentMonitorNode) {",
      "          silentMonitorNode.disconnect();",
      "          silentMonitorNode = null;",
      "        }",
      "        if (sourceNode) {",
      "          sourceNode.disconnect();",
      "          sourceNode = null;",
      "        }",
      "        setStatus(\"終了処理中\", \"ended\");",
      "      }",
      "",
      "      startButton.addEventListener(\"click\", startConversation);",
      "      endButton.addEventListener(\"click\", endConversation);",
      "    </script>",
      "  </body>",
      "</html>",
    ].join("\n");
    return reply.type("text/html").send(html);
  });

  app.get("/v1/browser/realtime", { websocket: true }, (socket) => {
    const bridge = new BrowserRealtimeBridge({
      socket,
      providerFactory: () => new OpenAiRealtimeProvider({
        apiKey: config.openAiApiKey,
        model: config.openAiRealtimeModel,
        voice: config.openAiRealtimeVoice,
        transcriptionModel: config.openAiTranscriptionModel,
        inputAudioFormat: "pcm16",
        outputAudioFormat: "pcm16",
      }),
      maxSessionDurationMs: config.maxCallDurationMs,
      onSessionEnded: () => undefined,
    });
    socket.on("message", (data) => {
      void bridge.handleMessage(data.toString());
    });
    socket.on("close", (code, reason) => {
      console.info(JSON.stringify({
        event: "browser_websocket_close",
        code,
        reason: reason.toString(),
      }));
      bridge.handleSocketClosed();
    });
    socket.on("error", (error) => {
      console.error(JSON.stringify({ event: "browser_websocket_error", message: error.message }));
      bridge.handleSocketClosed();
    });
    void bridge.connect();
  });

  await registerTwilioVoiceWebhook(app, {
    config, sessions,
    ...(identityResolver ? { identityResolver } : {}),
  });

  if (config.familyJwtSecret && store) {
    await registerFamilyApi(app, {
      store,
      jwt: {
        secret: config.familyJwtSecret,
        issuer: config.familyJwtIssuer,
        audience: config.familyJwtAudience,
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
