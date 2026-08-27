# ADR-0001: リポジトリ境界とRealtime接続方式

**Status:** Accepted  
**Date:** 2026-08-27  
**Deciders:** Japonica-Gakushuchu / Tsunagu team

## Context

既存の `tsunagu-mimamori` は家族が今日の様子、通知、会話、Memory、設定を確認するアプリとして発展している。一方、高齢者側の体験はアプリ画面ではなく固定電話そのものであり、リアルタイム音声、電話網、低遅延、通話失敗、音声解析という異なる制約を持つ。

1つのリポジトリに統合すると、家族UIの変更と通話基盤のdeploy・権限・障害範囲が結合する。さらに、生音声を扱うコンポーネントへ家族画面と同じアクセスを与える危険がある。

PoCではTwilioとOpenAI Realtimeを使う方針だが、接続方法には自前Media BridgeとSIP directがある。

## Decision

1. 固定電話AIを非公開リポジトリ `tsunagu-voice-agent` として分離する。
2. このリポジトリは通話、会話、Observation、音声特徴、Baseline、Safety通知候補までを所有する。
3. `tsunagu-mimamori` は家族向け表示、通知配信、Human Approval、対応完了、Family MemoryのSource of truthを所有する。
4. 境界はversioned event / schemaとし、相互の内部DBへ直接アクセスしない。
5. Phase 1はTwilio Bidirectional Media StreamsとOpenAI Realtime WebSocketをVoice Gatewayで中継する。
6. Provider Adapterを設け、pilot後にSIP directを再評価できるようにする。

## Options Considered

### Option A: Media Streams + server-side bridge（採用）

| Dimension | Assessment |
| --- | --- |
| Complexity | Medium |
| PoC speed | High |
| Media observability | High |
| Voice feature access | High |
| Operational burden | Medium |

**Pros:**

- OpenAIとTwilioの公式サンプルがある
- Twilioのmedia / mark / clearを直接扱い、割り込みと再生位置を追跡できる
- 音声特徴と品質指標を同じ境界で取得できる
- session、prompt、tool、Safetyの制御をサーバー側に置ける

**Cons:**

- 2本のWebSocketと音声形式を運用する必要がある
- backpressure、切断、再生bufferの実装責任を負う
- 中継分の遅延とコストが増える可能性がある

### Option B: Twilio SIP → OpenAI Realtime SIP direct

| Dimension | Assessment |
| --- | --- |
| Complexity | Low–Medium |
| PoC speed | Medium |
| Media observability | Low |
| Voice feature access | Low–Medium |
| Operational burden | Low–Medium |

**Pros:**

- 音声中継コードを減らせる可能性がある
- telephony向けの直接接続として構成が単純になり得る

**Cons:**

- PoCで必要な音声特徴、回線品質、再生状況の観測自由度が下がる
- TwilioとOpenAIの責務境界に依存し、独自の通話制御を検証しにくい
- 現時点のチームにとってMedia Streamsサンプルより検証項目が多い

### Option C: 家族側リポジトリへ実装

| Dimension | Assessment |
| --- | --- |
| Initial complexity | Low |
| Long-term coupling | High |
| Security isolation | Low |
| Independent deployment | Low |

**Pros:** 初期ファイル数とCI設定を減らせる。

**Cons:** 生音声、電話資格情報、家族UIを同じ権限・deploy・障害範囲へ置き、責務とデータ所有が曖昧になる。

## Trade-off Analysis

PoCの最大の不確実性は「固定電話音質と遅延で自然な会話が成立するか」「非診断的な音声特徴を安定して取得できるか」である。Media Bridgeは実装負担が増えるが、この2点を直接観測できる。初期段階では運用の単純さより検証可能性を優先する。

リポジトリ分離は契約管理の負担を生むが、家族UIと生音声処理をセキュリティ・deployの両面で切り離す価値が上回る。

## Consequences

- 通話基盤を家族UIと独立して開発・停止・deployできる
- 生音声へアクセスできる範囲をVoice Agentへ限定できる
- 家族側とのschema versioningとcontract testが必要になる
- 分散イベントの重複、遅延、順序を扱う必要がある
- SIP directへ移行する場合も、ConversationやSafetyを変えずTelephony / Media Adapterを交換できる

## Action Items

1. [ ] Phase 1のVoice GatewayをTypeScriptで作る
2. [ ] Twilio webhook署名検証と発信先allowlistを最初に実装する
3. [ ] media / mark / clear / stopのcontract testを作る
4. [ ] 通話遅延と切断理由を本文なしで計測する
5. [ ] Phase 2前に `call.completed.v1` のschemaを作る
6. [ ] pilot後に遅延、費用、観測性を基にSIP directを再評価する

