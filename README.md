# Tsunagu Voice Agent

高齢者がアプリを操作せず、いつもの固定電話でAIと話せるようにする「つなぐ」の通話・観察基盤です。

このリポジトリは、家族向けアプリ [`tsunagu-mimamori`](https://github.com/Japonica-Gakushuchu/tsunagu-mimamori) から責務を分離し、固定電話への発着信、AIとのリアルタイム会話、会話後の情報抽出、音声特徴、本人ごとのBaseline比較、Privacy、安全上の通知候補生成を扱います。

> [!IMPORTANT]
> 本プロジェクトは医療機器、診断サービス、緊急通報サービスではありません。AIは病名や認知機能を判定せず、本人の「普段との変化」を観察事実として家族へ確認する候補を作ります。

## 現在地

**Phase 0: Design first**

- [Architecture](docs/architecture.md)
- [Roadmap](docs/roadmap.md)
- [ADR-0001: リポジトリ境界とRealtime接続方式](docs/adr/0001-service-boundary-and-realtime-transport.md)

実装はまだ開始していません。最初の動く成果物は、許可したテスト番号だけで行う **Twilio × OpenAI Realtimeの1対1通話PoC** です。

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

1. Twilio webhook署名を検証する
2. テスト番号からの通話だけ受け付ける
3. TwilioとOpenAI Realtimeの音声を双方向に中継する
4. AIであることを冒頭で明示する
5. 割り込みと通話終了を正しく処理する
6. 音声・全文を永続保存せず、通話メタデータだけを確認する

セットアップ手順と環境変数はPhase 1の実装と同時に追加します。

