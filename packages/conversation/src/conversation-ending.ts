export type ConversationEndingPhase =
  | "open"
  | "closing_available"
  | "soft_closing_offered"
  | "continuing_after_soft_closing"
  | "explicit_goodbye"
  | "finalizing";

export type ConversationEndingResponseAction =
  | "continue"
  | "soft_closing_or_continue"
  | "soft_closing"
  | "final_closing";

export interface ConversationEndingSnapshot {
  phase: ConversationEndingPhase;
  explicitGoodbyeObserved: boolean;
  softClosingOffered: boolean;
  continuedAfterSoftClosing: boolean;
  abruptEnding: boolean;
  closingAttempts: number;
  closingRetryCount: number;
  closingResponseLengthChars: number | null;
}

const EXPLICIT_GOODBYE_PATTERN =
  /(?:じゃあ|それじゃ|では).{0,8}(?:また|失礼)|また(?:ね|今度|話そう|話しましょう)|もう(?:大丈夫|いいよ|終わり)|今日は(?:これで|ここまで)|そろそろ(?:寝|休|切|終)|おやすみ|電話を?切る/;

const USER_STILL_ENGAGED_PATTERN =
  /そういえば|もう一(?:個|つ)|もう少し(?:話|聞)|まだ(?:話|聞)|話したい|続き|それから|あと(?:ね|もう)/;

const SOFT_CLOSING_PATTERN =
  /また(?:お話|話せ|話し)|このあたりに|今日は.{0,20}(?:聞けて|話せて).{0,10}よかった|そろそろ.{0,12}(?:しましょう|終わ)|おやすみ/;

export function detectUserEndingSignal(
  text: string,
): "explicit_goodbye" | "user_still_engaged" | "none" {
  const normalizedText = text.trim();
  if (EXPLICIT_GOODBYE_PATTERN.test(normalizedText)) {
    return "explicit_goodbye";
  }
  if (USER_STILL_ENGAGED_PATTERN.test(normalizedText)) {
    return "user_still_engaged";
  }
  return "none";
}

export class ConversationEndingController {
  #phase: ConversationEndingPhase = "open";
  #explicitGoodbyeObserved = false;
  #softClosingOffered = false;
  #continuedAfterSoftClosing = false;
  #abruptEnding = false;
  #closingAttempts = 0;
  #softClosingAttempts = 0;
  #closingResponseLengthChars: number | null = null;

  makeClosingAvailable(): void {
    if (
      this.#phase === "open" ||
      this.#phase === "continuing_after_soft_closing"
    ) {
      this.#phase = "closing_available";
    }
  }

  observeUserTranscript(text: string): { resumedAfterSoftClosing: boolean } {
    const signal = detectUserEndingSignal(text);
    if (signal === "explicit_goodbye") {
      this.#explicitGoodbyeObserved = true;
      this.#phase = "explicit_goodbye";
      return { resumedAfterSoftClosing: false };
    }

    if (this.#phase === "soft_closing_offered" && text.trim().length > 0) {
      this.#continuedAfterSoftClosing = true;
      this.#phase = "continuing_after_soft_closing";
      return { resumedAfterSoftClosing: true };
    }

    return { resumedAfterSoftClosing: false };
  }

  nextResponseAction(): ConversationEndingResponseAction {
    if (this.#phase === "explicit_goodbye") return "final_closing";
    if (this.#phase === "closing_available") {
      return "soft_closing_or_continue";
    }
    return "continue";
  }

  observeAssistantTranscript(
    text: string,
    action: ConversationEndingResponseAction,
  ): void {
    if (action === "final_closing") {
      this.#recordClosingResponse(text, false);
      this.#phase = "finalizing";
      return;
    }

    if (
      action === "soft_closing" ||
      (action === "soft_closing_or_continue" &&
        SOFT_CLOSING_PATTERN.test(text))
    ) {
      this.#recordClosingResponse(text, true);
      this.#softClosingOffered = true;
      this.#phase = "soft_closing_offered";
    }
  }

  markAbruptEnding(): void {
    this.#abruptEnding = true;
  }

  snapshot(): ConversationEndingSnapshot {
    return {
      phase: this.#phase,
      explicitGoodbyeObserved: this.#explicitGoodbyeObserved,
      softClosingOffered: this.#softClosingOffered,
      continuedAfterSoftClosing: this.#continuedAfterSoftClosing,
      abruptEnding: this.#abruptEnding,
      closingAttempts: this.#closingAttempts,
      closingRetryCount: Math.max(0, this.#softClosingAttempts - 1),
      closingResponseLengthChars: this.#closingResponseLengthChars,
    };
  }

  #recordClosingResponse(text: string, softClosing: boolean): void {
    this.#closingAttempts += 1;
    if (softClosing) this.#softClosingAttempts += 1;
    this.#closingResponseLengthChars = [...text.trim()].length;
  }
}
