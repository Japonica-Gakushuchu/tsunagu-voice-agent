# Roadmap

**Status:** Phase 1 implementation in progress; manual call validation pending

**Updated:** 2026-08-29

ロードマップは「機能を全部作る順番」ではなく、危険な仮説から小さく検証する順番です。各Phaseは前のPhaseのExit Criteriaを満たしてから開始します。

## Phase 0 — Repository & Design

**Goal:** 家族側との責務、安全境界、実装順を合意できる状態にする。

### Deliverables

- [x] 新規非公開リポジトリ
- [x] README
- [x] Architecture
- [x] Roadmap
- [x] リポジトリ境界とRealtime方式のADR
- [ ] 家族側リポジトリから本リポジトリへのリンク
- [x] 初期イベント契約のたたき台（`call.completed.v1`）

### Exit Criteria

- 通話側と家族側のSource of truthが重複していない
- 医療診断・緊急通報を行わない境界が明記されている
- 未決定事項がOpen Decisionsとして見える

## Phase 1 — Twilio × OpenAI Realtime Call PoC

**Goal:** 固定電話品質で、AIとの双方向会話が成立するか検証する。

### Scope

- TypeScript / Node.jsのVoice Gateway
- Twilio webhookと署名検証
- `<Connect><Stream>` 双方向Media Stream
- OpenAI Realtime session
- AIであることを明示する固定の冒頭案内
- barge-in、mark / clear、切断、最大通話時間
- テスト番号allowlistと費用上限
- 生音声・全文を永続保存しないメタデータログ

### Implementation Status

- [x] TypeScript / Node.js Voice Gateway
- [x] `call.completed.v1` schemaと通話状態Machine
- [x] Twilio webhook署名検証と失敗テスト
- [x] Media Stream WebSocket upgrade署名検証とfail-closedテスト
- [x] テスト番号allowlist
- [x] `<Connect><Stream>`入口とmedia / mark / clear / stop契約
- [x] OpenAI Realtime Provider AdapterとPCMU bridge
- [x] WebSocket / OpenAI切断時の自動再発信なしの安全終了
- [x] Realtime接続待ちを含む絶対通話時間上限
- [x] Tsunagu Prompt v1とA/B/C会話Preset
- [x] Semantic VAD eagerness、音声速度、reasoning、返答token上限のPreset設定
- [x] Realtime modelによる初回Greetingと4分時点のClosing cue
- [x] User / Assistant TranscriptのRestricted contract分離
- [x] 会話UX metrics（turn、返答長、Latency、割り込み、Preset、終了理由）
- [x] 5 Scenarioの評価テンプレート
- [x] session.updated後の安全なPreset確認ログ
- [x] Restricted Transcript / Metricsのローカル評価artifact
- [x] Render常時稼働用Blueprint、Persistent Disk、`/health`設定
- [ ] Renderへの初回デプロイと本番URLでのhealth確認
- [ ] 許可済み番号での手動PSTNテスト
- [ ] barge-in、無音、最大時間、遅延、費用の実測
- [ ] 10回の管理されたテスト記録

### Start Small

1. テスト端末からTwilio番号へ着信して会話する
2. 安定後、allowlistの固定電話1件へ手動発信する
3. 自動スケジュール発信はこのPhaseに入れない

### Tests

- 通常会話
- 5秒以上の無音
- AI発話中の割り込み
- 「もう一度言って」
- 聞き取りづらい音声
- 相手からの切断 / サーバー切断 / OpenAI切断
- allowlist外への発信拒否

### Exit Criteria

- Voice webhookとMedia Stream upgradeの両方でTwilio署名を検証する
- 署名失敗時にsession claim、Media Bridge、OpenAI接続を開始しない
- 最大通話時間がRealtime接続待ちを含む絶対deadlineとして働く
- 10回の管理されたテストで通話開始・終了が追跡できる
- 割り込み後に古いAI音声が再生され続けない
- 失敗時に自動再発信しない
- API key、電話番号、音声本文がログやGitに残らない
- 往復遅延と通話コストを記録し、次Phaseへ進む判断ができる

## Phase 1.5 — Tsunagu Outbound Call

**Goal:** Realtime会話UXを実通話で確認した後、Tsunaguから許可済みの高齢者へ安全に発信できるようにする。

### Planned Scope

- Twilio Voice APIによる `Tsunagu → 高齢者` のOutbound Call
- 発信先allowlist、本人同意、時間帯、頻度、費用上限
- 不応答時の安全な終了と、再試行policy
- 発信要求・結果のversioned contract
- 手動発信から開始し、スケジュール発信は安全性確認後に判断

### Entry Criteria

- Phase 1の5 ScenarioをA/B/C Presetで比較済み
- 3〜5分会話、沈黙待ち、聞き返し、Safety境界を実電話で確認済み
- 電話番号・Transcript・Provider SIDのデータ境界をレビュー済み

allowlist限定・明示確認必須のone-shot手動テストhelperだけを、2026-08-29の承認済み実電話確認で実装しました。スケジュール発信、再試行、複数宛先、通常運用のOutboundには進みません。

## Phase 2 — Conversation Design & Structured Extraction

**Goal:** 問診にならない会話から、根拠付きObservation候補を作る。

### Scope

- 「つなぐAI」の固定Identityと話し方
- 家族が登録した話題の読み取り（read-only）
- 食事、水分、睡眠、気分、外出、転倒、服薬、出来事のschema
- self-reportとmeasuredの区別
- evidence reference、confidence、sharing scope
- 通話後の冪等analysis job
- 合成会話によるgolden dataset

### Exit Criteria

- schema外の出力が通知経路へ進まない
- 20件以上の評価ケースで抽出漏れ・誤抽出をレビューできる
- 「食べた」などの自己申告を客観事実として表示しない
- 質問攻め、診断、医療者を装う発話のSafety testが通る

## Phase 3 — Non-diagnostic Voice Features

**Goal:** 電話音声から再現性のある会話特徴だけを計測する。

### Scope

- 発話区間、turn、返答開始、無音、発話割合
- transcriptと組み合わせた発話速度・反復候補
- 声量・pitchの相対特徴の技術検証
- 回線品質と特徴品質の分離
- feature availability / quality

### Non-goals

- 疾患、認知症、感情の診断
- Canary Speech等の診断スコアの模倣
- 1回の通話だけでの「異常」判定

### Exit Criteria

- 同じテスト音源で再現可能な特徴値が得られる
- 音質不良を変化として誤判定しない
- 役に立たない特徴を削除する判断基準がある

## Phase 4 — Personal Baseline & Change Signals

**Goal:** 集団の正常値ではなく、本人の普段との差を説明可能にする。

### Scope

- Baseline eligibilityと最低履歴
- sliding window / recency weightの検証
- `insufficient_history` と `unavailable`
- 単一変化、複数変化、継続変化の区別
- analysis / baseline versioning
- 削除時の再計算

### Exit Criteria

- 新規利用者を「異常」と扱わない
- 1つの弱いSignalだけで高いSeverityを出さない
- 変化の期間、方向、品質、Baseline窓を説明できる
- backtestでfalse positiveを人がレビューできる

## Phase 5 — Privacy, Consent & Data Lifecycle

**Goal:** 保存・分析・共有を本人が制御できる。

### Scope

- versioned Consent Snapshot
- 保存 / 分析 / 家族共有の権限分離
- redaction、encryption、role-based access
- retention workerと削除伝播
- audit log
- Privacy設定が不明・失効した場合のfail closed

### Exit Criteria

- 同意なしの分析・共有テストがすべて拒否される
- 対象者の削除要求が派生データまで追跡できる
- Restricted dataがapplication logとtelemetryに出ない
- 法務・運用レビューでPoC対象範囲が承認される

## Phase 6 — Safety Notification & Family Integration

**Goal:** 家族が必要な変化に気づき、確認・対応を完了できる。

### Scope

- versioned Safety Rule
- `routine` / `check_in` / `prompt_confirmation`
- 病名を使わない定型notification candidate
- Outboxとat-least-once delivery
- `tsunagu-mimamori`側の表示・配信・acknowledgement
- 通知の重複抑制、期限、再評価
- false positive / missed signal feedback

### Exit Criteria

- 通知に観察、期間、変化、品質、推奨アクションが含まれる
- Voice Agentから家族へ直接Push通知しない
- 同じeventの再送で通知が重複しない
- 家族の「確認済み・問題なし・要対応」が評価へ戻る
- 緊急通報を自動実行しないことがテストで保証される

### Implemented foundation (2026-09-01)

- Twilio参加者番号から `family_id + person_id` を解決し、通話全体で保持
- `call.result.v1` を家族側へ送信し、`conversation` / `daily_state` を冪等更新
- 家族側Homeが5秒間隔とfocus復帰時に最新通話を再取得
- Transcriptと根拠発話を家族側取り込みAPIで拒否

失敗時の永続Outbox再試行、指数backoff、dead-letter化、保存期限による削除は
Voice Gateway側へ実装済みです。通知の実配送・acknowledgement UI、重複抑制、
家族からの対応結果を評価へ戻す処理は、引き続き家族アプリ側を含むPhase 6の残作業です。

## Phase 7 — Controlled Pilot

**Goal:** 実家庭で価値、安全性、継続利用の成立を確かめる。

### Preconditions

- 本人と家族の明示同意
- 対象・期間・時間帯・停止方法の合意
- 事故・誤通知・不通時の運用手順
- 医療・法務・Privacyレビュー
- 費用と利用上限

### Metrics

- 通話応答率、完了率、平均時間
- 会話の聞き取りやすさと負担感
- 家族が通知を「知る価値があった」と判断した割合
- false positive / missed signal
- 同意撤回、停止、問い合わせ
- Safety / Privacy incident = 0

### Exit Criteria

- 継続 / 修正 / 中止を判断するpilot reportがある
- 診断精度ではなく、家族の気づきと会話継続の価値で評価している

## Backlog after Pilot

- スケジュール発信と不応答時の安全な再試行
- 複数家族・共有先ごとのpolicy
- Family Memoryのread-only personalization
- 地域・方言・聴力に合わせた会話調整
- Twilio SIP → OpenAI Realtime SIP directの再評価
- 運用ダッシュボードとincident response

## Decision Gates

次の条件では、機能追加より先に設計を見直します。

- 電話音質では音声特徴が再現できない
- 質問攻めにしないと必要情報が集まらない
- false positiveが家族の不安や通知疲れを増やす
- 本人が会話内容の共有範囲を理解・制御できない
- 通話コストまたは遅延が継続利用に耐えない
