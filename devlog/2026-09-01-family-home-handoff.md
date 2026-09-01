# 2026-09-01 Family Home handoff

## 実装

- allowlist済みのTwilio `From` / `To` を人物マップへ解決し、通話イベントへ
  `family_id + person_id` を付与した。
- Transcript解析後、既存のObservationに加えて、証拠発話を除いた
  `call.result.v1` を家族アプリへ送るようにした。
- 家族側へ所有関係を検証する `ingest_call_result` DB関数を追加し、
  `conversation` と `daily_state` を1 transactionで冪等更新する契約にした。
- Home APIがactivity / physical conditionを返し、フロントが5秒間隔と
  focus復帰時に再取得するようにした。

## Safety / Privacy

- 電話番号は通話イベント、application log、家族側payloadへ含めない。
- 家族側payloadは構造化summaryのみとし、Transcript、evidence、未知フィールドを拒否する。
- API認証後もDB側でfamily / person / elderly userの所有関係を再検証する。
- 同じcall session UUIDの再送は既存レコードを更新し、重複を作らない。

## 残作業

- 家族側停止時の永続Outboxと再試行
- 認証済み家族アカウントによる複数見守り対象の画面切替
