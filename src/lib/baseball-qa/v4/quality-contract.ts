export type FacetKind =
  | "definition"
  | "fact"
  | "stat"
  | "comparison"
  | "scenario"
  | "app_help";

export type TimeScope =
  | { kind: "timeless" }
  | { kind: "current"; asOf: string }
  | { kind: "season"; season: number }
  | { kind: "date"; date: string }
  | { kind: "range"; from: string; to: string };

export interface RequestedFacet {
  id: string;
  kind: FacetKind;
  subject: string;
  relation: string;
  timeScope: TimeScope;
  requiredSlots?: string[];
}

export interface EvidenceClaim {
  id: string;
  subject: string;
  relation: string;
  value: string;
  timeScope: TimeScope;
  source: {
    kind: "app_snapshot" | "kbo_official" | "reviewed_glossary" | "verified_news";
    identity: string;
    observedAt: string;
  };
}

export type FacetDisposition =
  | { kind: "answered"; evidenceIds: string[]; derivation?: string }
  | { kind: "clarify"; missingSlots: string[] }
  | { kind: "unsupported"; reason: string };

export interface AnswerPlan {
  facets: Array<{ facetId: string; disposition: FacetDisposition }>;
}

export type QualityViolationCode =
  | "duplicate_requested_id"
  | "duplicate_evidence_id"
  | "duplicate_facet"
  | "unknown_facet"
  | "missing_facet"
  | "missing_evidence"
  | "unknown_evidence"
  | "subject_mismatch"
  | "relation_mismatch"
  | "time_scope_mismatch"
  | "missing_derivation"
  | "empty_clarification"
  | "empty_unsupported_reason";

export interface QualityViolation {
  code: QualityViolationCode;
  facetId: string;
  evidenceId?: string;
}

function sameTimeScope(left: TimeScope, right: TimeScope): boolean {
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case "timeless":
      return true;
    case "current":
      return right.kind === "current" && left.asOf === right.asOf;
    case "season":
      return right.kind === "season" && left.season === right.season;
    case "date":
      return right.kind === "date" && left.date === right.date;
    case "range":
      return right.kind === "range" && left.from === right.from && left.to === right.to;
  }
}

/**
 * V4의 첫 번째 경계: 생성 모델을 평가하는 함수가 아니라, 질문에서 약속한 대상·관계·시점이
 * 답변 계획에서 조용히 바뀌지 않았는지 확인하는 결정론 계약이다.
 *
 * 의미가 다른 관계를 휴리스틱으로 호환 처리하지 않는다. 예를 들어 `head_to_head`를
 * `season_record`로, `win_probability`를 `wins`로 대체하면 반드시 실패한다.
 */
export function validateAnswerPlan(
  requested: readonly RequestedFacet[],
  evidence: readonly EvidenceClaim[],
  plan: AnswerPlan,
): QualityViolation[] {
  const violations: QualityViolation[] = [];
  const requestedById = new Map<string, RequestedFacet>();
  const evidenceById = new Map<string, EvidenceClaim>();
  for (const facet of requested) {
    if (requestedById.has(facet.id)) {
      violations.push({ code: "duplicate_requested_id", facetId: facet.id });
    } else {
      requestedById.set(facet.id, facet);
    }
  }
  for (const claim of evidence) {
    if (evidenceById.has(claim.id)) {
      violations.push({ code: "duplicate_evidence_id", facetId: "", evidenceId: claim.id });
    } else {
      evidenceById.set(claim.id, claim);
    }
  }
  // Ambiguous identity invalidates the whole input; never select a winning duplicate.
  if (violations.length > 0) return violations;
  const seen = new Set<string>();

  for (const planned of plan.facets) {
    if (seen.has(planned.facetId)) {
      violations.push({ code: "duplicate_facet", facetId: planned.facetId });
      continue;
    }
    seen.add(planned.facetId);
    const facet = requestedById.get(planned.facetId);
    if (!facet) {
      violations.push({ code: "unknown_facet", facetId: planned.facetId });
      continue;
    }
    const disposition = planned.disposition;
    if (disposition.kind === "clarify") {
      if (disposition.missingSlots.length === 0) {
        violations.push({ code: "empty_clarification", facetId: facet.id });
      }
      continue;
    }
    if (disposition.kind === "unsupported") {
      if (disposition.reason.trim().length === 0) {
        violations.push({ code: "empty_unsupported_reason", facetId: facet.id });
      }
      continue;
    }
    if (disposition.evidenceIds.length === 0) {
      violations.push({ code: "missing_evidence", facetId: facet.id });
      continue;
    }
    if (facet.kind === "scenario" && !disposition.derivation?.trim()) {
      violations.push({ code: "missing_derivation", facetId: facet.id });
    }
    for (const evidenceId of disposition.evidenceIds) {
      const claim = evidenceById.get(evidenceId);
      if (!claim) {
        violations.push({ code: "unknown_evidence", facetId: facet.id, evidenceId });
        continue;
      }
      if (claim.subject !== facet.subject) {
        violations.push({ code: "subject_mismatch", facetId: facet.id, evidenceId });
      }
      if (claim.relation !== facet.relation) {
        violations.push({ code: "relation_mismatch", facetId: facet.id, evidenceId });
      }
      if (!sameTimeScope(claim.timeScope, facet.timeScope)) {
        violations.push({ code: "time_scope_mismatch", facetId: facet.id, evidenceId });
      }
    }
  }

  for (const facet of requested) {
    if (!seen.has(facet.id)) violations.push({ code: "missing_facet", facetId: facet.id });
  }
  return violations;
}
