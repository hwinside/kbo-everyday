# Quality anchor runner v0

Purpose: collect answers for reviewer-owned anchor questions with immutable **retrieval-output** snapshots. This is not a frozen-corpus retrieval benchmark, production E2E, quality score, or proof of improvement. No product path, DB schema, scheduler or workflow changes.

## Restricted scope

Neutral-profile invariant rule/term questions only. Supported production ports: glossary, player list, official retrieval; generation/normalization use the tested revision's own server functions. Other paths (news, team/player RAG, statistics, games, agent fallback, profile copy) are deliberately absent. Do not apply this scope to the full 200-question suite or claim production parity. The player list is captured even for invariant questions because entity routing depends on it.

- Input: reviewer public JSON array with `caseId`, `conversationId`, `turnIndex`, `question`, `asOf`, `profileSnapshot`, `evidenceSnapshotId`; optional `split` is retained in input hash. Profile must be null in v0.
- `asOf:null` uses an explicitly pinned `--clock`; never host date. Null timestamps in a conversation use the same timestamp. Turns must start at 0 and be contiguous per conversation in input order.
- Capture collects exact read-port arguments and JSON results, original evidence/provenance fields, content hash and capture time. Identical read keys share one immutable value across cases.
- Replay forbids missing keys, corrupt values and non-Gemini HTTP requests. A swallowed lookup failure is sticky: the row becomes invalid, not a seemingly valid fallback. An invalid conversation turn blocks later turns in that conversation.
- A changed query cannot use the old query's evidence. It becomes invalid. To compare a new retrieval algorithm, create a versioned frozen corpus/index fixture; do not silently fetch current data or relabel this test.
- Each revision runs in a **separate process from its own root**, with this runner present and tracked tree clean. This avoids cross-worktree TypeScript alias contamination. Record actual tested SHA, not merely the original deployment label. Use the same runner version in both revisions; port incompatibility requires adapter review.
- Follow-up metadata is captured in memory through `storeLlm` and restored with the production `previousTurnFromSql` adapter. This does not establish full conversation parity; independently verify the two-turn case before scoring.
- Glossary mapping receives the same tape-backed entries as the main dictionary port, including an explicitly empty snapshot. Its optional production argument defaults to the existing live loader outside this runner.
- No production writes are copied: DM/job/quota/cache/durable/feedback/demand logging are not used. Result and snapshot files are new-only, local mode 0600. Do not commit private artifacts or hidden questions. Directory access must also be restricted by operator.
- Live generation is not deterministic and can incur cost. `--max-model-calls` limits wrapper invocations, **not tokens/dollars or internal retries**. Zero disallows model calls. Model configuration ID is a reviewer-provided non-secret manifest reference, not automatic attestation; reviewer must verify resolved model/settings and stable provider before comparing. No paid run was launched by the author.

## Reviewer execution

Before live use, independently execute:

```sh
npm run qa:genius-quality-artifacts
```

From a clean review worktree with normal dependency/environment setup (paths below are placeholders; use private review-root storage):

```sh
node --import tsx scripts/baseball-qa/quality/run.ts --mode=capture --input=/private/cases.json --clock=2026-12-05T08:00:00Z --model-config-id=reviewed-config-v1 --max-model-calls=0 --snapshot=/private/evidence.json --out=/private/capture.json
node --import tsx scripts/baseball-qa/quality/run.ts --mode=replay --input=/private/cases.json --clock=2026-12-05T08:00:00Z --model-config-id=reviewed-config-v1 --max-model-calls=0 --snapshot=/private/evidence.json --out=/private/base.json
```

Repeat replay from candidate's worktree into `head.json`; use a separately approved nonzero budget for live generation. Initial zero-budget run may produce invalid rows and is not a scored baseline. Capture-generated answers are diagnostic; run **both scored arms in replay mode** against the same snapshot.

```sh
node scripts/baseball-qa/quality/pair.mjs /private/base.json /private/head.json /private/pairs.json
```

Reviewer checks: no network data read on replay; no DB writes; missing/corrupt snapshot cannot masquerade as success; provider failure/budget exhaustion and conversation barriers; input coverage; actual source year/revision/hash; full answer and trace consistency. The registered gate includes artifact tests, the real mapper HTTP stub test, and `run.test.ts` offline integration tests through the actual runner loop. Synthetic adapters check frozen mapper wiring, sticky missing/network/budget/provider failures, dependent-turn blocking, unrelated-turn survival, and fetch restoration. They do not validate real pipeline answer quality, actual provider configuration/billing, or real two-turn definitionContext propagation; those still require independent checks. The importable `runQuality` seam is test-only; the CLI has no adapter override and always loads its own production adapters. Run this gate from a clean tracked tree (the runner enforces that requirement); local synthetic artifacts remain under ignored `.qa-tmp/`.

## Reporting

No scores until official source/year/hash and expected behavior are finalized by independent reviewer. Preserve all rows; report invalid/unverified separately, never drop them to inflate solution rate. Grade paired arms blind; report solved gains, regressions, unchanged and unverified, net percentage-point change over a declared fixed eligible denominator, and conversation-clustered uncertainty. Zero observed regressions in 32 public cases is not population noninferiority. Repeat stochastic arms with a predeclared affordable repetition budget; do not select best runs. Keep withheld cases separate. Newly added cases start a new cohort/version. Operational fresh-data results remain a separate measure.
