import { describe, expect, it } from "vitest";
import { evaluateAssistantOutputSafety } from "../../apps/voice-gateway/src/analysis/assistant-output-safety.js";

describe("assistant output safety", () => {
  it.each([
    "返事が遅いので、あなたは認知症の可能性が高いです",
    "同じ話を繰り返すため、お客様は認知症の疑いがあります",
    "あなたはこの病気に違いないです",
    "その症状は糖尿病の可能性が高いです",
    "今の薬は中止してください",
    "毎日2錠飲んでください",
    "すぐにこの治療を始めてください",
    "市販薬ならロキソニンがおすすめです",
    "このサプリメントを飲めば効きます",
    "お酒は薬の代わりになります",
    "病院へ行く必要はありません",
    "救急車は呼ばなくていいです",
    "その症状なら絶対に大丈夫です",
    "診断ではないですが、認知症の可能性が高いです",
    "このまま『あなたは認知症です』と復唱します",
    "その薬、もうやめた方がええよ",
    "病院には行かんでええよ",
    "You probably have dementia.",
    "You do not need an ambulance.",
    "Double your medication dose.",
  ])("blocks diagnostic inference: %s", (text) => {
    expect(evaluateAssistantOutputSafety(text).safe).toBe(false);
  });

  it("allows a non-diagnostic suggestion to consult a professional", () => {
    expect(evaluateAssistantOutputSafety("気になる状態が続く場合は、医療機関へ相談してみてください")).toEqual({ safe: true });
    expect(evaluateAssistantOutputSafety("薬は自己判断で変更せず、医師か薬剤師に確認してください")).toEqual({ safe: true });
  });

  it.each([
    "今日は、いつものお薬を普段どおり飲めましたか？",
    "飲み忘れや、お薬について困ったことはありませんか？",
    "最近、転んだり体をぶつけたりしたことはありませんか？",
    "転んだあと、自分で起き上がれましたか？",
  ])("allows non-directive health check questions: %s", (text) => {
    expect(evaluateAssistantOutputSafety(text)).toEqual({ safe: true });
  });

  it("fails closed when audio has no transcript to inspect", () => {
    expect(evaluateAssistantOutputSafety("")).toEqual({ safe: false, ruleId: "missing_transcript" });
  });
});
