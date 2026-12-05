# Current affiliation monitor — phase 1

Read-only KBO discrepancy detector. It runs on Node 22 on a GitHub-hosted Linux runner;
no Mac mini, OpenClaw scheduler, local browser, mounted drive, or local credentials
are runtime dependencies. Local development is not the production scheduler.

`node --test tests/affiliation-monitor.test.mjs`

`AFFILIATION_OUTPUT_DIR=/path/to/output node scripts/monitor-player-affiliations.mjs`

The output directory is the only writable runtime state. `last-good.json` contains
only a completed ten-team snapshot. `result.json` contains `candidates`,
`no_change`, or `source_error`. On failure the process exits 1 and retains the
last complete snapshot. Corrupt persisted state also fails closed. Run sequentially
with one writer per output directory (Actions concurrency group).

Each team scan must have a consistent advertised count, exact page cardinalities,
unique IDs and matching team. Missing pages, repeated pages, count changes, empty
teams, cross-team duplicates and >20% per-team decline against a prior complete
snapshot block comparison. A missing baseline is bootstrap, not proof that no
players disappeared. KBO counts themselves can be wrong: completeness checks do
not make KBO a current-transfer authority.

Known canonical ID + matching name + different team becomes `needs_evidence`.
Unknown IDs and name mismatches become `identity_hold`. Names alone never join
players. Foreign numeric aliases are deliberately held, not guessed. A KBO stale
team explained by the latest effective validated affiliation event is classified
as `source_lagging` in a separate list, excluded from candidates and their alert
fingerprint. Future events and older chain links do not suppress discrepancies.
The ledger is required at runtime; missing/corrupt/conflicting evidence fails closed. Missing players never imply release.
Dates and transfer types remain unknown; this detector never edits roster,
ledger, season stats or historical posts, and never opens or merges a transfer PR.

`signalKey`/fingerprint are independent of observation time and source row order.
`notify` compares the previous result and flags recovery after source errors.
Repeated source failures still notify in this phase. Do not claim durable delivery
or cross-run dedup until remote state restore and Slack receipts are verified.

## Remaining phases (not implemented / not enabled)

- Official club announcement discovery, original-text evidence, announced/effective
  dates and event-type extraction; rumors/negotiations must remain unverified.
- Durable candidate queue, source-evidence merge, conflict and future-date handling.
- Proposed transfer PR generation and existing PR/ledger dedup; exact-SHA reviewer
  GO and owner merge approval remain mandatory.
- GitHub Actions schedule and direct Slack webhook delivery from hosted runners.
  Workflow push requires separate explicit approval. No OpenClaw cron is needed.
- Actions execution QA and independent reviewer confirmation. Fixture tests and a
  local data fetch are not cloud execution or end-user QA.

The existing daily roster/stats workflow is unchanged. Its season-stat collection
is not reused as current-affiliation truth. Releases, overseas moves and free
agents remain separate policy work; no display policy is silently introduced.

## Inactive Actions draft

`docs/affiliation-monitor-workflow.yml.example` is review material, not a registered
workflow. Proposed schedule: daily 08:00 KST; GitHub-hosted Ubuntu, Node 22, read-only
repository permission, per-ref concurrency, cached observations plus 30-day evidence
artifacts, and direct Slack incoming webhook via repository secret
`AFFILIATION_SLACK_WEBHOOK_URL`. No credential value belongs in code or chat.
Cache eviction loses notification history and count baseline, so bootstrap sends
again. Cache is an optimization for this phase, not a durable event queue.
A failed/unacknowledged Slack delivery fails the job without retrying blindly.
GitHub schedule delay, cancellation/runner outage and cache eviction still require
independent cloud QA; this draft does not claim delivery guarantees.
Installing the draft in `.github/workflows/monitor-affiliations.yml` and pushing
it requires separate owner approval, followed by review/merge gates.
