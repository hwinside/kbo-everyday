
## 2026-12-01 reviewed KBO input follow-up

- New PR based on main f69ea9382 after #1524 merge. Implementation owner 삼순; independent reviewer 삼식. Review round 0 for this new input-path PR (#1524 history R3 preserved).
- Data review PASS: Slack 1796090855.403309, thread 1795323733.278939. Exactly 20260607HHLT0, raw KBO reconstruction -> strict 39 rows, canonical dada0e2171d1e7bc4adac9ee692c669533f3bda6010f34808628167cb87e2ca1.
- File mode requires single --game-ids-file; fixed game identity and hash preflight before crawler imports/DB client. Existing atomic reconcile/persisted hash validation retained. Apply requires exclusive, readback-verified target rows + ledger backup, baseline 38+1.
- Regression added to existing ledger CI chain; independent execution/QA belongs to 삼식. Local TypeScript and changed-file eslint pass. No operating DB write, no apply, no merge approval obtained.
- Next: exact-SHA review GO -> owner merge approval -> merge -> official-source dry-run review -> separate scoped DB approval -> backup/diff recheck/apply -> 삼식 API and End-User QA. No expansion to remaining 74 games; no CS reply yet.
