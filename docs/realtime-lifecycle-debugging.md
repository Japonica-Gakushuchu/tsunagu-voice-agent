# Realtime conversation lifecycle debugging

会話UXを評価する前に、TwilioとOpenAI Realtimeの1ターンが最後まで完了することを確認するための手順です。開発用ログにはイベント種別・時刻・状態・許可済みのstatusだけを記録します。電話番号、Twilio SID、Stream SID、API Key、音声、Transcript本文は記録しません。

## Debug構成

`.env`を次のように設定し、Gatewayを再起動します。

```env
DEBUG_REALTIME_EVENT_LOGS=true
DEBUG_SIMPLE_PROMPT=true
DEBUG_DISABLE_BARGE_IN=true
DEBUG_SERVER_VAD=false
```

この構成ではMemory、観察Goal、Closing cueを外した短いPromptを使います。AI発話中と応答待ちに届いた発話はOpenAIへ送らず、cancel、Twilio `clear`、高度なbarge-inを行いません。

`DEBUG_SERVER_VAD=false`は`semantic_vad`、`true`は`server_vad`です。VAD以外のPrompt、Voice、モデル、出力速度、token上限は同じ設定を使います。

## 正常な1ターン

正常時は概ね次の順序になります。`conversation.item.added`はroleと連番だけをログします。

```text
twilio.media.received
input_audio_buffer.append
input_audio_buffer.speech_started
conversation state: USER_SPEAKING
input_audio_buffer.speech_stopped
conversation state: WAITING_RESPONSE
conversation.item.added (user)
conversation.item.input_audio_transcription.completed
response.created
conversation state: ASSISTANT_SPEAKING
conversation.item.added (assistant)
response.output_audio.delta
twilio.media.sent
response.output_audio.done
twilio.mark.sent
response.done (completed)
twilio.mark.received
conversation state: IDLE
```

`response.done`だけではIDLEに戻しません。OpenAI音声の終了後に1個だけ送ったTwilio markが返り、電話側の再生完了も確認できた時点で次ターンへ戻ります。

`response.done`では`completed`、`cancelled`、`failed`、`incomplete`を記録します。理由が公式のallowlistに含まれる場合だけ、`turn_detected`、`client_cancelled`、`max_output_tokens`、`content_filter`も記録します。

## 停止分類

`conversation_stall_detected`の`stallCategory`で停止位置を特定します。

| Category | 最後に確認できた状態 |
| --- | --- |
| A | Twilio stream開始後、mediaが届かない |
| B | Twilio mediaは届いたがRealtime WebSocketへappendできない |
| C | `speech_started`後、`speech_stopped`が来ない |
| D | `speech_stopped`後、`response.created`が来ない |
| E | `response.created`後、output audioが来ない |
| F | output audioは来たがTwilio WebSocketへ送れない |
| G | `response.done`またはaudio完了後、Twilio再生完了markが返らない |
| H | WebSocket切断、Realtime error、またはresponse failed。`transportSide`で`twilio_media`と`openai_realtime`を区別 |

Twilio mediaの`sequenceNumber`が同じデータは二重転送せず、`twilio.media.duplicate_dropped`だけを記録します。

## 5ターン安定性テスト

次の文を順番に話し、各AI音声が終了してから次へ進みます。

1. 「こんにちは」
2. 「今日はスーパーに行ったよ」
3. 「魚を買ったよ」
4. 「今日は焼いて食べるよ」
5. 「そうだね」

まず`DEBUG_SERVER_VAD=false`で3回、次に`true`で3回行います。各回で以下を確認します。

- 各ターンが`IDLE`まで戻る
- responseが各ターン1個だけ
- `response.done`が`completed`
- user / assistantの`conversation.item.added`順序が崩れない
- `conversation_stall_detected`と`realtime_provider_failed`がない
- `twilio.clear.sent`がない
- WebSocket切断がない

自動テストでは次を実行します。

```bash
npm run check
```

自動テストはtransport/state machineの決定的な再現であり、実回線のVAD精度やTwilioネットワーク品質を証明するものではありません。最終判定は上記の実電話テストで行います。
