# 20260607HHLT0 reviewed KBO reconstruction

Source: https://www.koreabaseball.com/Schedule/GameCenter/Main.aspx — 2026-06-07 한화 9:8 롯데.
Captured 2026-12-01. Independent reviewer 삼식 confirmed all 39 rows, 14 pitcher IDs and pitcher BB from player date records, 25 batter stats from boxscore/plate appearances in Slack #cs thread 1795323733.278939, message 1796090855.403309.
Batter IDs retain the existing capture's IDs; batter rows are unchanged. KBO 4사구 is not used as BB.
Full source evidence: venue-stats-20261122-evidence/alternative-source-1201/ (SHA256SUMS, official captures, reconstruction); independent evidence: 삼식 state/qa/1524/.
Fixture is raw game + box, not DB rows. Payload hash: dada0e2171d1e7bc4adac9ee692c669533f3bda6010f34808628167cb87e2ca1.

Dry run (no apply, explicit single-ID JSON array required):

    npx tsx scripts/backfill-game-log-ledger.mts --game-ids-file /absolute/reviewed-target.json --reviewed-input scripts/qa/fixtures/reviewed-game-input/kbo-reconstructed.json

Apply requires separate owner DB authorization after code review/merge and dry-run review. Add `--apply --backup-file /absolute/new-backup.json` only then. Script refuses changed row count, failed reads, or an existing backup path; saves complete target rows and ledger with source hash, readback verification and printed SHA256 before invoking existing atomic reconcile and persisted count/hash verification. Backup is not an automatic rollback; uncertain apply results must be inspected, never blindly retried. Recheck before/after field diff and official evidence immediately before authorized apply. Other 74 incomplete games excluded.

Independent regression: `npx tsx scripts/qa/reviewed-game-input.ts` (also included in existing ledger CI chain). No production connection needed.
