# CoreS3 Lite Device Voice PoC

## Scope

Phase 1はpush-to-talk方式の半二重会話です。TwilioのWebhook、Media Stream、
PCMU設定、barge-in処理は変更しません。Prompt、Preset、MemoryとOpenAI Realtime
Providerだけを共用します。

## Connection

- URL: `wss://voice.mimoria-core.com/v1/device/media-stream`
- Header: `Authorization: Bearer <DEVICE_AUTH_TOKEN>`
- Server environment: `DEVICE_AUTH_TOKEN`（32文字以上のランダム値）
- OpenAI API keyはGatewayだけが保持する

## Protocol v1

Client text events:

```json
{"type":"audio_start"}
{"type":"audio_end"}
{"type":"disconnect"}
```

`audio_start`と`audio_end`の間に、PCM16 little-endian、16kHz、monoの音声を
binary WebSocket frameで送ります。推奨frameは20ms（320 samples、640 bytes）、
最大録音時間は15秒です。

Server text events:

```json
{"type":"device_connected","protocol_version":1,"input_audio":"pcm_s16le_16000_mono","output_audio":"pcm_s16le_24000_mono","max_recording_seconds":15}
{"type":"listening"}
{"type":"thinking"}
{"type":"speaking"}
{"type":"assistant_audio_end"}
{"type":"error","code":"..."}
```

`speaking`から`assistant_audio_end`までのbinary frameはPCM16 little-endian、
24kHz、monoです。CoreS3は全frameをPSRAMへ蓄積後、内蔵スピーカーで再生します。

## Data flow

```text
CoreS3 Mic (PCM16/16k)
  -> WSS binary frames
  -> DeviceOpenAiBridge
  -> linear resample 16k -> 24k
  -> OpenAI input_audio_buffer.append + commit
  -> OpenAI response.create
  -> PCM16/24k audio deltas
  -> WSS binary frames
  -> CoreS3 PSRAM
  -> M5Unified Speaker
```

## Local start

```bash
npm install
npm run check
npm run dev
```

`.env`には既存項目に加えて次を設定します。

```env
DEVICE_AUTH_TOKEN=<at-least-32-random-characters>
```

CoreS3 firmwareは`device/cores3`にあります。公開HTTPS/WSS endpointのroot CA、
host、同じdevice token、Wi-Fi情報を`device/cores3/include/secrets.h`へ設定します。
`secrets.h`はgitignore対象です。
