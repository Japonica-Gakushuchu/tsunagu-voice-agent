import type { CallCompletedV1 } from "../../../../packages/contracts/src/call-completed-v1.js";
import { createCallCompletedV1 } from "../../../../packages/contracts/src/call-completed-v1.js";
import type { CallSession } from "../call/session-registry.js";
import type { CallSessionRegistry } from "../call/session-registry.js";
import type { SafeLogger } from "../observability/safe-logger.js";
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
          this.#dependencies.socket.close(1011, "realtime unavailable");
          this.#finish("failed", "realtime_provider_error");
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

    const provider = this.#dependencies.providerFactory();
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
      this.#dependencies.logger.error("realtime_provider_failed", {
        callSessionId: session.id,
        reason: "realtime_provider_error",
      });
      this.#dependencies.socket.close(1011, "realtime unavailable");
      this.#finish("failed", "realtime_provider_error");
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
          this.#send(createTwilioMediaMessage(streamSid, event.payload));
          this.#markSequence += 1;
          const markName = `response-${this.#markSequence}`;
          this.#pendingMarks.add(markName);
          this.#send(createTwilioMarkMessage(streamSid, markName));
        }
        return;
      case "transcript_turn": {
        const text = event.text.trim();
        if (text) this.#transcriptTurns.push({ speaker: event.speaker, text });
        return;
      }
      case "input_speech_started":
        if (this.#responseInProgress) {
          this.#provider?.cancelResponse();
          this.#responseInProgress = false;
        }
        if (streamSid !== undefined && this.#pendingMarks.size > 0) {
          this.#send(createTwilioClearMessage(streamSid));
          this.#pendingMarks.clear();
        }
        return;
      case "response_finished":
        this.#responseInProgress = false;
        return;
      case "provider_error":
      case "provider_disconnected":
        this.#dependencies.socket.close(1011, "realtime unavailable");
        this.#finish("failed", "realtime_provider_error");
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
}
