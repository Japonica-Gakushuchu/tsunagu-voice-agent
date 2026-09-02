# 2026-09-02 Render deployment foundation

## Outcome

最新のVoice Gatewayを、HTTPとWebSocketを継続して受けられるRender Web Serviceへデプロイする最小構成を追加した。外部サービスへの実デプロイはこの変更では行っていない。

## Decisions

- Node.js 22を固定し、Singaporeリージョンの1インスタンスで起動する
- Renderが注入する`PORT`を使い、`HOST=0.0.0.0`で待ち受ける
- Buildは`npm ci --include=dev && npm run build`、Startは`npm start`とする
- RenderのHTTP health checkは既存の`GET /health`を使う
- SQLiteは1 GB Persistent Diskの`/opt/render/project/src/data`配下に置く
- post-call analysisとMIMORIA Observation API連携をBlueprintで有効にする
- credentialと電話番号・人物mapは`sync: false`とし、値をGitへ保存しない

## Persistence boundary

Render Free Web Serviceはfilesystemが一時的で、再デプロイ・再起動・spin down時にSQLiteが失われるため、本番Blueprintでは有料computeとPersistent Diskを採用した。disk付きサービスは単一インスタンスとなり、デプロイ時に短い停止が発生する。Scale-out前にSQLiteからSupabase/Postgres等へ移行する。

## Verification

- `render.yaml`をRuby YAML parserで読み込み
- `npm run lint`
- `npm run typecheck`
- `npm test`: 30 files / 177 tests passed
- `npm run build`
- `npm start`で`HOST=0.0.0.0`と注入相当の`PORT`を指定して起動
- `GET /health`がHTTP 200と`{"status":"ok"}`を返すことを確認
