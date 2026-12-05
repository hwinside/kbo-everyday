import assert from "node:assert/strict";
import test from "node:test";
import {
  validateAnswerPlan,
  type AnswerPlan,
  type EvidenceClaim,
  type RequestedFacet,
} from "../src/lib/baseball-qa/v4/quality-contract";

const current = { kind: "current", asOf: "2026-12-05" } as const;
const source = {
  kind: "app_snapshot" as const,
  identity: "standings:2026-12-05",
  observedAt: "2026-12-05T03:00:00+09:00",
};

function codes(requested: RequestedFacet[], evidence: EvidenceClaim[], plan: AnswerPlan) {
  return validateAnswerPlan(requested, evidence, plan).map((row) => row.code);
}

test("두 팀 상대전적을 한 팀 시즌 전적으로 바꾸면 거절한다", () => {
  const requested: RequestedFacet[] = [{
    id: "matchup", kind: "comparison", subject: "한화-두산",
    relation: "head_to_head", timeScope: current,
  }];
  const evidence: EvidenceClaim[] = [{
    id: "doosan-season", subject: "한화-두산", relation: "season_record",
    value: "62승 57패 4무", timeScope: current, source,
  }];
  assert.deepEqual(codes(requested, evidence, {
    facets: [{ facetId: "matchup", disposition: { kind: "answered", evidenceIds: ["doosan-season"] } }],
  }), ["relation_mismatch"]);
});

test("승리 확률을 승수로 바꾸면 거절한다", () => {
  const requested: RequestedFacet[] = [{
    id: "probability", kind: "stat", subject: "두산",
    relation: "win_probability", timeScope: current,
  }];
  const evidence: EvidenceClaim[] = [{
    id: "wins", subject: "두산", relation: "wins",
    value: "62", timeScope: current, source,
  }];
  assert.deepEqual(codes(requested, evidence, {
    facets: [{ facetId: "probability", disposition: { kind: "answered", evidenceIds: ["wins"] } }],
  }), ["relation_mismatch"]);
});

test("복합 질문의 일부 항목을 누락하면 거절한다", () => {
  const requested: RequestedFacet[] = [
    { id: "rank", kind: "stat", subject: "LG", relation: "rank", timeScope: current },
    { id: "gap", kind: "comparison", subject: "LG-KIA", relation: "games_behind", timeScope: current },
  ];
  const evidence: EvidenceClaim[] = [{
    id: "rank-evidence", subject: "LG", relation: "rank",
    value: "2", timeScope: current, source,
  }];
  assert.deepEqual(codes(requested, evidence, {
    facets: [{ facetId: "rank", disposition: { kind: "answered", evidenceIds: ["rank-evidence"] } }],
  }), ["missing_facet"]);
});

test("현재 질문을 과거 시즌 근거로 답하면 거절한다", () => {
  const requested: RequestedFacet[] = [{
    id: "status", kind: "fact", subject: "김도영", relation: "roster_status", timeScope: current,
  }];
  const evidence: EvidenceClaim[] = [{
    id: "old-status", subject: "김도영", relation: "roster_status",
    value: "1군", timeScope: { kind: "season", season: 2025 }, source,
  }];
  assert.deepEqual(codes(requested, evidence, {
    facets: [{ facetId: "status", disposition: { kind: "answered", evidenceIds: ["old-status"] } }],
  }), ["time_scope_mismatch"]);
});

test("가정 계산은 같은 대상·관계·시점 근거와 계산식을 모두 요구한다", () => {
  const requested: RequestedFacet[] = [{
    id: "scenario", kind: "scenario", subject: "LG-KIA",
    relation: "hypothetical_rank_tie", timeScope: current,
  }];
  const evidence: EvidenceClaim[] = [{
    id: "scenario-input", subject: "LG-KIA", relation: "hypothetical_rank_tie",
    value: "LG 패, KIA 무", timeScope: current, source,
  }];
  assert.deepEqual(codes(requested, evidence, {
    facets: [{ facetId: "scenario", disposition: {
      kind: "answered", evidenceIds: ["scenario-input"], derivation: "변경 후 승률을 KBO 순위 규칙으로 비교",
    } }],
  }), []);
  assert.deepEqual(codes(requested, evidence, {
    facets: [{ facetId: "scenario", disposition: { kind: "answered", evidenceIds: ["scenario-input"] } }],
  }), ["missing_derivation"]);
});


test("동일 evidence id의 마지막 값으로 다른 근거를 대체할 수 없다", () => {
  const requested: RequestedFacet[] = [{ id: "a", kind: "stat", subject: "LG", relation: "rank", timeScope: current }];
  const evidence: EvidenceClaim[] = [
    { id: "e", subject: "KIA", relation: "wins", value: "80", timeScope: current, source },
    { id: "e", subject: "LG", relation: "rank", value: "2", timeScope: current, source },
  ];
  const plan: AnswerPlan = { facets: [{ facetId: "a", disposition: { kind: "answered", evidenceIds: ["e"] } }] };
  for (const claims of [evidence, [...evidence].reverse()]) {
    assert.ok(codes(requested, claims, plan).includes("duplicate_evidence_id"));
  }
});

test("요청 id 충돌로 LG 항목을 KIA 항목으로 대체해 누락을 숨길 수 없다", () => {
  const requested: RequestedFacet[] = [
    { id: "a", kind: "stat", subject: "LG", relation: "rank", timeScope: current },
    { id: "a", kind: "stat", subject: "KIA", relation: "rank", timeScope: current },
  ];
  const evidence: EvidenceClaim[] = [{ id: "e", subject: "KIA", relation: "rank", value: "1", timeScope: current, source }];
  const plan: AnswerPlan = { facets: [{ facetId: "a", disposition: { kind: "answered", evidenceIds: ["e"] } }] };
  for (const facets of [requested, [...requested].reverse()]) {
    assert.ok(codes(facets, evidence, plan).includes("duplicate_requested_id"));
  }
});
