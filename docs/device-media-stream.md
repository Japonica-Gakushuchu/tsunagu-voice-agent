# Device Media Stream

CoreS3とブラウザ検証クライアントは、Twilio専用経路とは分離された次のendpointを使用します。

```text
wss://<PUBLIC_HOST>/v1/device/media-stream
```

この経路はpush-to-talk形式のDevice PoCです。TwilioのVoice webhook、Media Streams、VAD、Turn-taking設定には影響しません。

## Authentication

Gatewayには32文字以上のランダムな`DEVICE_AUTH_TOKEN`を設定します。値はGitへ保存しません。

CoreS3など任意headerを設定できるclientは次を送ります。

```text
Authorization: Bearer <DEVICE_AUTH_TOKEN>
```

ブラウザの`WebSocket` APIは任意headerを設定できないため、subprotocolを使用します。tokenはUTF-8 bytesをbase64url化し、次の2項目を指定します。

```js
const encodedToken = base64UrlEncode(deviceToken);
const socket = new WebSocket(
  "wss://<PUBLIC_HOST>/v1/device/media-stream",
  ["tsunagu-device-v1", `auth.${encodedToken}`],
);
```

token、subprotocol header、音声payloadはapplication logへ保存しません。認証失敗時はHTTP 401でfail closedします。

## Protocol v1

Clientから送るtext event:

```json
{"type":"audio_start"}
{"type":"audio_end"}
{"type":"disconnect"}
```

`audio_start`と`audio_end`の間に、PCM16 little-endian・16kHz・monoの音声をbinary WebSocket frameで送ります。1回の最大録音時間は15秒です。

Gatewayから返すtext event:

```json
{"type":"device_connected","protocol_version":1,"input_audio":"pcm_s16le_16000_mono","output_audio":"pcm_s16le_24000_mono","max_recording_seconds":15}
{"type":"listening"}
{"type":"thinking"}
{"type":"speaking"}
{"type":"assistant_audio_end"}
{"type":"error","code":"..."}
```

`speaking`から`assistant_audio_end`までのbinary frameはPCM16 little-endian・24kHz・monoです。

## Data flow

```text
Device/Browser PCM16 16kHz
  -> Device WebSocket
  -> Gateway authentication
  -> 24kHz resampling
  -> OpenAI Realtime manual turn
  -> PCM16 24kHz response
  -> Device/Browser playback
```

このDevice PoCでは`audio_end`を明示的なturn終了として扱います。ボタンなしTurn-takingや新しいVAD方式はこの実装には含めません。
