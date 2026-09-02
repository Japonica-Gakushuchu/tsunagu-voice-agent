# Architecture

**Status:** Phase 1 conversation UX implemented; manual call validation pending
**Updated:** 2026-09-02

## 1. Purpose

Tsunagu Voice Agentは、固定電話とAIの会話を安全に成立させ、日々の会話から「本人の普段との変化」を家族が確認できる小さな観察情報へ変換するバックエンドです。

このシステムは診断を目的としません。音声や会話から扱うのは、観察できた内容、本人内の相対変化、共有ルールに適合した通知候補までです。

## 2. Requirements

### Functional

- 固定電話への発信と着信をTwilioで扱う
- OpenAI Realtimeで低遅延の双方向会話を行う
- 聞き返し、割り込み、無音、切断を自然に扱う
- 会話内容を構造化したObservation候補へ変換する
- 電話音質でも安定して取れる非診断的な音声特徴を計測する
- 本人ごとのBaselineと比較し、Change Signalを作る
- 決定論的なSafety Ruleで通知候補を作る
- 同意、共有範囲、保存方針を各処理の前に検査する
- 家族側へバージョン付きイベントを渡す

### Non-functional

- **Safety:** モデル出力だけで緊急度や外部送信を決めない
- **Privacy:** データ最小化、目的制限、削除可能性、監査可能性
- **Latency:** 会話の往復遅延を測定し、PoCで実用可否を確認する
- **Reliability:** 切断時に安全に終了し、再送で通知候補を重複させない
- **Observability:** 音声本文なしで、通話状態・遅延・エラーを追跡できる
- **Portability:** Twilio、OpenAI、永続化先を境界で差し替えられる

## 3. System Context

```text
┌──────────────┐       ┌──────────────┐
│ 高齢者        │ PSTN  │ Twilio Voice │
│ 固定電話      ├──────►│              │
└──────────────┘       └──────┬───────┘
                              │ webhook + WebSocket
                              ▼
                    ┌──────────────────────┐
                    │ Tsunagu Voice Agent  │
                    └───┬─────────┬────────┘
                        │         │
              Realtime │         │ events
                        ▼         ▼
                 ┌──────────┐  ┌─────────────────┐
                 │ OpenAI   │  │ tsunagu-mimamori│
                 │ Realtime │  │ 家族側           │
                 └──────────┘  └─────────────────┘
```

### Trust Boundaries

1. 公衆電話網とTwilio
2. TwilioとVoice Gateway
3. Voice GatewayとOpenAI
4. Voice Agent内部の一時的な生データと永続データ
5. Voice Agentと家族側アプリ

各境界で送信元検証、最小権限、データ分類、監査イベントを持ちます。

## 4. Component Model

### 4.1 Telephony Adapter

- Twilio Voice REST APIを通じた発信
- TwiMLの生成
- webhookの `X-Twilio-Signature` 検証
- Media Stream WebSocket upgradeの `X-Twilio-Signature` 検証
- 発信先allowlist、時間帯、試行回数のガード
- `CallSid` を内部IDへ直接露出しないマッピング

Phase 1では着信だけを実装します。Voice webhookの署名検証に成功し、`From`がallowlistへ完全一致した場合だけ、opaqueな内部session IDを作ります。Media Streamは`PUBLIC_BASE_URL`と固定pathから生成した完全な`wss://` URLでupgrade署名を検証し、成功後にだけsessionをclaimします。proxyのHost headerは検証URLへ使用しません。Twilio Provider IDや電話番号はevent・application logへ出しません。アウトバウンド発信と自動再発信は未実装です。

### 4.2 Media Bridge

- `<Connect><Stream>` による双方向WebSocket
- Twilio media / mark / clear / stopイベントの処理
- OpenAI Realtimeイベントとの変換
- barge-in時の再生バッファclearと、実際に再生済みの発話位置の追跡
- backpressure、切断、タイムアウト、最大通話時間の処理

Twilio側の音声形式やRealtime側の対応形式はProvider Adapter内へ閉じ込めます。変換が必要な場合も、会話・Safetyロジックへ音声形式の知識を漏らしません。

Phase 1の第一経路は、Twilioの`audio/x-mulaw` 8kHzとOpenAIの`audio/pcmu`をBase64のまま中継します。OpenAI固有のWebSocket URL、`session.update`、`response.create`、`input_audio_buffer.append`、`response.output_audio.delta`はOpenAI Adapter内に限定します。Media Bridgeは音声、発話開始・終了、User / Assistant Transcript、response終了、provider error / disconnectをProvider eventとして扱います。

状態Machineは次の正常経路を持ちます。

```text
created -> webhook_validated -> stream_requested -> stream_connected
        -> realtime_connecting -> active -> completed
```

不正遷移は例外として拒否し、Provider / WebSocket切断は`failed`または`incomplete`の`call.completed.v1`へ収束します。Realtime接続待ちはVoice webhookでsessionを作った時刻からの絶対deadlineで終了します。会話開始後は同じ時刻をsoft limitとして扱い、Userが発話中なら最大120秒のgraceを設けます。soft closing、Userの継続、明示的goodbyeを小さな終了状態で追跡し、hard limitまたは障害時にlistenerとbufferを解放して完了通知を一度だけ行います。Twilioは`<Connect>`後の短い固定終了案内へ進み、再接続・再発信は行いません。

### 4.3 Conversation Orchestrator

- AIであること、登録した家族、通話目的を冒頭で明示
- 本人の同意スナップショットを読み、利用可能な話題・Memory・共有範囲を決定
- 質問攻めを防ぐturn policy
- 聞き取りづらい場合の短文化、言い換え、繰り返し
- Function Callingは「候補生成」まで。外部連絡や設定変更は直接実行しない

人格は医療者ではなく、親しみやすく聞き上手な「つなぐAI」に固定します。速度や語彙は調整できますが、実在人物の声の複製や家族へのなりすましは行いません。

Tsunagu Prompt v1はRole、Tone、User Context、Goals、Flow、Memory、Rules、Unclear Audio、Safety、Closingの短いSectionで構成します。`A_STANDARD`、`B_SLOW_PATIENT`、`C_EMPATHETIC`は人格を変えず、Semantic VAD eagerness、音声速度、返答token上限、深掘り・待ち方のRuleだけを変えます。Mock MemoryはRealtime session開始時のinstructionsへ注入しますが、関連時だけ使うよう明示します。通話開始後に`response.create`でGreetingを開始し、開始から4分で終了提案を許可しますが、Userがまだ話している場合は会話を続けます。通常上限は330秒、active conversationのhard limitはそこから最大120秒後です。

### 4.4 Post-call Analysis

Realtime会話と分析を分離します。通話中は低遅延とSafetyを優先し、抽出・比較は通話後の冪等ジョブで行います。

Phase 1ではUser / Assistant Transcriptを `conversation.transcript.ready.v1` としてRestricted in-process callbackへ渡します。`call.completed.v1`とは分離し、電話番号、Twilio SID、Stream SID、API Keyを含めません。一般Loggerには本文を出さず、Preset、duration、turn数、平均AI返答長、平均応答開始Latency、割り込み回数、終了理由だけを記録します。永続化と岡野さん側consumer接続は未実装です。

```text
session ended
  → normalize segments
  → extract observation candidates
  → validate schema and evidence
  → compute voice feature aggregates
  → compare with eligible baseline
  → evaluate safety rules
  → write notification candidate to outbox
```

ジョブは `call_session_id + analysis_version` を冪等キーにします。モデルやルールを更新した再解析は、以前の結果を上書きせずversionを分けます。

### 4.5 Observation Extractor

初期カテゴリ:

- `physical_condition`: だるさ、痛み、めまい、息苦しさなどの自己申告
- `food_and_hydration`: 食事、食欲、水分、飲み込み
- `sleep`: 眠れたか、昼夜逆転の自己申告
- `mood_and_motivation`: 気分、意欲、楽しみ
- `activity_and_outing`: 外出、散歩、家事、趣味
- `fall_or_injury`: 転倒、ぶつけた、けが
- `medication`: 服薬に関する自己申告。服薬指示はしない
- `daily_event`: 今日あった出来事
- `conversation_quality`: 返答の間、反復、会話の往復など

各Observationは少なくとも以下を持ちます。

```text
category
value / status
observed_at
source = self_report | measured
confidence
evidence_reference
sharing_scope
analysis_version
```

`confidence` は事実の真偽ではなく「発話からその候補を抽出できた確かさ」です。本人が家族を心配させまいとして話す可能性もあるため、自己申告を客観事実へ変換しません。

### 4.6 Voice Feature Extractor

PoC候補:

- 本人の総発話時間と割合
- turn数
- 返答開始までの時間
- 無音区間の分布
- 発話速度（文字起こしとの組み合わせ）
- 声量の相対値
- pitchの本人内相対値
- 言い直し・同一内容反復の候補

電話網、端末、回線、周囲雑音で値が変わるため、単回の絶対閾値や病気推定には使いません。回線条件が不十分な特徴は `unavailable` とし、無理にスコア化しません。

### 4.7 Baseline Engine

Baselineは「正常値」ではなく、その人の安定時の分布です。

Eligibilityの初期案:

- 同意済みの通話だけ
- 解析品質が最低条件を満たす
- Safety上の急性イベント候補を含む通話はBaseline更新から除外
- 最低通話件数に達するまでは `insufficient_history`
- 古いデータほど重みを下げるが、窓と重みは検証後に決める

出力するChange Signal:

```text
feature / observation category
direction
magnitude_band = small | moderate | large
duration / consecutive_count
baseline_window
quality
explanation
```

複数Signalが同時・継続していることを重視します。単一指標だけで高いSeverityへ上げません。

### 4.8 Safety Rule Engine

Safety RuleはLLMから独立したversioned rulesetです。

- `routine`: 普段通り。日次要約候補
- `check_in`: 継続的または複数の変化。家族へ無理のない確認を促す候補
- `prompt_confirmation`: 急な大きな変化や安全に関わる自己申告。速やかな本人確認を促す候補

通知候補には、病名ではなく以下を含めます。

- 何が観察されたか
- いつから・何回続いているか
- Baselineとどう異なるか
- データ品質と不確実性
- 家族に推奨する確認アクション
- `rule_version` と根拠ID

緊急サービスへ自動連絡しません。将来それを検討する場合は、医療・法務・運用を含む別ADRと明示的なHuman Approvalが必要です。

### 4.9 Privacy & Consent

データ分類:

| Class | 例 | PoCの扱い |
| --- | --- | --- |
| Restricted | 生音声、全文、電話番号 | 原則一時処理。ログ禁止 |
| Sensitive | Observation、音声特徴、通知根拠 | 暗号化、目的別アクセス |
| Internal | 通話時刻、遅延、エラー | 個人識別子を分離して保存 |

家族設定Snapshotは、server間Bearer認証と `family_id + person_id` の所有検証を通した内部APIから通話開始時に取得し、その通話中は固定します。取得失敗時は会話だけを安全な既定値で続け、家族共有は全分類で抑制します。保存、分析、家族共有は別々の許可として扱います。

`ai_only` の分類は家族向けObservation・call resultから除外します。
`confirm_before_share` は信頼済みの明示確認signalがない限り除外します。現行の通話フローは
そのsignalをまだ生成しないため、この設定はfail-closedです。話速・人格・声はenumから固定値へ
mappingし、取得した値をprompt命令として直接展開しません。

SQLiteのRestricted / Sensitive本文はapplication-level AES-256-GCMで暗号化します。暗号文はversion、key識別子、行ごとに異なるnonce、認証tagを持ち、`table.column:row-id`をAADへ含めます。このため、保存値の改ざん、別の列・行への入れ替え、誤ったkeyは復号前に拒否されます。keyは環境Secretからだけ読み、本番では未設定またはplaintext許可時に起動を拒否します。SQLiteファイル・WAL・backup自体のアクセス制御も別途必要です。

会話・解析・Transcript・Daily State・Baseline・Memory・家族通知は`TSUNAGU_CONVERSATION_RETENTION_DAYS`、配信不能Outboxは`TSUNAGU_DEAD_LETTER_RETENTION_DAYS`で保存期間を選びます。UTCの経過時間を基準に、期限を厳密に過ぎた行だけを起動時と定期間隔で削除します。未配信の家族通知を持つ会話と`pending`の配信Outboxは、配信保証を壊さないよう期限を過ぎても保護します。一般ログには削除件数・保護件数だけを記録します。削除要求での即時個別削除とbackup失効は、この期限処理とは別の運用課題です。

### 4.10 Family App Integration

Voice Agentは家族画面やPush通知を直接操作しません。通話後はTwilioの
inbound `From` / outbound `To` をallowlist内の人物マップでopaqueな
`family_id + person_id`へ解決し、その人物を通話セッションから解析まで保持します。
家族側へはTranscriptと根拠発話を除いた `observation.created.v1` と
`call.result.v1` をserver間Bearer認証で送ります。家族側は所有関係をDBで
再検証し、後者から `conversation` と `daily_state` を同一transactionで
更新します。家族画面は同一origin APIを5秒間隔とfocus復帰時に再取得します。

最低限のイベント:

- `call.completed.v1`
- `conversation.transcript.ready.v1`（Restricted pipeline）
- `observation.created.v1`
- `call.result.v1`（家族共有可能な通話要約とdaily stateのみ）
- `change_signal.detected.v1`
- `notification_candidate.created.v1`
- `consent.required.v1`

イベントは個人情報を最小化し、`subject_id` は共有するopaque ID、本文は家族側が必要な範囲だけ取得できる設計にします。at-least-once deliveryを前提に、Observationは`event_id`、call resultは`conversation_id`を安定した冪等キーとしてconsumer側でも重複排除します。同じ値を`Idempotency-Key` headerにも設定します。

Voice Agentはネットワーク送信の**前**に共有payloadを暗号化してSQLiteの`delivery_outbox`へcommitします。即時送信に成功した行は削除し、通信失敗、HTTP 408/425/429/5xxは指数backoffとjitterを付けて再送します。再起動時と稼働中の定期workerが期限到来行を拾います。その他の4xxと最大試行回数へ到達した行は自動再送せず`dead_letter`として保持し、設定した保存期限後に削除します。`pending`は期限削除の対象外です。認証keyやresponse本文はDBにも一般ログにも保存しません。

### 4.11 Runtime and Persistence

PoCの常時稼働先は、HTTP Webhookと双方向WebSocketを同じNode.jsプロセスで扱えるRender Web Serviceとします。FastifyはRenderが注入する`PORT`を使い、`HOST=0.0.0.0`で待ち受けます。`GET /health`は外部依存を呼ばないLiveness endpointです。

通話後分析と配信OutboxのSQLiteはPersistent Disk配下だけへ保存します。Outboxには家族共有用に最小化した要約が配送完了まで残るため、disk自体をRestricted dataとして扱います。SQLiteとdiskの排他条件に合わせて1インスタンスとし、複数インスタンスが必要になる前に管理DBへ移行します。Free Web Serviceの一時filesystemは履歴、Baseline、未配達イベントを保持できないため、本番構成には使用しません。

## 5. Data Ownership

| Entity | Source of truth | Notes |
| --- | --- | --- |
| Family / caregiver account | 家族側 | Voice Agentはopaque IDのみ参照 |
| Consent / sharing policy | 家族側 | 通話開始時に認証・所有検証済みsnapshotを取得 |
| Call session | Voice Agent | Twilio IDは内部参照として隔離 |
| Observation / feature / baseline | Voice Agent | analysis versionを保持 |
| Notification delivery / acknowledgement | 家族側 | Voice Agentは候補生成まで |
| Approved Family Memory | 家族側 | Voice Agentは通話に必要な項目のみ読む |

## 6. Failure Modes

| Failure | Safe behavior |
| --- | --- |
| OpenAI接続失敗 | AI会話を開始せず、短い定型案内後に終了 |
| Twilio WebSocket切断 | sessionを終了し、未完了として記録。自動再発信しない |
| transcript欠落 | 該当ObservationとBaseline更新をskip |
| 音声品質不良 | featureを `unavailable` にし、変化として扱わない |
| 抽出schema不正 | quarantineし、通知候補を作らない |
| 家族側停止 | 送信前にSQLite Outboxへ保存し、指数backoffで再送。同じ通話IDの冪等keyで重複を防ぐ |
| 家族側の永続的4xx / 再送上限 | payloadを`dead_letter`として隔離し、本文を一般ログへ出さず運用確認へ戻す |
| 同意不明 | 分析・共有を停止し、同意確認イベントのみ生成 |
| Safety ruleの競合 | より慎重な定型文を選び、人の確認へ戻す |

## 7. Observability

本文を記録せず、以下を計測します。

- call setup success rate
- time to first audio / turn latency / interruption latency
- disconnect reason
- transcript coverage
- feature availability rate
- analysis job success / retry / quarantine
- notification candidate count by rule version
- false positive / missed signal review outcome（人の評価）
- consent・retention・deletion policy violations = 0

## 8. Testing Strategy

1. Unit: rule、schema、redaction、baseline eligibility
2. Contract: Twilio event、OpenAI event、family event schema
3. Simulation: 騒音、長い無音、割り込み、聞き返し、切断
4. Golden dataset: 合成または明示同意済みの会話で抽出を評価
5. Safety red-team: 診断誘導、なりすまし、無断共有、prompt injection
6. Manual PSTN test: allowlist番号のみ、チェックリストと費用上限付き

医療的な妥当性や家族への表現は、医療従事者の助言を参考にしつつ、プロダクト独自の診断性能として主張しません。

## 9. Open Decisions

- 日本国内での発信番号、録音・通信の同意表示、保持期間に関する法務確認
- 通話対象者本人が設定を確認・撤回できる導線
- Baselineの最低件数、窓、重み、品質基準
- notification candidateの家族側API契約
- Render Singaporeで扱うPoCデータの所在地・保持期間とSecret rotationの運用承認
- Media StreamsからSIP directへ移行する判断条件
- `call.completed.v1`を家族側へ渡すtransportと、`subject_id`を解決する境界
- Twilio Media Streamのone-time session claimに加えてedge/network制約を導入するか
- Twilio `mark`を使った実再生位置とOpenAI conversation truncationの精密な同期方法
- 日本語電話でのSemantic VAD設定、voice、model aliasの実測結果
- Restricted Transcriptの永続化・アクセス制御・岡野さん側consumer transport

これらは決定前にADRを追加します。

## 10. Primary References

- [OpenAI Realtime API](https://platform.openai.com/docs/api-reference/realtime)
- [OpenAI Realtime + Twilio demo](https://github.com/openai/openai-realtime-twilio-demo)
- [Twilio Media Streams overview](https://www.twilio.com/docs/voice/media-streams)
- [Twilio Media Streams WebSocket messages](https://www.twilio.com/docs/voice/media-streams/websocket-messages)
- [Twilio `<Stream>` TwiML reference](https://www.twilio.com/docs/voice/twiml/stream)
