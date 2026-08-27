# Tsunagu Voice Agent

高齢者がアプリを操作せず、いつもの固定電話でAIと話せるようにする「つなぐ」の通話・観察基盤です。

このリポジトリは、家族向けアプリ [`tsunagu-mimamori`](https://github.com/Japonica-Gakushuchu/tsunagu-mimamori) から責務を分離し、固定電話への発着信、AIとのリアルタイム会話、会話後の情報抽出、音声特徴、本人ごとのBaseline比較、Privacy、安全上の通知候補生成を扱います。

> [!IMPORTANT]
> 本プロジェクトは医療機器、診断サービス、緊急通報サービスではありません。AIは病名や認知機能を判定せず、本人の「普段との変化」を観察事実として家族へ確認する候補を作ります。

## 現在地

**Phase 1: Twilio × OpenAI Realtime Call PoC（実通話検証前）**

- [Architecture](docs/architecture.md)
- [Roadmap](docs/roadmap.md)
- [ADR-0001: リポジトリ境界とRealtime接続方式](docs/adr/0001-service-boundary-and-realtime-transport.md)

Node.js / TypeScriptのVoice Gateway、`call.completed.v1`、通話状態Machine、Twilio署名検証、テスト番号allowlist、双方向Media Stream入口、OpenAI Realtime Provider Adapterを実装しています。自動発信、会話解析、Baseline、通知はまだ実装していません。外部サービス設定と実通話も未実施です。

## Phase 1セットアップ

### 1. 前提

- Node.js 20.18以降とnpm
- Voice対応のTwilio番号
- OpenAI API keyとRealtime APIを利用できるプロジェクト
- ローカルの`5050`番ポートを公開できるHTTPS/WSSトンネル（ngrokなど）
- 自分で管理し、テストに同意した発信元電話番号

### 2. インストールと環境変数

```bash
npm install
cp .env.example .env
```

`.env`へ以下を設定します。値をGit、チャット、ログへ貼らないでください。

| 変数 | 内容 |
| --- | --- |
| `PUBLIC_BASE_URL` | トンネルのHTTPS origin。末尾slashやpathなし |
| `TWILIO_AUTH_TOKEN` | Twilio webhook署名検証用Auth Token |
| `TWILIO_ALLOWED_PHONE_NUMBERS` | 着信を許可するE.164番号。複数はcomma区切り |
| `OPENAI_API_KEY` | サーバー側だけで使うAPI key |
| `OPENAI_REALTIME_MODEL` | Realtimeモデル名 |
| `OPENAI_REALTIME_VOICE` | Realtime音声名 |
| `MAX_CALL_DURATION_SECONDS` | 最大通話時間。30〜600秒 |

日本の電話番号は、国内番号先頭の`0`を外し、`+81`を付けます。例の実番号はリポジトリへ追加しないでください。

### 3. ローカル検証と起動

```bash
npm run check
npm run dev
```

別terminalでトンネルを起動します。既定portは`5050`です。

```bash
ngrok http 5050
```

トンネルURLが変わった場合は、`.env`の`PUBLIC_BASE_URL`とTwilio ConsoleのWebhook URLを両方更新してVoice Gatewayを再起動します。URLが一致しないとTwilio署名検証は失敗します。

### 4. Twilio Console

Twilio Consoleで対象番号のVoice設定を開き、着信時の処理を次のように設定します。

- **A call comes in:** Webhook
- **URL:** `https://YOUR_PUBLIC_HOST/v1/twilio/voice`
- **Method:** `POST`

allowlistへ登録した電話からTwilio番号へ着信すると、固定のAI告知後に`wss://YOUR_PUBLIC_HOST/v1/twilio/media-stream`へ双方向Streamを開始します。allowlist外または署名不正の着信は拒否します。

このPhaseではアウトバウンド発信を実装していません。実通話は費用・同意・Twilio/OpenAI設定を確認し、明示的な許可を得てから手動で行います。

### 5. 安全なログ

Gatewayが記録するのはopaqueな内部session ID、状態、所要時間、終了理由だけです。電話番号、Twilio/OpenAI資格情報、生音声、会話全文、ProviderのCall/Stream SIDは記録しません。`call.completed.v1`にもこれらのRestricted dataを含めません。

## Phase 1の構成

```text
Twilio Voice webhook
  -> signature verification
  -> inbound caller allowlist
  -> fixed AI disclosure
  -> <Connect><Stream>
  -> Twilio/OpenAI Media Bridge
       -> RealtimeProvider interface
       -> OpenAI Realtime WebSocket adapter
  -> call.completed.v1 (in-process callback only)
```

TwilioのPCMU 8kHz Base64 payloadをOpenAIの`audio/pcmu`へそのまま渡します。AI音声も同形式でTwilioへ返し、発話割り込み時はOpenAIの生成をcancelしてTwilio bufferへ`clear`を送ります。音声payload自体は保存・ログ出力しません。

## Product Principle

目指す体験は「AIの問診」ではなく、親しみやすい話し相手との自然な雑談です。

1. AIであることと通話目的を最初に伝える
2. 質問攻めにせず、本人のペースと聞き取りやすさを優先する
3. 会話から食事、睡眠、外出、気分、転倒などの近況を候補として抽出する
4. 声や話し方は病気の推定に使わず、本人の過去の傾向との差だけを見る
5. 家族には結論ではなく、期間・変化・根拠・推奨アクションを伝える
6. 本人の同意、共有範囲、保存期間をAIの外側のルールで守る

## Repository Boundary

| 領域 | `tsunagu-voice-agent`（このリポジトリ） | `tsunagu-mimamori`（家族側） |
| --- | --- | --- |
| 固定電話 | 発着信、通話状態、音声ストリーム | 通話予定・結果の表示 |
| AI会話 | Realtime session、人格、割り込み、終了 | 家族が話題や話し方を設定 |
| 会話解析 | 構造化Observationの候補生成 | 家族に見せる文章・画面 |
| 音声特徴 | 発話時間、間、速度などの計測 | 変化の要点を表示 |
| Baseline | 本人内比較、Change Signal生成 | 期間別の推移を表示 |
| Privacy | 同意スナップショットの強制、データ最小化 | 同意・共有設定の編集UI |
| Safety | ルール評価、通知候補と根拠の生成 | 通知配信、家族の確認・対応・完了管理 |
| Family Memory | 承認済み情報の参照のみ | 候補の承認、編集、ON/OFF、削除 |

境界をまたぐデータは、バージョン付きの契約で受け渡します。このリポジトリが家族画面へ直接書き込んだり、通知UIを持ったりはしません。

## Target Architecture

```text
高齢者の固定電話
        │ PSTN
        ▼
  Twilio Voice
        │ bidirectional Media Stream
        ▼
┌──────────────────────────────┐
│ Tsunagu Voice Agent           │
│  Webhook / Media Bridge       │◀──── OpenAI Realtime
│  Conversation Orchestrator    │
│  Post-call Analysis           │
│  Baseline & Safety Rules      │
│  Privacy / Audit / Outbox     │
└──────────────┬───────────────┘
               │ versioned events
               ▼
       tsunagu-mimamori
       家族の確認・通知・表示
```

PoCでは [Twilio Bidirectional Media Streams](https://www.twilio.com/docs/voice/media-streams) と [OpenAI Realtime API](https://platform.openai.com/docs/api-reference/realtime) をサーバー側WebSocketで橋渡しします。モデル名、音声、保存方針は設定値とし、コードへ固定しません。

## Planned Data Flow

```text
Call Session
  → consent確認
  → realtime conversation
  → transcript segment（通話中の一時データ）
  → structured observations
  → voice feature set
  → personal baseline comparison
  → change signals
  → safety rule evaluation
  → notification candidate
  → family app outbox
```

生の通話音声はPoCの既定では永続保存しません。Baselineには必要最小限の集計値を使い、全文・病名推定・単一通話だけの断定を避けます。

## Planned Structure

```text
tsunagu-voice-agent/
├── apps/
│   └── voice-gateway/        # Twilio webhook / WebSocket / session lifecycle
├── packages/
│   ├── contracts/            # family appとのversioned schemas
│   ├── conversation/         # prompt、人格、turn-taking
│   ├── observations/         # 会話内容の構造化抽出
│   ├── voice-features/       # 非診断的な音声特徴
│   ├── baseline/             # 本人内比較
│   ├── safety/               # 決定論的ルールと通知候補
│   └── privacy/              # consent、retention、redaction、audit
├── docs/
├── devlog/
└── tests/
```

ディレクトリは実装Phaseで必要になった時点で追加します。空の構造だけを先に作りません。

## Safety Boundary

AIが行ってよいこと:

- 雑談、相づち、聞き返し
- 近況や会話特徴の候補抽出
- 本人の過去データとの比較
- 家族へ確認するための通知文の下書き

AIだけでは行わないこと:

- 医療診断、認知症や疾患の推定表示
- 救急・警察・医療機関への自動連絡
- 家族への無断共有
- 録音・全文・センシティブ情報の無期限保存
- 本人になりすます声、医療従事者を装う人格

急な息苦しさ、胸の痛み、呂律や会話成立の大きな変化など、安全に関わる表現があった場合も「病名」ではなく、確認を促す定型メッセージと根拠を生成します。実際の配信・対応フローは家族側と人の運用が担います。

## Development Rules

- 1 Phaseにつき1つの検証可能な成果を作る
- AIの出力は候補、権限・同意・通知判定は決定論的ルールで制御する
- 外部送信はallowlistと明示的なテストモードから始める
- API key、電話番号、通話本文をログやGitへ入れない
- 変更時は `docs/architecture.md`、`docs/roadmap.md`、`devlog/` を更新する
- 安全・Privacyの失敗ケースを正常系より先にテストへ追加する

## Next Step

RoadmapのPhase 1として、次の最小PoCを作ります。

管理された許可済み番号で、署名検証、AI告知、双方向音声、割り込み、最大時間、切断時の定型終了を実通話確認します。自動発信やPhase 2の解析へ進む前に、10回のテスト結果、遅延、費用、未再生音声のclear結果を記録します。
