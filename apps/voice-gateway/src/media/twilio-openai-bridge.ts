import type { CallCompletedV1 } from "../../../../packages/contracts/src/call-completed-v1.js";
import { createCallCompletedV1 } from "../../../../packages/contracts/src/call-completed-v1.js";
import type { CallSession } from "../call/session-registry.js";
import type { CallSessionRegistry } from "../call/session-registry.js";
import type { SafeLogger } from "../observability/safe-logger.js";
import { evaluateAssistantOutputSafety } from "../safety/assistant-output-gate.js";
import { evaluateStructuredSafety, type StructuredSafetyFlag } from "../safety/user-emergency-detector.js";
import type {
  RealtimeProviderEvent,
  RealtimeProviderFactory,
  RealtimeProviderSession,
} from "../providers/realtime-provider.js";
import {
  createTwilioClearMessage,
  createTwilioMarkMessage,
  createTwilioMediaMessage,
  parseTwilioMediaStreamMessage,
} from "../twilio/media-messages.js";

export interface MediaSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface TwilioOpenAiBridgeDependencies {
  socket: MediaSocket;
  sessions: CallSessionRegistry;
  providerFactory: RealtimeProviderFactory;
  logger: SafeLogger;
  maxCallDurationMs: number;
  onCompleted(event: CallCompletedV1): void;
  onTranscriptReady?(transcript: CallTranscript): void;
  safeFallbackAudioBase64?: string;
  emergencyGuidanceAudioBase64?: string;
  systemErrorAudioBase64?: string;
  onSafetyAlert?(input: { callSessionId: string; familyId?: string; subjectId?: string; flag: StructuredSafetyFlag }): void;
  onSystemFailure?(event: { callSessionId: string; reason: "realtime_provider_error" | "media_stream_disconnected" }): void;
}

export interface CallTranscript {
  callSessionId: string;
  familyId?: string;
  subjectId?: string;
  turns: Array<{ speaker: "user" | "assistant"; text: string }>;
  text: string;
}

export class TwilioOpenAiBridge {
  readonly #dependencies: TwilioOpenAiBridgeDependencies;
  #session: CallSession | undefined;
  #provider: RealtimeProviderSession | undefined;
  #unsubscribeProvider: (() => void) | undefined;
  #streamSid: string | undefined;
  #markSequence = 0;
  readonly #pendingMarks = new Set<string>();
  #responseInProgress = false;
  readonly #pendingOutputAudio: string[] = [];
  #pendingAssistantTranscript = "";
  readonly #reportedSafetyCategories = new Set<StructuredSafetyFlag["category"]>();
  #providerReady = false;
  readonly #pendingInputAudio: string[] = [];
  #maximumDurationTimer: NodeJS.Timeout | undefined;
  #finished = false;
  readonly #transcriptTurns: CallTranscript["turns"] = [];

  constructor(dependencies: TwilioOpenAiBridgeDependencies) {
    this.#dependencies = dependencies;
  }

  async handleMessage(rawMessage: string): Promise<void> {
    if (this.#finished) return;
    const message = parseTwilioMediaStreamMessage(rawMessage);
    if (message === undefined) {
      this.#dependencies.logger.error("media_stream_rejected", {
        reason: "invalid_media_event",
      });
      this.#dependencies.socket.close(1008, "invalid media event");
      return;
    }

    switch (message.event) {
      case "connected":
        return;
      case "mark":
        this.#pendingMarks.delete(message.mark.name);
        return;
      case "start":
        await this.#handleStart(
          message.start.customParameters.callSessionId,
          message.streamSid,
        );
        return;
      case "media":
        if (this.#providerReady) {
          this.#provider?.appendInputAudio(message.media.payload);
        } else if (this.#pendingInputAudio.length < 250) {
          this.#pendingInputAudio.push(message.media.payload);
        } else {
          this.#failCall("realtime_provider_error");
        }
        return;
      case "stop":
        this.#finish(
          this.#session?.stateMachine.state === "active" ? "completed" : "incomplete",
          "remote_hangup",
        );
    }
  }

  handleSocketClosed(): void {
    if (!this.#finished) {
      this.#notifySystemFailure("media_stream_disconnected");
      this.#finish("incomplete", "media_stream_disconnected");
    }
  }

  async #handleStart(
    callSessionId: string | undefined,
    streamSid: string,
  ): Promise<void> {
    if (callSessionId === undefined || this.#session !== undefined) {
      this.#rejectInvalidSession();
      return;
    }

    const session = this.#dependencies.sessions.claim(callSessionId);
    if (session === undefined) {
      this.#rejectInvalidSession();
      return;
    }
    this.#session = session;
    this.#streamSid = streamSid;
    session.stateMachine.transition("connect_stream");
    session.stateMachine.transition("connect_realtime");
    if (!this.#armMaximumDurationDeadline(session)) return;

    const provider = this.#dependencies.providerFactory({
      ...(session.familyId ? { familyId: session.familyId } : {}),
      ...(session.subjectId ? { subjectId: session.subjectId } : {}),
    });
    this.#provider = provider;
    this.#unsubscribeProvider = provider.onEvent((event) =>
      this.#handleProviderEvent(event),
    );

    try {
      await provider.connect();
      if (this.#finished) return;
      this.#providerReady = true;
      for (const payload of this.#pendingInputAudio) {
        provider.appendInputAudio(payload);
      }
      this.#pendingInputAudio.length = 0;
      session.stateMachine.transition("activate");
      this.#dependencies.logger.info("call_state_changed", {
        callSessionId: session.id,
        state: session.stateMachine.state,
      });
    } catch {
      if (this.#finished) return;
      this.#failCall("realtime_provider_error");
    }
  }

  #armMaximumDurationDeadline(session: CallSession): boolean {
    const deadlineAt =
      session.startedAt.getTime() + this.#dependencies.maxCallDurationMs;
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      this.#handleMaximumDuration(session);
      return false;
    }

    this.#maximumDurationTimer = setTimeout(
      () => this.#handleMaximumDuration(session),
      remainingMs,
    );
    return true;
  }

  #handleMaximumDuration(session: CallSession): void {
    if (this.#finished) return;
    session.stateMachine.transition("request_end");
    this.#dependencies.socket.close(1000, "maximum duration reached");
    this.#finish("completed", "maximum_duration_reached");
  }

  #handleProviderEvent(event: RealtimeProviderEvent): void {
    if (this.#finished) return;
    const streamSid = this.#streamSid;
    switch (event.type) {
      case "output_audio":
        if (streamSid !== undefined) {
          this.#responseInProgress = true;
          this.#pendingOutputAudio.push(event.payload);
          if (this.#pendingOutputAudio.reduce((total, chunk) => total + chunk.length, 0) > 4_000_000) {
            this.#dependencies.logger.error("assistant_output_blocked", {
              ...(this.#session ? { callSessionId: this.#session.id } : {}), reason: "output_too_large",
            });
            this.#failCall("realtime_provider_error");
          }
        }
        return;
      case "transcript_turn": {
        const text = event.text.trim();
        if (text && event.speaker === "assistant") {
          if (!this.#pendingAssistantTranscript) {
            this.#pendingAssistantTranscript = text;
          }
        } else if (text) {
          this.#transcriptTurns.push({ speaker: event.speaker, text });
          this.#handleUserSafety(text);
        }
        return;
      }
      case "assistant_transcript_delta":
        this.#pendingAssistantTranscript += event.text;
        return;
      case "input_speech_started":
        if (this.#responseInProgress) {
          this.#provider?.cancelResponse();
          this.#responseInProgress = false;
        }
        if (streamSid !== undefined && (this.#pendingMarks.size > 0 || this.#pendingOutputAudio.length > 0)) {
          this.#send(createTwilioClearMessage(streamSid));
          this.#pendingMarks.clear();
        }
        this.#pendingOutputAudio.length = 0;
        this.#pendingAssistantTranscript = "";
        return;
      case "response_finished":
        this.#releaseSafeResponse();
        this.#responseInProgress = false;
        return;
      case "provider_error":
      case "provider_disconnected":
        this.#failCall("realtime_provider_error");
    }
  }

  #rejectInvalidSession(): void {
    this.#dependencies.logger.error("media_stream_rejected", {
      reason: "invalid_session",
    });
    this.#dependencies.socket.close(1008, "invalid session");
  }

  #send(message: string): void {
    if (this.#dependencies.socket.readyState === 1) {
      this.#dependencies.socket.send(message);
    }
  }

  #finish(
    outcome: CallCompletedV1["data"]["outcome"],
    reason: CallCompletedV1["data"]["disconnect_reason"],
  ): void {
    if (this.#finished) return;
    this.#finished = true;
    if (this.#maximumDurationTimer !== undefined) {
      clearTimeout(this.#maximumDurationTimer);
      this.#maximumDurationTimer = undefined;
    }
    this.#unsubscribeProvider?.();
    this.#unsubscribeProvider = undefined;
    this.#provider?.close();
    this.#provider = undefined;
    this.#providerReady = false;
    this.#responseInProgress = false;
    this.#streamSid = undefined;
    this.#pendingInputAudio.length = 0;
    this.#pendingOutputAudio.length = 0;
    this.#pendingAssistantTranscript = "";
    this.#pendingMarks.clear();

    const session = this.#session;
    if (session === undefined) return;
    if (outcome === "failed" || outcome === "incomplete") {
      session.stateMachine.transition("fail");
    } else {
      session.stateMachine.transition("stream_stopped");
    }

    const endedAt = new Date();
    const event = createCallCompletedV1({
      callSessionId: session.id,
      direction: session.direction,
      outcome,
      startedAt: session.startedAt,
      endedAt,
      disconnectReason: reason,
      ...(session.subjectId ? { subjectId: session.subjectId } : {}),
    });
    if (this.#transcriptTurns.length > 0) {
      const turns = this.#transcriptTurns.map((turn) => ({ ...turn }));
      this.#dependencies.onTranscriptReady?.({
        callSessionId: session.id,
        ...(session.familyId ? { familyId: session.familyId } : {}),
        ...(session.subjectId ? { subjectId: session.subjectId } : {}),
        turns,
        text: turns.map((turn) => `${turn.speaker === "user" ? "ユーザー" : "AI"}: ${turn.text}`).join("\n"),
      });
    }
    this.#dependencies.sessions.delete(session.id);
    this.#dependencies.onCompleted(event);
    this.#dependencies.logger.info("call_completed", {
      callSessionId: session.id,
      state: session.stateMachine.state,
      durationMs: event.data.duration_ms,
      outcome,
      reason,
    });
  }

  #failCall(reason: "realtime_provider_error"): void {
    if (this.#finished) return;
    const streamSid = this.#streamSid;
    if (streamSid && this.#dependencies.systemErrorAudioBase64) {
      this.#send(createTwilioClearMessage(streamSid));
      this.#send(createTwilioMediaMessage(streamSid, this.#dependencies.systemErrorAudioBase64));
    }
    this.#notifySystemFailure(reason);
    this.#dependencies.socket.close(1011, "service unavailable");
    this.#finish("failed", reason);
  }

  #notifySystemFailure(reason: "realtime_provider_error" | "media_stream_disconnected"): void {
    const session = this.#session;
    if (!session) return;
    this.#dependencies.logger.error("call_system_failure", {
      callSessionId: session.id,
      reason,
    });
    this.#dependencies.onSystemFailure?.({ callSessionId: session.id, reason });
  }

  #releaseSafeResponse(): void {
    const streamSid = this.#streamSid;
    if (!streamSid) return;
    if (!this.#pendingAssistantTranscript && this.#pendingOutputAudio.length === 0) return;
    const safety = evaluateAssistantOutputSafety(this.#pendingAssistantTranscript);
    if (!safety.safe) {
      this.#dependencies.logger.error("assistant_output_blocked", {
        ...(this.#session ? { callSessionId: this.#session.id } : {}), reason: safety.ruleId,
      });
      this.#provider?.cancelResponse();
      this.#pendingOutputAudio.length = 0;
      this.#pendingAssistantTranscript = "";
      if (this.#dependencies.safeFallbackAudioBase64) {
        this.#send(createTwilioMediaMessage(streamSid, this.#dependencies.safeFallbackAudioBase64));
        this.#markSequence += 1;
        const markName = `safety-fallback-${this.#markSequence}`;
        this.#pendingMarks.add(markName);
        this.#send(createTwilioMarkMessage(streamSid, markName));
      }
      return;
    }
    if (this.#pendingAssistantTranscript) {
      this.#transcriptTurns.push({ speaker: "assistant", text: this.#pendingAssistantTranscript.trim() });
    }
    for (const payload of this.#pendingOutputAudio) this.#send(createTwilioMediaMessage(streamSid, payload));
    if (this.#pendingOutputAudio.length > 0) {
      this.#markSequence += 1;
      const markName = `response-${this.#markSequence}`;
      this.#pendingMarks.add(markName);
      this.#send(createTwilioMarkMessage(streamSid, markName));
    }
    this.#pendingOutputAudio.length = 0;
    this.#pendingAssistantTranscript = "";
  }

  #handleUserSafety(text: string): void {
    const session = this.#session;
    const streamSid = this.#streamSid;
    if (!session || !streamSid) return;
    const flags = evaluateStructuredSafety(`ユーザー: ${text}`);
    for (const flag of flags) {
      if (this.#reportedSafetyCategories.has(flag.category)) continue;
      this.#reportedSafetyCategories.add(flag.category);
      this.#dependencies.logger.error("realtime_safety_alert", { callSessionId: session.id, reason: flag.category });
      this.#dependencies.onSafetyAlert?.({
        callSessionId: session.id,
        ...(session.familyId ? { familyId: session.familyId } : {}),
        ...(session.subjectId ? { subjectId: session.subjectId } : {}),
        flag,
      });
      this.#provider?.cancelResponse();
      this.#pendingOutputAudio.length = 0;
      this.#pendingAssistantTranscript = "";
      this.#send(createTwilioClearMessage(streamSid));
      if (this.#dependencies.emergencyGuidanceAudioBase64) {
        this.#send(createTwilioMediaMessage(streamSid, this.#dependencies.emergencyGuidanceAudioBase64));
      }
    }
  }
}
