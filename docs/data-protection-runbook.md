# SQLite暗号化・保存期限Runbook

## 対象と前提

Voice GatewayのSQLiteには、会話全文、解析入力・結果、Daily State、Baseline、Memory、家族通知、配信Outbox payloadが保存されます。これらの本文はAES-256-GCMでapplication-level暗号化します。電話番号とAPI keyはSQLiteへ保存しません。opaque ID、状態、時刻などの検索用metadataは暗号化対象外なので、Persistent Disk、WAL、backupにもRestricted dataと同じアクセス制御が必要です。

暗号文は`enc:v1:aes256gcm`のversioned envelopeで、保存位置をAADへ結び付けています。1文字の改ざん、別行へのコピー、異なるkeyでの読取は安全な一般エラーになり、プロセスは既存データを使って起動しません。key値や本文をログへ出してはいけません。

## 新規環境

1. オフラインの安全な端末で`openssl rand -base64 32`を実行し、出力をSecret ManagerまたはRenderのSecretへ直接登録します。チャット、Git、チケットへ貼りません。
2. Renderへ次を設定します。

```env
NODE_ENV=production
DATA_ENCRYPTION_KEY=<Secretに登録したcanonical base64 32-byte key>
TSUNAGU_ALLOW_PLAINTEXT_STORAGE=false
TSUNAGU_ALLOW_LEGACY_PLAINTEXT_READ=false
TSUNAGU_CONVERSATION_RETENTION_DAYS=30
TSUNAGU_DEAD_LETTER_RETENTION_DAYS=30
TSUNAGU_RETENTION_SWEEP_INTERVAL_MS=21600000
```

3. `30`日は現在のBlueprint上の初期運用値です。データ利用目的・本人同意・法務判断に合わせ、稼働前に責任者が明示的に承認してください。
4. Deploy logでは`gateway_started`と件数だけの`retention_sweep_completed`を確認します。keyや暗号文を確認目的で出力しません。

本番はkeyまたは2種類の保存日数が未設定、key形式が不正、plaintext保存が有効なら起動を拒否します。開発・testで鍵を使わない場合も、合成データだけの環境で`TSUNAGU_ALLOW_PLAINTEXT_STORAGE=true`を明示する必要があります。

## 既存plaintext DBの一度限りの移行

この作業中は書込み競合とplaintext再生成を防ぐため、Gatewayを停止します。

1. Gatewayを停止し、SQLiteの整合したoffline backupを作ります。DBにWALがある場合は、SQLiteのbackup機能でsnapshotを作るか、停止後にDB・`-wal`・`-shm`を一組として扱います。backupは移行前plaintextなので、暗号化された保管先と限定権限を使用します。
2. `DATABASE_PATH`が対象ファイルそのものを指していることを確認します。移行コマンドは存在しないpathを拒否します。
3. 一時的に次を設定します。

```env
DATA_ENCRYPTION_KEY=<新しいSecret>
TSUNAGU_ALLOW_PLAINTEXT_STORAGE=false
TSUNAGU_ALLOW_LEGACY_PLAINTEXT_READ=true
```

4. 停止した環境で、明示確認を付けて1回実行します。

```bash
TSUNAGU_CONFIRM_DATA_MIGRATION=ENCRYPT_EXISTING_DATA npm run db:protect-existing
```

5. 出力の`remainingUnprotected`が`0`であることだけを記録します。本文、暗号文、keyは作業記録へ残しません。この処理はAnalysis関連とOutboxをそれぞれtransactionで更新します。途中停止した場合も、保護済みの値を飛ばして再実行できます。
6. `TSUNAGU_ALLOW_LEGACY_PLAINTEXT_READ=false`へ戻し、Gatewayを起動します。起動できることとFamily API、再送workerの疎通を確認します。
7. 定めた確認期間後、plaintext backupを承認済みの削除手順で破棄します。

移行中でも誤ったkey、壊れた暗号文、未知のenvelope versionは復号しません。エラー時にplaintext flagを有効にして本番を再開せず、正しいkeyと整合したbackupを確認してください。

## 保存期限

- 会話の`analyzed_at`が`TSUNAGU_CONVERSATION_RETENTION_DAYS`を厳密に過ぎると、会話、Transcript、解析、Daily State、Baseline、Memory、配信済み家族通知を外部キーcascadeで削除します。
- 未配信の家族通知がある会話は削除しません。配信またはackの停滞を解消した後のsweepで削除対象になります。
- Outboxは`dead_letter`かつ`updated_at`が`TSUNAGU_DEAD_LETTER_RETENTION_DAYS`を厳密に過ぎた行だけ削除します。`pending`は古くても削除しません。
- 判定はUTC instantへ正規化した経過時間で行います。期限ちょうどの行は保持し、次回sweepで期限を過ぎた時に削除します。
- sweepは起動時と`TSUNAGU_RETENTION_SWEEP_INTERVAL_MS`ごとに動き、graceful shutdownでtimerとDB接続を閉じます。

一般ログの`deletedConversationCount`、`deletedDeadLetterCount`、`protectedPendingCount`だけを監視します。`protectedPendingCount`が継続して増える場合は、配信先の認証、4xx/5xx、Family APIのack運用を調査します。調査のためにpayloadやTranscriptを一般ログへ追加してはいけません。

## key障害・復旧・rotation

- key紛失時は暗号文を復元できません。Renderだけを唯一の保管場所にせず、組織のSecret管理規則に従う復旧可能な保管を用意します。
- 誤ったkeyや改ざんで起動失敗した場合は、正しいkeyを復元するか、整合したDB backupとそれに対応するkeyを同時に戻します。
- DBだけ、またはkeyだけを別時点へ戻さないでください。復旧後は暗号化検証とRetention sweepを通してから受付を再開します。
- 現在のmigration commandはplaintextから現行keyへの移行専用です。既存暗号文のkey-to-key rotationを自動化していないため、keyを直接置き換えるとfail closedになります。rotationは別のoffline migrationを実装・検証し、backupとrollback手順を用意してから行います。

## 現在の境界

期限sweepは通常の期間満了処理です。本人からの削除要求を即時に伝播する管理API、外部へ配信済みのSupabaseデータ削除、backup世代の失効は別途必要です。また、明示的に有効化したevaluation artifactはSQLite外のRestricted fileなので、このsweepの対象外です。
